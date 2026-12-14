"""cad_read.py on real files: occt-import-js's own test files (installed with the app) and a curve-only STEP."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

pytest.importorskip('OCP')

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / 'cad_read.py'
FILES = HERE.parents[1] / 'node_modules' / 'occt-import-js' / 'test' / 'testfiles'


def read(src, tmp_path):
    p = subprocess.run([sys.executable, str(SCRIPT), str(src), str(tmp_path / 'dump')],
                       capture_output=True, text=True, timeout=300)
    meta = json.loads((tmp_path / 'dump.json').read_text()) if p.returncode == 0 else None
    return p, meta


def test_a_step_part_has_the_tree_occt_import_js_gives(tmp_path):
    p, meta = read(FILES / 'simple-basic-cube' / 'cube.stp', tmp_path)
    assert p.returncode == 0, p.stderr
    # occt-import-js returns this tree for the same file (see scripts/tests/stepToGlb.test.mjs).
    assert meta['root'] == {'name': '', 'meshes': [], 'children': [{'name': 'cube', 'meshes': [0], 'children': []}]}
    mesh = meta['meshes'][0]
    assert mesh['nv'] > 0 and mesh['ni'] > 0 and mesh['ni'] % 3 == 0
    stats = json.loads(p.stdout.strip().splitlines()[-1])
    assert stats['meshes'] == 1 and stats['triangles'] == mesh['ni'] // 3


def test_the_binary_holds_exactly_the_table(tmp_path):
    p, meta = read(FILES / 'simple-basic-cube' / 'cube.stp', tmp_path)
    assert p.returncode == 0, p.stderr
    expected = sum(m['nv'] * 3 * 4 * 2 + m['ni'] * 4 for m in meta['meshes'])
    assert (tmp_path / 'dump.bin').stat().st_size == expected


def test_iges_reads(tmp_path):
    p, meta = read(FILES / 'cube-10x10mm' / 'Cube 10x10.igs', tmp_path)
    assert p.returncode == 0, p.stderr
    assert len(meta['meshes']) >= 1


def test_brep_reads(tmp_path):
    p, meta = read(FILES / 'cax-if-brep' / 'as1_pe_203.brep', tmp_path)
    assert p.returncode == 0, p.stderr
    # occt-import-js 0.0.23 (importer-brep.cpp) gives this tree for this file: one root mesh node,
    # no XCAF assembly layer, 18 meshes, all unnamed and uncoloured.
    assert meta['root'] == {'name': '', 'meshes': list(range(18)), 'children': []}
    assert all(m['name'] == '' and m['color'] is None for m in meta['meshes'])


def test_a_curve_only_step_has_nothing_to_mesh(tmp_path):
    p, _ = read(HERE / 'fixtures' / 'wire.stp', tmp_path)
    assert p.returncode == 3, p.stderr


def test_junk_is_unreadable(tmp_path):
    junk = tmp_path / 'junk.step'
    junk.write_bytes(b'not a step file at all')
    p, _ = read(junk, tmp_path)
    assert p.returncode == 2


def test_usage(tmp_path):
    p = subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, text=True)
    assert p.returncode == 64
