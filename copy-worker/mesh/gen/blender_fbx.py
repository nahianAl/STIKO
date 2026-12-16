"""Blender: import a synthetic OBJ (make_big.mjs obj) and export it as a binary FBX, the seed fbx_tile.py grows.

usage: Blender -b --factory-startup --python blender_fbx.py -- <in.obj> <out.fbx>
"""
import sys

import bpy

src, out = sys.argv[sys.argv.index('--') + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=src)
bpy.ops.export_scene.fbx(filepath=out, use_selection=False, axis_forward='-Z', axis_up='Y', mesh_smooth_type='OFF')
