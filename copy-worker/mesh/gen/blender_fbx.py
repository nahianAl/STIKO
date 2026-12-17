"""Blender: import a synthetic OBJ (make_big.mjs obj or obj-exact) and export it as a binary FBX.

usage: Blender -b --factory-startup --python blender_fbx.py -- <in.obj> <out.fbx> [--textured]

Without --textured: the OBJ as it is, the seed fbx_tile.py grows. With --textured, every tile instead
gets five materials in bands of 16 grid rows: three with an image made here from code (noise over a
ripple, no file from anywhere else), a fourth that uses the first one's image again, and one plain
colour. The images are embedded in the FBX (path_mode COPY, embed_textures), as most exporters do.
"""
import shutil
import sys
import tempfile
from pathlib import Path

import bpy
import numpy as np

args = sys.argv[sys.argv.index('--') + 1:]
src, out = args[:2]
textured = '--textured' in args[2:]

BAND = 2 * 128 * 16  # triangles in 16 rows of a 128 × 128-quad tile (make_big.mjs)
# About 100 MB of PNG between them, so the FBX is over 100 MiB with obj-exact's 45 tiles (about 34 MB).
IMAGES = {'rock': (4096, 4096, 1, (0.45, 0.42, 0.38)), 'grass': (4096, 4096, 2, (0.25, 0.5, 0.2)), 'sand': (4096, 2048, 3, (0.8, 0.7, 0.5))}


def image(name, width, height, seed, base, folder):
    """An RGB PNG of noise over a ripple, saved in folder so the exporter can embed its bytes."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    ripple = 0.08 * np.sin(x * 0.031 + seed) * np.cos(y * 0.017)
    rgb = np.clip(np.asarray(base, np.float32) + ripple[..., None] + rng.normal(0, 0.06, (height, width, 3)).astype(np.float32), 0, 1)
    pixels = np.concatenate([rgb, np.ones((height, width, 1), np.float32)], axis=2)
    img = bpy.data.images.new(name, width, height, alpha=False)
    img.pixels.foreach_set(pixels.ravel())
    img.filepath_raw = str(folder / f'{name}.png')
    img.file_format = 'PNG'
    img.save()
    return img


def material(name, img=None, colour=None):
    mat = bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = nodes['Principled BSDF']
    if img is not None:
        tex = nodes.new('ShaderNodeTexImage')
        tex.image = img
        mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    else:
        bsdf.inputs['Base Color'].default_value = colour
    return mat


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=src)
folder = Path(tempfile.mkdtemp(prefix='blender_fbx_'))
try:
    if textured:
        imgs = {name: image(name, *spec, folder) for name, spec in IMAGES.items()}
        mats = [material('rock', imgs['rock']), material('grass', imgs['grass']), material('sand', imgs['sand']),
                material('rock_again', imgs['rock']), material('paint', colour=(0.8, 0.3, 0.2, 1))]
        meshes = sorted((o for o in bpy.data.objects if o.type == 'MESH'), key=lambda o: o.name)
        for k, obj in enumerate(meshes):
            me = obj.data
            me.materials.clear()
            for mat in mats:
                me.materials.append(mat)
            n = len(me.polygons)
            me.polygons.foreach_set('material_index', ((np.arange(n) // BAND + k) % len(mats)).astype(np.int32))
            me.update()
    bpy.ops.export_scene.fbx(filepath=out, use_selection=False, axis_forward='-Z', axis_up='Y', mesh_smooth_type='OFF',
                             path_mode='COPY' if textured else 'AUTO', embed_textures=textured)
finally:
    shutil.rmtree(folder, ignore_errors=True)
