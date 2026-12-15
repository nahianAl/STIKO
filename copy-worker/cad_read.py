"""Reads a STEP, IGES or BREP file the way Stiko's browser does, for the copy worker.

A port of occt-import-js 0.0.23's reading (importer-xcaf.cpp for STEP and IGES, importer-brep.cpp
for BREP, importer-utils.cpp and js-interface.cpp in node_modules/occt-import-js/occt-import-js/src)
to Python OCP, without the
browser's 2 GiB WASM heap. The part tree, part names, colours, millimetre coordinates and normals
come out as the browser's do, and build_glb.mjs hands them to the app's own buildGlbDocument.
Tessellation is the browser's (STEP_TESSELLATION in lib/model/stepToGlb.ts): 3% of the average
bounding-box side of each top-level shape, angular deflection 0.5. Spec:
docs/superpowers/specs/2026-12-13-step-server-copies-design.md. Made from the 2026-12-13 spike's
tools/cad_dump.py, browser mode only.

usage: cad_read.py <in.step|in.stp|in.iges|in.igs|in.brep> <out-prefix>
writes <out-prefix>.json (tree + mesh table) and <out-prefix>.bin (float32 positions, float32
normals, uint32 indices). Exit codes: 0 written; 2 unreadable; 3 read, but nothing to mesh; 64 usage.
"""
import json
import os
import resource
import sys
import time

import numpy as np
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepTools import BRepTools
from OCP.Bnd import Bnd_Box
from OCP.IFSelect import IFSelect_RetDone
from OCP.IGESCAFControl import IGESCAFControl_Reader
from OCP.Precision import Precision
from OCP.Quantity import Quantity_Color
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDF import TDF_AttributeIterator, TDF_ChildIterator, TDF_Label
from OCP.TDataStd import TDataStd_Name
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SHELL, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Shape
from OCP.XCAFDoc import (XCAFDoc_ColorCurv, XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_ColorTool,
                         XCAFDoc_DocumentTool, XCAFDoc_ShapeTool)

LINEAR_RATIO = 0.03   # STEP_TESSELLATION.linearDeflection in lib/model/stepToGlb.ts
ANGULAR = 0.5         # STEP_TESSELLATION.angularDeflection
EXIT_OK, EXIT_UNREADABLE, EXIT_EMPTY, EXIT_USAGE = 0, 2, 3, 64


def avg_side(shape):
    b = Bnd_Box()
    BRepBndLib.Add_s(shape, b, False)
    if b.IsVoid():
        return None
    c0, c1 = b.CornerMin(), b.CornerMax()
    return ((c1.X() - c0.X()) + (c1.Y() - c0.Y()) + (c1.Z() - c0.Z())) / 3


def triangulate(shape):
    """TriangulateShape in importer-utils.cpp: False (skip the shape) when its box is void."""
    d = avg_side(shape)
    if d is None:
        return False
    lin = d * LINEAR_RATIO
    if lin < Precision.Confusion_s():
        lin = 1.0
    BRepMesh_IncrementalMesh(shape, lin, False, ANGULAR, True)
    return True


def read_brep(path):
    """ImporterBrep::LoadFile in importer-brep.cpp: BRepTools::Read, then the shape itself.
    No XCAF document, so BREP files have no assembly layer and no part names or colours."""
    shape = TopoDS_Shape()
    if not BRepTools.Read_s(shape, path, BRep_Builder()) or shape.IsNull():
        raise RuntimeError('BREP read failed')
    return shape


class Doc:
    def __init__(self, path):
        self.doc = TDocStd_Document(TCollection_ExtendedString('XmlXCAF'))
        ext = path.lower().rsplit('.', 1)[-1]
        if ext in ('step', 'stp', 'iges', 'igs'):
            r = STEPCAFControl_Reader() if ext in ('step', 'stp') else IGESCAFControl_Reader()
            r.SetNameMode(True)
            r.SetColorMode(True)
            if r.ReadFile(path) != IFSelect_RetDone:
                raise RuntimeError('read failed')
            if not r.Transfer(self.doc):
                raise RuntimeError('transfer failed')
        else:
            raise RuntimeError(f'not a STEP or IGES file: .{ext}')
        self.st = XCAFDoc_DocumentTool.ShapeTool_s(self.doc.Main())
        self.ct = XCAFDoc_DocumentTool.ColorTool_s(self.doc.Main())

    # ---- names and colours, as GetLabelName / GetLabelColor / GetShapeName / GetShapeColor ----
    def label_name(self, lab):
        if XCAFDoc_ShapeTool.IsReference_s(lab):
            ref = TDF_Label()
            XCAFDoc_ShapeTool.GetReferredShape_s(lab, ref)
            return self.label_name(ref)
        # TDF_Label.FindAttribute segfaults in this OCP build on a label without the
        # attribute, so walk the label's attributes instead.
        if lab.IsNull():
            return ''
        it = TDF_AttributeIterator(lab)
        while it.More():
            a = it.Value()
            if isinstance(a, TDataStd_Name):
                return a.Get().ToExtString()
            it.Next()
        return ''

    def label_color(self, lab):
        q = Quantity_Color()
        for t in (XCAFDoc_ColorSurf, XCAFDoc_ColorCurv, XCAFDoc_ColorGen):
            if XCAFDoc_ColorTool.GetColor_s(lab, t, q):
                return [q.Red(), q.Green(), q.Blue()]
        if XCAFDoc_ShapeTool.IsReference_s(lab):
            ref = TDF_Label()
            XCAFDoc_ShapeTool.GetReferredShape_s(lab, ref)
            return self.label_color(ref)
        return None

    def shape_label(self, shape):
        lab = TDF_Label()
        return lab if self.st.Search(shape, lab) and not lab.IsNull() else None

    def is_free(self, lab):
        s = TopoDS_Shape()
        return XCAFDoc_ShapeTool.GetShape_s(lab, s) and XCAFDoc_ShapeTool.IsFree_s(lab)

    def children(self, lab):
        out, it = [], TDF_ChildIterator(lab)
        while it.More():
            out.append(it.Value())
            it.Next()
        return out

    def is_mesh_node(self, lab):
        if not lab.HasChild():
            return True
        kids = self.children(lab)
        # IsSubShape needs the static IsSubShape_s(label) in this OCP build.
        if any(XCAFDoc_ShapeTool.IsSubShape_s(k) for k in kids):
            return True
        return not any(self.is_free(k) for k in kids)


class Writer:
    def __init__(self, doc, prefix):
        self.d = doc
        self.bin = open(prefix + '.bin', 'wb')
        self.offset = 0
        self.meshes = []
        self.max_defl = 0.0

    def close(self):
        self.bin.close()

    def put(self, arr):
        off = self.offset
        b = arr.tobytes()
        self.bin.write(b)
        self.offset += len(b)
        return off

    def faces_mesh(self, faces, name, color):
        pos, nrm, idx, nv = [], [], [], 0
        for face in faces:
            loc = TopLoc_Location()
            tri = BRep_Tool.Triangulation_s(face, loc)
            if tri is None or tri.NbNodes() == 0 or tri.NbTriangles() == 0:
                continue
            self.max_defl = max(self.max_defl, tri.Deflection())
            tri.ComputeNormals()
            n = tri.NbNodes()
            p = np.array([tri.Node(i).Coord() for i in range(1, n + 1)], dtype=np.float64)
            q = np.array([tri.Normal(i).Coord() for i in range(1, n + 1)], dtype=np.float64)
            t = np.array([tri.Triangle(i).Get() for i in range(1, tri.NbTriangles() + 1)], dtype=np.int64) - 1
            tr = loc.Transformation()
            m = np.array([[tr.Value(r, c) for c in range(1, 5)] for r in range(1, 4)])
            p = p @ m[:, :3].T + m[:, 3]
            # gp_Dir::Transform: rotation part only, renormalised
            q = q @ m[:, :3].T
            q /= np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-30)
            if face.Orientation() == TopAbs_REVERSED:
                q = -q
                t = t[:, [0, 2, 1]]
            pos.append(p.astype(np.float32))
            nrm.append(q.astype(np.float32))
            idx.append((t + nv).astype(np.uint32))
            nv += n
        P = np.concatenate(pos) if pos else np.zeros((0, 3), np.float32)
        N = np.concatenate(nrm) if nrm else np.zeros((0, 3), np.float32)
        I = np.concatenate(idx) if idx else np.zeros((0, 3), np.uint32)
        rec = {'name': name, 'color': color, 'nv': int(len(P)), 'ni': int(I.size),
               'pos': self.put(P), 'nrm': self.put(N), 'idx': self.put(I)}
        self.meshes.append(rec)
        return len(self.meshes) - 1

    def shape_meshes(self, shape, named=True):
        """EnumerateShapeMeshes: solids, then shells outside solids, then loose faces as one mesh.
        named=False (BREP, importer-brep.cpp) skips the XCAF lookup: every mesh is '' with no colour."""
        out = []
        for kind, avoid in ((TopAbs_SOLID, None), (TopAbs_SHELL, TopAbs_SOLID)):
            ex = TopExp_Explorer(shape, kind) if avoid is None else TopExp_Explorer(shape, kind, avoid)
            while ex.More():
                s = ex.Current()
                lab = self.d.shape_label(s) if named else None
                name = self.d.label_name(lab) if lab is not None else ''
                color = self.d.label_color(lab) if lab is not None else None
                out.append(self.faces_mesh(list_faces(s), name, color))
                ex.Next()
        loose = list_faces(shape, TopAbs_SHELL)
        if loose:
            out.append(self.faces_mesh(loose, '', None))
        return out

    def node(self, lab):
        rec = {'name': self.d.label_name(lab), 'meshes': [], 'children': []}
        if self.d.is_mesh_node(lab):
            rec['meshes'] = self.shape_meshes(XCAFDoc_ShapeTool.GetShape_s(lab))
        else:
            rec['children'] = [self.node(k) for k in self.d.children(lab) if self.d.is_free(k)]
        return rec


def list_faces(shape, avoid=None):
    out = []
    ex = TopExp_Explorer(shape, TopAbs_FACE) if avoid is None else TopExp_Explorer(shape, TopAbs_FACE, avoid)
    while ex.More():
        out.append(TopoDS.Face(ex.Current()))
        ex.Next()
    return out


def main(argv):
    if len(argv) != 3:
        print('usage: cad_read.py <in.step|in.iges|in.brep> <out-prefix>', file=sys.stderr)
        return EXIT_USAGE
    src, prefix = argv[1], argv[2]
    t0 = time.time()
    is_brep = src.lower().endswith('.brep')
    try:
        if is_brep:
            shape = read_brep(src)
        else:
            d = Doc(src)
    except Exception as e:  # noqa: BLE001 - any failure to read is a verdict on the file, as in the browser
        print(f'cad_read: unreadable: {e}', file=sys.stderr)
        return EXIT_UNREADABLE
    t1 = time.time()
    if is_brep:
        # ImporterBrep::LoadFile: triangulate the whole shape (result ignored), then one root mesh node.
        w = Writer(None, prefix)
        triangulate(shape)
        root = {'name': '', 'meshes': w.shape_meshes(shape, named=False), 'children': []}
    else:
        w = Writer(d, prefix)
        root = {'name': '', 'meshes': [], 'children': []}
        for lab in d.children(d.st.Label()):
            if not d.is_free(lab):
                continue
            if not triangulate(XCAFDoc_ShapeTool.GetShape_s(lab)):
                continue
            root['children'].append(w.node(lab))
    w.close()
    if not w.meshes:
        return EXIT_EMPTY
    with open(prefix + '.json', 'w') as f:
        json.dump({'root': root, 'meshes': w.meshes}, f)
    print(json.dumps({
        'file': os.path.basename(src), 'readS': round(t1 - t0, 1), 'totalS': round(time.time() - t0, 1),
        'meshes': len(w.meshes), 'triangles': sum(m['ni'] for m in w.meshes) // 3,
        'maxDeflectionMm': round(w.max_defl, 4), 'binMiB': round(w.offset / 2**20, 1),
        'peakRss': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    }))
    return EXIT_OK


if __name__ == '__main__':
    sys.exit(main(sys.argv))
