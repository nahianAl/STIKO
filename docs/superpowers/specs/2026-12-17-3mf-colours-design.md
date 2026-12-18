# Big 3MF with colours, textures and materials: design

Date: 2026-12-17. Status: approved by the user in conversation ("yes, go ahead"); this file records it.
Follows `2026-12-15-large-mesh-copies-design.md` (2b-B), whose Modal gate failed only on `colour.3mf`.

## Why

Server viewing copies are live for big OBJ, FBX, STL, PLY, DAE and 3DS files (2026-12-17). 3MF is held
back. A plain 3MF goes through our streaming reader (`copy-worker/mesh/threemf_stream.mjs`) and passed the
gate at 157 MiB (`big.3mf`). A 3MF with colours, textures or materials is refused by that reader and goes
to three's own `ThreeMFLoader`. The loader parses the whole model XML into a linkedom DOM, then copies
every vertex into plain JS arrays. On `colour.3mf` (108 MiB zip, 442 MiB of XML, 5.6M triangles) the build
died at about 8 GB of its 24 GiB heap with V8's `FATAL ERROR: invalid table size`: a hash table reached
V8's entry cap. Every coloured 3MF over 100 MB has XML of about that size, so that route cannot reach
500 MB. The upload limit cannot tell a coloured 3MF from a plain one, so 3MF stays at 100 MB until
this is fixed.

## Goal

The streaming reader reads the 3MF Materials and Properties elements that `ThreeMFLoader` (three 0.169)
reads, and builds the same scene `ThreeMFLoader` builds from them. A coloured, textured or material-using
3MF of 100 to 520 MiB then gets a server copy, and `3mf` joins `SERVER_COPY_FORMATS`.

Out of scope: 3MFs whose model is split across several model parts, such as projects saved by 3D-printing
apps. The reader keeps refusing them, as it does today. Also out of scope: slices, beam lattices,
displacement and any other extension `ThreeMFLoader` does not read.

## Approach

Extend `threemf_stream.mjs`. Rejected alternatives:

- Keep `ThreeMFLoader` with a lighter DOM. The loader itself pushes every position, colour and UV into
  plain JS arrays one number at a time, and its triangle list is one object per triangle. Those hit
  V8's array and heap limits a little later on the same files.
- Split the file into pieces and load each with `ThreeMFLoader`. The pieces would have to be put back
  together with identical materials, sharing and order. Fragile.

## What the reader must match (three 0.169 `3MFLoader.js`)

"Exactly as the loader" means the same three.js objects with the same fields: groups, meshes, names,
geometries and attributes (values, item size, indexed or not), materials (class, every field the loader
sets), textures, and which objects share a material or texture. `read_mesh.test.mjs`'s existing `same()`
comparison is the check.

### Reading (from the model part, tag by tag, matched by local name as today)

- `basematerials id` with child `base name displaycolor displaypropertiesid`. Each base's index is its
  position in the group.
- `colorgroup id displaypropertiesid` with child `color color`. Each colour is
  `Color.setStyle(color.substring(0, 7), SRGBColorSpace)` then `r, g, b`, kept as Float32.
- `texture2d id path contenttype tilestyleu tilestylev filter`.
- `texture2dgroup id texid displaypropertiesid` with child `tex2coord u v`, kept as `parseFloat` into
  Float32.
- `pbmetallicdisplayproperties id` with child `pbmetallic name metallicness roughness` (`parseFloat`).
- Resource groups are keyed by `id`; a later group with the same id replaces the earlier one, as the
  loader's plain-object assignment does.
- Object `pid` and `pindex` are strings, as `getAttribute` returns them. They are kept only when
  non-empty, as `if (pid)` keeps them.
- Triangle `p1 p2 p3`: present only when the attribute is non-empty, then `parseInt(value, 10)`. A
  present value that parses to `NaN` stays `NaN`, distinct from absent. Triangle `pid`: present only
  when non-empty, kept as a string.
- Per-triangle data goes into typed arrays that grow (the `Grow` class): vertex indices, p1–p3 with a
  presence flag, and the index of the triangle's pid in a small table of distinct pid strings. Nothing is
  ever kept as one object or one Map entry per triangle or per vertex.
- Texture images: the package's `3D/Texture/…` or `3D/Textures/…` parts (bytes, kept whole), and the
  model relationships part `3D/_rels/*.model.rels` (the last one in zip order, as the loader's loop keeps
  the last). A texture is found as the loader finds it: `textureData[rel.target] = texture part
  rel.target.substring(1)`, looked up by `texture2d.path`.

### Building (as `buildObjects` → `buildObject` → `buildGroup` → `buildMeshes`)

- An object's triangles are grouped by resource: the triangle's pid, else the object's pid, else
  `'default'`. Groups come out in JS object-key order: canonical array-index keys ("0" to "4294967294")
  in ascending numeric order first, then every other key in first-seen order. One shared helper
  produces this order, and its test pins it.
- The resource type is looked up in the loader's order: texture2dgroup, then basematerials, then
  colorgroup, then the literal `'default'`. A pid that is none of these makes no mesh (the loader logs an
  error and skips it).
- `default`: one indexed mesh of ALL of the object's triangles (the loader's `buildDefaultMesh` uses the
  whole mesh, not just this group), with the `__DEFAULT` white flat-shaded MeshPhongMaterial, as today.
- `basematerials`: the group's triangles are split again by material index (p1, else the object's
  pindex string), in the same object-key order. Each split gives one non-indexed mesh of positions only.
  Its material comes from `buildBasematerial`:
  - MeshStandardMaterial `{ flatShading, roughness, metalness }` when the base's displaypropertiesid
    names a known pbmetallicdisplayproperties (taking the entry at the base's index); otherwise
    MeshPhongMaterial `{ flatShading }`.
  - Then `name`, `color.setStyle(displaycolor.substring(0, 7), SRGBColorSpace)`, and `opacity` from
    the two alpha digits when displaycolor is 9 characters long (`transparent` stays false, as in the
    loader).
  - The material is built once per base entry and shared by every mesh and object that uses it.
- `colorgroup`: one non-indexed mesh with `position` and `color` per corner: p1 (else the object's
  pindex), p2 (else that p1), p3 (else that p1), and `colors[p * 3 + k]`. An index that is missing or out
  of range gives NaN, as reading past a Float32Array does. The material is a new MeshPhongMaterial
  `{ vertexColors: true, flatShading: true }` per mesh.
- `texture2dgroup`: one non-indexed mesh with `position` and `uv` per corner from p1, p2 and p3, with no
  fallbacks (a missing one gives NaN, as in the loader). The material is a new MeshPhongMaterial
  `{ map, flatShading: true }` per mesh. The texture is built once per texture2dgroup:
  - through the same calls as the loader: a Blob of the image bytes with the texture2d's contenttype,
    `URL.createObjectURL`, and `TextureLoader.load`, revoked once loaded;
  - colour space SRGB;
  - wrap and filter from tilestyleu, tilestylev and filter, using the loader's own switch tables;
  - `null` when the texid names no texture2d.
- Every mesh of a named object takes the object's name. The object's group takes it too.
- Components, build items, transforms and object-id resolution stay as the reader has them now.

### Still refused (the reader returns `unsupported`, and read_mesh.mjs falls back to ThreeMFLoader as today)

- Anything already refused today (several model parts, no build, a DOCTYPE, and so on).
- Cases where the loader would throw while building, so the fallback reports the same failure:
  - a basematerials index with no base;
  - a base with no displaycolor;
  - a colour with no `color` attribute;
  - pbmetallic display properties without an entry at the base's index.
- A texture2d whose path finds no image in the package. The loader would make a texture from the
  9-byte Blob `"undefined"`; we do not reproduce that.
- More than 65,536 distinct pid strings in one file, which keeps the pid table small.

A small file refused this way still opens in the browser as before. A big one gets no copy and shows the
existing "couldn't prepare a viewing copy" message.

## The gate

`compare_copy.mjs` reads its reference with three's loader. On `colour.3mf` that dies the same fatal way,
and a fatal V8 error cannot be caught. So for a 3MF whose model part inflates to more than 160 MiB, it uses
the streaming reader as its reference, with
`fallback: "size limit (model XML over 160 MiB)"`. 160 MiB is the largest size at which
three-through-linkedom was measured to work (README). The size comes from the zip's central directory,
before anything is inflated. That fallback counts as a true reference, like the existing string-limit one.

The gate set becomes 13 files:

- **New `colour-mid.3mf`**: `make_big.mjs 3mf-colour <out> 150`, about 150 MiB of XML. three's loader is
  the reference, so it compares the new reader's scene and copy with the browser's own reading of a
  coloured, textured, material-using file at scale.
- **`colour.3mf`** (442 MiB of XML) must now build. Its reference is the stream reader, under the
  fallback above.
- The other 11 files are unchanged and must still pass.

All files run through the Volume route (`mesh_fidelity --volume`, from 68281a1).

## Tests

- `read_mesh.test.mjs`: the existing materials fixtures (`l.3mf`, `m.3mf`) flip from "the stream reader
  declines" to `same(read3mf(...).root, ThreeMFLoader.parse(...))`. New small fixtures, each compared the
  same way:
  - colorgroup with p1 only, and with p1 to p3;
  - object pid and pindex defaults;
  - texture2dgroup in every tilestyle and filter;
  - basematerials with and without pbmetallic, and with a 9-character displaycolor;
  - one object mixing default, colour, texture and material triangles (including the
    whole-mesh default case);
  - numeric and non-numeric pids in mixed order (the key-order rule);
  - an unknown pid (no mesh);
  - `m:`-prefixed elements;
  - a duplicate resource id.
- Each refusal case above has a test that the reader returns `unsupported`.
- `compare_copy.test.mjs` covers the new size-limit reference choice.
- A memory test: the reader on a generated coloured 3MF of a few hundred MiB of XML, run locally where
  it fits, records peak RSS.

## Rollout (each step after the build needs the user's go)

1. Build, review and merge to main (this branch also carries the gate's Volume fix 68281a1). Merging
   changes nothing in production: 3MF is not in `SERVER_COPY_FORMATS`.
2. Run the 13-file mesh gate on Modal. Every line must pass.
3. `modal deploy copy-worker/app.py` from main, rerun the STEP, IGES and BREP gate, and confirm the
   start URL still returns 401 without the secret.
4. Set `SERVER_COPY_FORMATS` to `step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds` and redeploy.
5. Production check: an admin uploads the synthetic `colour.3mf`, which should open with its colours and
   texture.

Rollback: remove `3mf` from `SERVER_COPY_FORMATS` and redeploy (format off), or
`modal app rollback stiko-copy-worker <previous version>` (worker).
