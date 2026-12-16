"""Make a bigger binary FBX from a valid one by tiling its meshes (the fidelity gate's FBX; the seed comes from blender_fbx.py).

Every Geometry + Model pair is copied N times with fresh ids, offset on a grid by the model's
extent, and connected to the SAME materials (as instanced copies in a real file would be). Array
payloads are copied verbatim (still zlib-compressed), so this is fast and light on memory.
FBX 7.4 binary (u32 record offsets), as Blender writes it.

usage: fbx_tile.py <in.fbx> <out.fbx> <target MiB>"""
import sys, struct, zlib, math, os
import numpy as np

src, out, target = sys.argv[1], sys.argv[2], float(sys.argv[3])
data = memoryview(open(src, 'rb').read())
version = struct.unpack_from('<I', data, 23)[0]
assert version < 7500, f'FBX {version}: only 7.4-style u32 offsets handled'
ARRAY = {'f': 4, 'd': 8, 'l': 8, 'i': 4, 'b': 1}


class Node:
    __slots__ = ('name', 'props', 'kids')

    def __init__(self, name, props, kids):
        self.name, self.props, self.kids = name, props, kids


def parse_props(off, n):
    props = []
    for _ in range(n):
        t = chr(data[off]); start = off; off += 1
        if t in 'YCIFDL':
            off += {'Y': 2, 'C': 1, 'I': 4, 'F': 4, 'D': 8, 'L': 8}[t]
        elif t in ARRAY:
            _, enc, clen = struct.unpack_from('<III', data, off); off += 12 + clen
        elif t in 'SR':
            ln = struct.unpack_from('<I', data, off)[0]; off += 4 + ln
        else:
            raise ValueError(f'property type {t!r} at {start}')
        props.append(bytes(data[start:off]))
    return props


def parse_node(off):
    end, nprops, plen = struct.unpack_from('<III', data, off)
    if end == 0:
        return None, off + 13
    nlen = data[off + 12]
    name = bytes(data[off + 13:off + 13 + nlen]).decode()
    p = off + 13 + nlen
    props = parse_props(p, nprops)
    p += plen
    kids = []
    while p < end:
        k, p = parse_node(p)
        if k is None:
            break
        kids.append(k)
    return Node(name, props, kids), end


def ser(node, base, out):
    """Append node at absolute offset base; returns the new end offset."""
    name = node.name.encode()
    plist = b''.join(node.props)
    head_len = 13 + len(name) + len(plist)
    body = []
    pos = base + head_len
    for k in node.kids:
        pos = ser(k, pos, body)
    if node.kids:
        body.append(b'\0' * 13); pos += 13
    out.append(struct.pack('<IIIB', pos, len(node.props), len(plist), len(name)) + name + plist)
    out.extend(body)
    return pos


def val(p):
    t = chr(p[0])
    if t == 'L': return struct.unpack_from('<q', p, 1)[0]
    if t == 'I': return struct.unpack_from('<i', p, 1)[0]
    if t == 'D': return struct.unpack_from('<d', p, 1)[0]
    if t == 'S': return p[5:].decode('utf-8', 'replace')
    return None


L = lambda v: b'L' + struct.pack('<q', v)
S = lambda s: b'S' + struct.pack('<I', len(s)) + s
D = lambda v: b'D' + struct.pack('<d', v)

top, off = [], 27
while True:
    n, off = parse_node(off)
    if n is None:
        break
    top.append(n)
byname = {n.name: n for n in top}
objects, conns = byname['Objects'], byname['Connections']

geoms = [o for o in objects.kids if o.name == 'Geometry']
models = [o for o in objects.kids if o.name == 'Model']
ids = {val(o.props[0]) for o in geoms + models}
links = [c for c in conns.kids if c.name == 'C']

# Extent of all vertices (local coordinates are enough for a tiling step).
lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
for g in geoms:
    v = next((k for k in g.kids if k.name == 'Vertices'), None)
    if v is None: continue
    p = v.props[0]; n, enc, clen = struct.unpack_from('<III', p, 1)
    raw = p[13:13 + clen]
    a = np.frombuffer(zlib.decompress(raw) if enc else raw, dtype='<f8').reshape(-1, 3)
    lo = np.minimum(lo, a.min(0)); hi = np.maximum(hi, a.max(0))


def lcl(model, name, default):
    p70 = next((k for k in model.kids if k.name == 'Properties70'), None)
    for k in (p70.kids if p70 else []):
        if k.name == 'P' and val(k.props[0]) == name:
            return [val(q) for q in k.props[4:7]]
    return default


# Translations live in the parent's space, vertices in the model's: Blender writes each root
# model with Lcl Scaling 100 (its unit conversion), so the step is the extent times that scale.
first_root = next(o for o in models if val(o.props[0]) in {val(c.props[1]) for c in links if val(c.props[2]) == 0})
scale = max(abs(v) for v in lcl(first_root, 'Lcl Scaling', [1, 1, 1]))
step = float((hi - lo).max()) * scale * 1.15
roots = [val(c.props[1]) for c in links if val(c.props[2]) == 0 and val(c.props[1]) in ids]
kids_of = {}
for c in links:
    a, b = val(c.props[1]), val(c.props[2])
    if a in ids and b in ids:
        kids_of.setdefault(b, []).append(a)
obj_of = {val(o.props[0]): o for o in geoms + models}
nbytes = lambda o: sum(len(p) for p in o.props) + sum(nbytes(k) for k in o.kids)


def subtree(r):
    out, stack = [], [r]
    while stack:
        i = stack.pop(); out.append(i); stack.extend(kids_of.get(i, []))
    return out


units = [(r, subtree(r)) for r in dict.fromkeys(roots)]
unit_bytes = [sum(nbytes(obj_of[i]) for i in u) for _, u in units]
total = sum(unit_bytes)
need = (target * 2**20 / len(data) - 1) * total          # geometry bytes to add, same ratio as the file
grid = math.ceil(math.sqrt(target * 2**20 / len(data) + 1))
# New ids stay below 2**53: FBXLoader reads ids as JS numbers, so ids above that (Blender writes
# ~6e18) round, and consecutive ones up there would collapse into each other.
taken = {val(o.props[0]) for o in objects.kids}
next_id = 1 << 40
while any(i in taken for i in range(next_id, next_id + 1000)):
    next_id += 1 << 30
added, tile, copies = 0, 0, 0
pos_of = {val(o.props[0]): k for k, o in enumerate(objects.kids) if val(o.props[0]) in obj_of}
links_of = {}
for l in links:
    a, b = val(l.props[1]), val(l.props[2])
    links_of.setdefault(a, []).append((l, a, b))
    if b != a: links_of.setdefault(b, []).append((l, a, b))


def with_offset(model, dx, dz):
    m = Node(model.name, list(model.props), list(model.kids))
    old = next((k for k in m.kids if k.name == 'Properties70'), None)
    p70 = Node('Properties70', [], list(old.kids) if old else [])
    m.kids = [p70 if k is old else k for k in m.kids] if old else m.kids + [p70]
    for i, k in enumerate(p70.kids):
        if k.name == 'P' and val(k.props[0]) == 'Lcl Translation':
            x, y, z = (val(q) for q in k.props[4:7])
            p70.kids[i] = Node('P', k.props[:4] + [D(x + dx), D(y), D(z + dz)], [])
            return m
    p70.kids.append(Node('P', [S(b'Lcl Translation'), S(b'Lcl Translation'), S(b''), S(b'A'), D(dx), D(0.0), D(dz)], []))
    return m


while added < need:
    tile += 1
    dx, dz = (tile % grid) * step, (tile // grid) * step
    for (r, u), ub in zip(units, unit_bytes):
        if added >= need:
            break
        members = set(u)   # the subtree already holds each model's geometry (geometry -> model link)
        remap = {}
        for i in sorted(members, key=pos_of.__getitem__):   # file order: geometries before models
            while next_id in taken: next_id += 1
            remap[i] = next_id; next_id += 1
            o = obj_of[i]
            base = with_offset(o, dx, dz) if i == r else o
            objects.kids.append(Node(o.name, [L(remap[i])] + base.props[1:], base.kids))
        seen = set()
        for i in members:
            for l, a, b in links_of.get(i, ()):
                if id(l) in seen: continue
                seen.add(id(l))
                # A link out of the copy may reach a shared material or texture (kept shared), never
                # another model or geometry: a geometry shared by two models would otherwise hand
                # its copy to the ORIGINAL second model as well.
                if (a not in remap and a in obj_of) or (b not in remap and b in obj_of): continue
                conns.kids.append(Node('C', [l.props[0], L(remap.get(a, a)), L(remap.get(b, b))] + l.props[3:], []))
        added += ub
        copies += 1

# Embedded images named without an extension ("Image_4", as Blender writes glTF-imported images)
# are skipped by FBXLoader, which picks the image type from the extension: name them by their bytes.
def ext_of(b):
    return '.png' if b[:4] == b'\x89PNG' else '.jpg' if b[:2] == b'\xff\xd8' else ''


for v in (o for o in objects.kids if o.name == 'Video'):
    content = next((k for k in v.kids if k.name == 'Content'), None)
    ext = ext_of(content.props[0][5:9]) if content and len(content.props[0]) > 9 else ''
    if not ext: continue
    for k in v.kids:
        if k.name in ('Filename', 'RelativeFilename') and k.props and chr(k.props[0][0]) == 'S':
            name = val(k.props[0])
            if '.' not in name.rsplit('/', 1)[-1]:
                k.props = [S((name + ext).encode())] + k.props[1:]

# Keep Definitions' per-type counts true.
defs = byname.get('Definitions')
if defs:
    for ot in defs.kids:
        if ot.name == 'ObjectType' and val(ot.props[0]) in ('Geometry', 'Model'):
            for k in ot.kids:
                if k.name == 'Count':
                    n = sum(1 for o in objects.kids if o.name == val(ot.props[0]))
                    ot.kids[ot.kids.index(k)] = Node('Count', [b'I' + struct.pack('<i', n)], [])

chunks = [bytes(data[:27])]
pos = 27
for n in top:
    pos = ser(n, pos, chunks)
chunks.append(b'\0' * 13); pos += 13
tail = bytes(data[-16:])                      # footer magic, as the source wrote it
foot_id = bytes(data[off:off + 16])           # footer id follows the root sentinel
chunks.append(foot_id); pos += 16
pad = ((pos + 15) & ~15) - pos or 16
chunks.append(b'\0' * pad + struct.pack('<I', version) + b'\0' * 120 + tail)
with open(out, 'wb') as f:
    for ch in chunks:
        f.write(ch)
print(f'fbx tiled +{copies} subtrees over {tile} tiles: {len(data) / 2**20:.0f} MiB -> {os.path.getsize(out) / 2**20:.1f} MiB, {sum(1 for o in objects.kids if o.name == "Geometry")} geometries')
