"""copy_core against fake runners and a fake storage + callback server. No Modal, no OCP."""
import json
import re
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE.parents[1] / 'cad-worker'))
import copy_core  # noqa: E402
from worker_core import JobFailed, Refused  # noqa: E402

GLB = b'glTF' + b'\x02\x00\x00\x00' + b'\x0c\x00\x00\x00'
CLAIM = 'copy:1:2026-12-13T10:00:00.000Z'


class Fake(BaseHTTPRequestHandler):
    source = b'ISO-10303-21;'
    puts, callbacks = [], []

    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Length', str(len(Fake.source)))
        self.end_headers()
        self.wfile.write(Fake.source)

    def do_PUT(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        Fake.puts.append((self.path, self.headers['Content-Type'], body))
        self.send_response(200)
        self.end_headers()

    def do_POST(self):
        Fake.callbacks.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.send_response(200)
        self.end_headers()


@pytest.fixture
def server():
    Fake.source, Fake.puts, Fake.callbacks = b'ISO-10303-21;', [], []
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Fake)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_address[1]}'
    srv.shutdown()
    srv.server_close()


def job(base, **over):
    j = {'sourceUrl': f'{base}/source', 'targetUrl': f'{base}/target', 'callbackUrl': f'{base}/callback',
         'fileId': 'f1', 'claimId': CLAIM, 'token': 'tok', 'filename': 'Bracket.STP'}
    j.update(over)
    return j


class R:
    def __init__(self, returncode, stderr=''):
        self.returncode, self.stdout, self.stderr = returncode, '', stderr


def runner(read_rc=0, build_rc=0, write_glb=GLB, calls=None, browser_rc=4):
    """A fake subprocess.run. build_glb.mjs browser answers browser_rc ('timeout' raises; 0 writes the GLB);
    cad_read.py answers read_rc; build_glb.mjs mesh / wireframe answers build_rc and, on 0, writes the GLB.
    browser_rc defaults to 4 (the browser converter failed), so the OCP route runs."""
    def run(cmd, **kw):
        if calls is not None:
            calls.append(cmd)
        if cmd[1].endswith('cad_read.py'):
            return R(read_rc)
        rc = browser_rc if cmd[2] == 'browser' else build_rc
        if rc == 'timeout':
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=kw.get('timeout'))
        if rc == 0 and write_glb is not None:
            Path(cmd[-1]).write_bytes(write_glb)
        return R(rc)
    return run


def name_of(cmd):
    return cmd[1].rsplit('/', 1)[-1]


@pytest.fixture(autouse=True)
def inputs(tmp_path):
    """convert() sizes its input before choosing a route, so the inputs the tests name exist (empty)."""
    for suffix in ('.step', '.iges', '.brep'):
        (tmp_path / ('input' + suffix)).touch()


def sized(path, size):
    """A sparse file of exactly `size` bytes: no disk used, and only its size is read."""
    with open(path, 'wb') as f:
        f.truncate(size)
    return path


# --- names and jobs ---------------------------------------------------------------------------

@pytest.mark.parametrize('name,suffix', [
    ('Part.STEP', '.step'), ('a.stp', '.step'), ('b.IGS', '.iges'), ('c.iges', '.iges'), ('d.brep', '.brep'),
    ('dir/x.stp', '.step'), ('e.sldprt', None), ('f.glb', '.glb'), ('.step', None), ('noext', None), ('', None),
    ('Scan.OBJ', '.obj'), ('g.fbx', '.fbx'), ('h.3mf', '.3mf'), ('i.stl', '.stl'), ('j.ply', '.ply'),
    ('k.dae', '.dae'), ('l.3ds', '.3ds'), ('m.3dm', None), ('n.gltf', '.gltf'), ('Plant.GLB', '.glb'), ('.glb', None),
])
def test_input_suffix(name, suffix):
    assert copy_core.input_suffix(name) == suffix


def test_validate_job_takes_step_and_refuses_the_rest():
    body = {'sourceUrl': 'https://a.r2.cloudflarestorage.com/s', 'targetUrl': 'https://a.r2.cloudflarestorage.com/t',
            'callbackUrl': 'https://app.stiko.design/api/conversions/copy-callback', 'fileId': 'f',
            'claimId': CLAIM, 'token': 't', 'filename': 'x.stp'}
    storage, callback = ['.r2.cloudflarestorage.com'], ['app.stiko.design']
    assert copy_core.validate_job(body, storage, callback)['filename'] == 'x.stp'
    with pytest.raises(Refused) as e:
        copy_core.validate_job({**body, 'filename': 'x.sldprt'}, storage, callback)
    assert e.value.status == 422 and e.value.reason == 'not a 3D file this worker copies'
    assert copy_core.validate_job({**body, 'filename': 'scan.obj'}, storage, callback)['filename'] == 'scan.obj'


def test_the_caps_are_the_specs():
    assert copy_core.MAX_INPUT_BYTES == 545_259_520
    assert copy_core.MAX_OUTPUT_BYTES == 419_430_400
    assert copy_core.READ_TIMEOUT_S == 720
    assert copy_core.BROWSER_TIMEOUT_S == 180
    assert copy_core.BROWSER_MAX_BYTES == 104_857_600
    assert copy_core.MESH_TIMEOUT_S == 720
    assert copy_core.MESH_HEAP_MB == 24576


# --- the two subprocesses ---------------------------------------------------------------------

@pytest.mark.parametrize('rc', [0, 2, 3])
def test_run_read_returns_its_exit_code(tmp_path, rc):
    calls = []
    assert copy_core.run_read(tmp_path / 'input.step', tmp_path / 'dump', run=runner(read_rc=rc, calls=calls)) == rc
    assert name_of(calls[0]) == 'cad_read.py'
    assert calls[0][2:] == [str(tmp_path / 'input.step'), str(tmp_path / 'dump')]


@pytest.mark.parametrize('rc', [1, -9, 64])
def test_a_read_that_crashes_is_transient(tmp_path, rc):
    with pytest.raises(RuntimeError) as e:
        copy_core.run_read(tmp_path / 'input.step', tmp_path / 'dump', run=runner(read_rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_read_that_times_out_is_a_verdict(tmp_path):
    def run(*a, **k):
        raise subprocess.TimeoutExpired(cmd='cad_read.py', timeout=1)
    with pytest.raises(JobFailed, match='timeout'):
        copy_core.run_read(tmp_path / 'input.step', tmp_path / 'dump', run=run)


@pytest.mark.parametrize('rc', [0, 3])
def test_run_build_returns_its_exit_code(tmp_path, rc):
    calls = []
    assert copy_core.run_build(['wireframe', tmp_path / 'a.step', tmp_path / 'a.glb'], run=runner(build_rc=rc, calls=calls)) == rc
    assert name_of(calls[0]) == 'build_glb.mjs'


@pytest.mark.parametrize('rc', [1, -9, 64])
def test_a_build_that_crashes_is_transient(tmp_path, rc):
    with pytest.raises(RuntimeError) as e:
        copy_core.run_build(['mesh', tmp_path / 'dump', tmp_path / 'a.glb'], run=runner(build_rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_build_that_times_out_is_a_verdict(tmp_path):
    def run(*a, **k):
        raise subprocess.TimeoutExpired(cmd='build_glb.mjs', timeout=1)
    with pytest.raises(JobFailed, match='timeout'):
        copy_core.run_build(['mesh', tmp_path / 'dump', tmp_path / 'a.glb'], run=run)


# --- convert ----------------------------------------------------------------------------------

def test_surfaces_are_built_into_the_copy(tmp_path):
    calls = []
    made = copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(calls=calls))
    assert made == 'ocp'
    assert [name_of(c) for c in calls] == ['build_glb.mjs', 'cad_read.py', 'build_glb.mjs']
    assert calls[0][2:] == ['browser', str(tmp_path / 'input.step'), str(tmp_path / 'copy.glb')]
    assert calls[2][2:] == ['mesh', str(tmp_path / 'dump'), str(tmp_path / 'copy.glb')]


@pytest.mark.parametrize('read_rc', [2, 3])
def test_a_step_file_without_surfaces_falls_back_to_its_curves(tmp_path, read_rc):
    calls = []
    copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(read_rc=read_rc, calls=calls))
    assert calls[2][2:] == ['wireframe', str(tmp_path / 'input.step'), str(tmp_path / 'copy.glb')]


@pytest.mark.parametrize('read_rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry')])
def test_a_step_file_with_no_curves_either_is_a_verdict(tmp_path, read_rc, reason):
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(read_rc=read_rc, build_rc=3))


@pytest.mark.parametrize('suffix', ['.iges', '.brep'])
@pytest.mark.parametrize('read_rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry')])
def test_iges_and_brep_have_no_curve_fallback(tmp_path, suffix, read_rc, reason):
    calls = []
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(tmp_path / ('input' + suffix), tmp_path, tmp_path / 'copy.glb', run=runner(read_rc=read_rc, calls=calls))
    assert len(calls) == 2


def test_a_mesh_build_that_finds_nothing_is_transient(tmp_path):
    with pytest.raises(RuntimeError) as e:
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(build_rc=3))
    assert not isinstance(e.value, JobFailed)


def test_output_that_is_not_a_glb_is_a_verdict(tmp_path):
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(write_glb=b'nope'))


def test_output_over_the_cap_is_a_verdict(tmp_path, monkeypatch):
    monkeypatch.setattr(copy_core, 'MAX_OUTPUT_BYTES', 8)
    with pytest.raises(JobFailed, match='too_large_output'):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner())


# --- process_job ------------------------------------------------------------------------------

def fake_convert(src, workdir, glb):
    assert src.read_bytes() == Fake.source
    glb.write_bytes(GLB)
    return 'browser'


def test_success_uploads_the_copy_and_reports_it(server, tmp_path):
    payload = copy_core.process_job(job(server), tmp_path, convert=fake_convert, sleep=lambda s: None)
    assert payload == {'fileId': 'f1', 'claimId': CLAIM, 'token': 'tok', 'ok': True, 'glbBytes': len(GLB)}
    assert Fake.puts == [('/target', 'model/gltf-binary', GLB)]
    assert Fake.callbacks == [payload]


def test_success_logs_which_route_made_the_copy(server, tmp_path, capsys):
    def ocp(src, workdir, glb):
        glb.write_bytes(GLB)
        return 'ocp'
    copy_core.process_job(job(server), tmp_path, convert=ocp, sleep=lambda s: None)
    out = capsys.readouterr().out
    assert re.fullmatch(r'copy-worker: f1 made by ocp in \d+(\.\d+)? s\n', out)
    assert 'tok' not in out and server not in out and 'Bracket' not in out


def test_the_upload_gets_the_copy_timeout_not_the_cad_default(server, tmp_path, monkeypatch):
    calls = []
    real_put = copy_core.worker_core.put_file

    def recording_put(url, path, *args, **kwargs):
        calls.append(kwargs.get('timeout'))
        return real_put(url, path, *args, **kwargs)

    monkeypatch.setattr(copy_core.worker_core, 'put_file', recording_put)
    copy_core.process_job(job(server), tmp_path, convert=fake_convert, sleep=lambda s: None)
    assert calls == [copy_core.PUT_TIMEOUT_S]


def test_the_input_is_saved_under_its_reader_suffix(server, tmp_path):
    seen = []

    def convert(src, workdir, glb):
        seen.append(src.name)
        glb.write_bytes(GLB)
        return 'browser'

    copy_core.process_job(job(server, filename='Bracket.STP'), tmp_path, convert=convert, sleep=lambda s: None)
    copy_core.process_job(job(server, filename='frame.igs'), tmp_path, convert=convert, sleep=lambda s: None)
    assert seen == ['input.step', 'input.iges']


def test_over_the_input_cap_is_a_verdict_and_nothing_is_uploaded(server, tmp_path, monkeypatch):
    monkeypatch.setattr(copy_core, 'MAX_INPUT_BYTES', 4)
    payload = copy_core.process_job(job(server), tmp_path, convert=fake_convert, sleep=lambda s: None)
    assert payload['ok'] is False and payload['reason'] == 'too_large'
    assert Fake.puts == [] and Fake.callbacks == [payload]


def test_a_verdict_is_reported(server, tmp_path):
    def unreadable(src, workdir, glb):
        raise JobFailed('unreadable')
    payload = copy_core.process_job(job(server), tmp_path, convert=unreadable, sleep=lambda s: None)
    assert payload == {'fileId': 'f1', 'claimId': CLAIM, 'token': 'tok', 'ok': False, 'reason': 'unreadable'}
    assert Fake.puts == [] and Fake.callbacks == [payload]


def test_a_transient_failure_reports_nothing(server, tmp_path):
    def crash(src, workdir, glb):
        raise RuntimeError('killed')
    assert copy_core.process_job(job(server), tmp_path, convert=crash, sleep=lambda s: None) is None
    assert Fake.puts == [] and Fake.callbacks == []


def test_the_browser_converter_makes_the_copy_when_it_can(tmp_path):
    calls = []
    made = copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls))
    assert made == 'browser'
    assert [c[2:] for c in calls] == [['browser', str(tmp_path / 'input.step'), str(tmp_path / 'copy.glb')]]


@pytest.mark.parametrize('browser_rc', [4, 1, -9, 'timeout'])
def test_any_browser_failure_hands_over_to_the_ocp_reader(tmp_path, browser_rc):
    calls = []
    made = copy_core.convert(tmp_path / 'input.iges', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=browser_rc, calls=calls))
    assert made == 'ocp'
    assert [name_of(c) for c in calls] == ['build_glb.mjs', 'cad_read.py', 'build_glb.mjs']


def test_a_failed_browser_attempt_leaves_no_file_behind(tmp_path):
    glb = tmp_path / 'copy.glb'
    glb.write_bytes(b'half a file')
    assert copy_core.run_browser(tmp_path / 'input.step', glb, run=runner(browser_rc=1)) is False
    assert not glb.exists()


def test_the_browser_attempt_has_its_time_limit(tmp_path):
    seen = []

    def run(cmd, **kw):
        seen.append(kw.get('timeout'))
        return R(4)
    copy_core.run_browser(tmp_path / 'input.step', tmp_path / 'copy.glb', run=run)
    assert seen == [180]


def test_a_browser_copy_that_is_not_a_glb_is_a_verdict(tmp_path):
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, write_glb=b'nope'))


def test_the_ocp_route_can_be_forced_for_the_fidelity_gate(tmp_path):
    calls = []
    made = copy_core.convert(tmp_path / 'input.step', tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls), use_browser=False)
    assert made == 'ocp'
    assert name_of(calls[0]) == 'cad_read.py'


def test_a_file_a_browser_could_be_given_tries_the_browser_converter_first(tmp_path):
    src = sized(tmp_path / 'input.step', copy_core.BROWSER_MAX_BYTES)
    calls = []
    made = copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls))
    assert made == 'browser'
    assert [c[2] for c in calls] == ['browser']


@pytest.mark.parametrize('suffix', ['.step', '.iges', '.brep'])
def test_a_file_over_the_browser_limit_goes_straight_to_the_ocp_reader(tmp_path, suffix):
    src = sized(tmp_path / ('input' + suffix), copy_core.BROWSER_MAX_BYTES + 1)
    calls = []
    made = copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=runner(browser_rc=0, calls=calls))
    assert made == 'ocp'
    assert [name_of(c) for c in calls] == ['cad_read.py', 'build_glb.mjs']
    assert calls[1][2] == 'mesh'


# --- the mesh route ---------------------------------------------------------------------------

MESH = ('.obj', '.fbx', '.3mf', '.stl', '.ply', '.dae', '.3ds')
COUNTS = '{"mode":"exact","triangles":72,"objects":1,"materials":1,"textures":0,"morphed":0,"missingImages":0,"droppedAttributes":0,"glbBytes":4000,"seconds":0.5,"peakRssGiB":0.2}\n'


def mesh_runner(rc=0, write_glb=GLB, calls=None, stdout=COUNTS):
    """A fake subprocess.run for build_mesh.mjs: rc 0 writes the GLB and prints the counts line;
    'timeout' raises."""
    def run(cmd, **kw):
        if calls is not None:
            calls.append((cmd, kw))
        if rc == 'timeout':
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=kw.get('timeout'))
        r = R(rc)
        if rc == 0:
            if write_glb is not None:
                Path(cmd[-1]).write_bytes(write_glb)
            r.stdout = stdout
        return r
    return run


@pytest.mark.parametrize('suffix', MESH)
def test_a_mesh_file_goes_to_build_mesh_and_nothing_else(tmp_path, suffix):
    calls = []
    src, glb = tmp_path / ('input' + suffix), tmp_path / 'copy.glb'
    assert copy_core.convert(src, tmp_path, glb, run=mesh_runner(calls=calls)) == 'mesh'
    assert len(calls) == 1
    cmd, kw = calls[0]
    assert cmd == ['node', '--max-old-space-size=24576', str(copy_core.MESH_SCRIPT), suffix[1:], str(src), str(glb)]
    assert kw['timeout'] == 720


def test_a_big_mesh_file_is_never_given_to_the_browser_converter(tmp_path):
    src = sized(tmp_path / 'input.obj', 300 * 1024 * 1024)
    calls = []
    copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=mesh_runner(calls=calls))
    assert [c[0][2] for c in calls] == [str(copy_core.MESH_SCRIPT)]


@pytest.mark.parametrize('rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry'), ('timeout', 'timeout')])
def test_mesh_verdicts(tmp_path, rc, reason):
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(tmp_path / 'input.fbx', tmp_path, tmp_path / 'copy.glb', run=mesh_runner(rc=rc))


@pytest.mark.parametrize('rc', [1, -9, 64, 137])
def test_a_mesh_build_that_crashes_is_transient(tmp_path, rc):
    with pytest.raises(RuntimeError) as e:
        copy_core.convert(tmp_path / 'input.stl', tmp_path, tmp_path / 'copy.glb', run=mesh_runner(rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_mesh_copy_that_is_not_a_glb_is_a_verdict(tmp_path):
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(tmp_path / 'input.ply', tmp_path, tmp_path / 'copy.glb', run=mesh_runner(write_glb=b'nope'))


def test_mesh_counts_keep_numbers_and_the_mode_only():
    line = '{"mode":"merged","triangles":5,"name":"secret-part-name","seconds":1.5,"flag":true}\n'
    assert copy_core.mesh_counts(line) == {'mode': 'merged', 'triangles': 5, 'seconds': 1.5}
    assert copy_core.mesh_counts('noise\n' + line) == {'mode': 'merged', 'triangles': 5, 'seconds': 1.5}
    assert copy_core.mesh_counts('{"mode":"secret"}') == {}
    assert copy_core.mesh_counts('not json') == {}
    assert copy_core.mesh_counts('') == {}


def test_the_mesh_route_logs_counts_and_no_names(tmp_path, capsys):
    secret = '{"mode":"exact","triangles":72,"name":"secret-part-name"}\n'
    counts = copy_core.run_mesh(tmp_path / 'input.obj', tmp_path / 'copy.glb', run=mesh_runner(stdout=secret))
    out = capsys.readouterr().out
    assert counts == {'mode': 'exact', 'triangles': 72}
    assert out == 'copy-worker: mesh copy {"mode": "exact", "triangles": 72}\n'


def test_a_mesh_job_is_saved_under_its_suffix(server, tmp_path):
    seen = []

    def convert(src, workdir, glb):
        seen.append(src.name)
        glb.write_bytes(GLB)
        return 'mesh'

    payload = copy_core.process_job(job(server, filename='Scan.OBJ'), tmp_path, convert=convert, sleep=lambda s: None)
    assert seen == ['input.obj'] and payload['ok'] is True


# ---- The mesh fidelity gate (app.py's mesh_gate and mesh_fidelity): every file gets its own line. ----

COMPARED = '{"format":"obj","mode":"exact","ok":true}\n'


def gate_runner(build_rc=0, compare=COMPARED, calls=None):
    """A fake subprocess.run for gate_file: build_mesh.mjs as mesh_runner fakes it; compare_copy.mjs prints
    `compare`, or raises when it is an exception."""
    build = mesh_runner(rc=build_rc)

    def run(cmd, **kw):
        if calls is not None:
            calls.append((cmd, kw))
        if cmd[2] in (str(copy_core.MESH_SCRIPT), str(copy_core.GLTF_SCRIPT)):
            return build(cmd, **kw)
        if isinstance(compare, BaseException):
            raise compare
        r = R(0)
        r.stdout = compare
        return r
    return run


def test_a_gate_file_is_copied_then_compared(tmp_path):
    calls = []
    line = copy_core.gate_file('big.obj', b'v 0 0 0', tmp_path, run=gate_runner(calls=calls))
    assert line['name'] == 'big.obj' and line['build']['mode'] == 'exact' and line['glbBytes'] == len(GLB)
    assert line['compare'] == {'format': 'obj', 'mode': 'exact', 'ok': True}
    cmd, kw = calls[1]
    assert cmd == ['node', '--max-old-space-size=28672', str(copy_core.COMPARE_SCRIPT), 'obj',
                   str(tmp_path / 'input.obj'), str(tmp_path / 'copy.glb')]
    assert kw['timeout'] == 1500


@pytest.mark.parametrize('rc', [1, -9, 137])
def test_a_gate_build_that_crashes_is_its_own_failed_line(tmp_path, rc):
    line = copy_core.gate_file('big.fbx', b'x', tmp_path, run=gate_runner(build_rc=rc))
    # run_mesh's RuntimeError quotes build_mesh.mjs's stderr: only the class goes out.
    assert line == {'name': 'big.fbx', 'error': 'crashed', 'class': 'RuntimeError'}


def test_a_gate_build_verdict_is_its_own_failed_line(tmp_path):
    assert copy_core.gate_file('big.ply', b'x', tmp_path, run=gate_runner(build_rc=2)) == {'name': 'big.ply', 'error': 'unreadable'}


@pytest.mark.parametrize('error', [subprocess.TimeoutExpired(['node'], 1500), MemoryError(), OSError('/tmp/secret-part-name.obj')])
def test_a_gate_compare_that_crashes_keeps_the_build_and_names_the_class_only(tmp_path, error):
    line = copy_core.gate_file('big.stl', b'x', tmp_path, run=gate_runner(compare=error))
    assert line['build']['mode'] == 'exact'
    assert line['compare'] == {'error': 'crashed', 'class': type(error).__name__}
    assert 'secret' not in json.dumps(line)


def test_a_gate_compare_with_no_line_says_how_it_exited(tmp_path):
    line = copy_core.gate_file('big.dae', b'x', tmp_path, run=gate_runner(compare='could not compare: Error\n'))
    assert line['compare'] == {'error': 'compare_copy.mjs exited 0'}


def test_the_gate_takes_mesh_glb_and_gltf_files_only(tmp_path):
    assert copy_core.gate_file('part.step', b'x', tmp_path, run=gate_runner()) == {
        'name': 'part.step', 'error': 'not a mesh, GLB or glTF file this worker copies'}


@pytest.mark.parametrize('name,fmt', [('parts.glb', 'glb'), ('big.gltf', 'gltf')])
def test_a_gate_glb_or_gltf_file_is_copied_by_build_gltf_then_compared(tmp_path, name, fmt):
    calls = []
    line = copy_core.gate_file(name, b'glTF' + bytes(60), tmp_path, run=gate_runner(calls=calls))
    assert 'error' not in line and line['compare']['ok'] is True
    assert calls[0][0] == ['node', '--max-old-space-size=24576', str(copy_core.GLTF_SCRIPT),
                           str(tmp_path / ('input.' + fmt)), str(tmp_path / 'copy.glb')]
    assert calls[1][0][3:] == [fmt, str(tmp_path / ('input.' + fmt)), str(tmp_path / 'copy.glb')]


def test_a_gate_glb_copy_may_be_bigger_than_its_original(tmp_path):
    # The fake build writes a 12-byte copy; this original is 11 bytes. A GLB copy's cap is MAX_INPUT_BYTES.
    line = copy_core.gate_file('tiny.glb', b'glTF' + bytes(7), tmp_path, run=gate_runner())
    assert 'error' not in line and line['compare']['ok'] is True and line['glbBytes'] == len(GLB)


def test_a_gate_glb_copy_over_the_input_cap_is_its_own_failed_line(tmp_path, monkeypatch):
    monkeypatch.setattr(copy_core, 'MAX_INPUT_BYTES', len(GLB) - 1)
    assert copy_core.gate_file('tiny.glb', b'glTF' + bytes(7), tmp_path, run=gate_runner()) == {
        'name': 'tiny.glb', 'error': 'too_large_output'}


def test_every_gate_file_gets_its_own_line_in_order():
    class FunctionTimeoutError(Exception):  # what Modal raises for a call past its timeout
        pass

    passed = {'name': 'a.obj', 'compare': {'ok': True}}
    verdict = {'name': 'd.stl', 'error': 'unreadable'}
    results = iter([passed, MemoryError(), FunctionTimeoutError('/tmp/secret-part-name.3mf'), verdict])
    lines = list(copy_core.gate_lines(['a.obj', 'b.fbx', 'c.3mf', 'd.stl'], results))
    assert lines == [
        passed,
        {'name': 'b.fbx', 'error': 'crashed', 'class': 'MemoryError'},
        {'name': 'c.3mf', 'error': 'crashed', 'class': 'FunctionTimeoutError'},
        verdict,
    ]
    assert 'secret' not in json.dumps(lines)


def test_gate_lines_refuse_a_count_of_results_that_differs():
    lines = copy_core.gate_lines(['a.obj', 'b.fbx'], iter([{'name': 'a.obj'}]))
    assert next(lines) == {'name': 'a.obj'}
    with pytest.raises(ValueError):
        next(lines)


def test_the_gate_verdict_passes_only_when_every_line_passes():
    passed = {'name': 'a.obj', 'build': {'mode': 'exact'}, 'compare': {'ok': True, 'failed': []}}
    assert copy_core.gate_verdict([passed, {**passed, 'name': 'b.fbx'}]) == {
        'gate': 'PASS', 'files': 2, 'passed': 2, 'failed': 0, 'failing': []}
    lines = [
        passed,
        {'name': 'b.fbx', 'compare': {'ok': False, 'failed': ['rays']}},
        {'name': 'c.3mf', 'error': 'crashed', 'class': 'MemoryError'},
        {'name': 'd.stl', 'error': 'unreadable'},
        {'name': 'e.ply', 'build': {}, 'compare': {'error': 'crashed', 'class': 'TimeoutExpired'}},
        {'name': 'f.dae', 'build': {}, 'compare': {'error': 'compare_copy.mjs exited 2'}},
        {'name': 'g.3ds', 'build': {}, 'compare': {'ok': 'true'}},   # only True itself passes
        {'name': 'h.obj', 'build': {}},                              # no compare at all
    ]
    assert copy_core.gate_verdict(iter(lines)) == {
        'gate': 'FAIL', 'files': 8, 'passed': 1, 'failed': 7,
        'failing': ['b.fbx', 'c.3mf', 'd.stl', 'e.ply', 'f.dae', 'g.3ds', 'h.obj']}


def test_a_gate_with_no_files_does_not_pass():
    assert copy_core.gate_verdict([]) == {'gate': 'FAIL', 'files': 0, 'passed': 0, 'failed': 0, 'failing': []}


# ---- The GLB and glTF route (gltf/build_gltf.mjs) ----

GLTF = ('.glb', '.gltf')
GLTF_COUNTS = ('{"parts":5,"droppedParts":0,"primitivesBefore":9,"primitives":5,"triangles":10,"lineIndices":0,'
               '"centringVertices":2,"glbBytes":4000,"seconds":0.5,"peakRssGiB":0.2}\n')
MIB = 1024 * 1024


def gltf_runner(rc=0, copy_size=len(GLB), calls=None, stdout=GLTF_COUNTS, write_glb=GLB):
    """A fake subprocess.run for build_gltf.mjs: rc 0 writes a GLB of copy_size bytes (sparse past its header)
    and prints the counts line; write_glb other than a GLB writes those bytes as they are (a copy that is not
    a GLB); 'timeout' raises."""
    def run(cmd, **kw):
        if calls is not None:
            calls.append((cmd, kw))
        if rc == 'timeout':
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=kw.get('timeout'))
        r = R(rc)
        if rc == 0:
            out = Path(cmd[-1])
            out.write_bytes(write_glb)
            if write_glb is GLB:
                with open(out, 'r+b') as f:
                    f.truncate(copy_size)
            r.stdout = stdout
        return r
    return run


@pytest.mark.parametrize('suffix', GLTF)
def test_a_glb_or_gltf_file_goes_to_build_gltf_and_nothing_else(tmp_path, suffix):
    calls = []
    src, glb = sized(tmp_path / ('input' + suffix), 300 * MIB), tmp_path / 'copy.glb'
    assert copy_core.convert(src, tmp_path, glb, run=gltf_runner(calls=calls)) == 'gltf'
    assert len(calls) == 1
    cmd, kw = calls[0]
    assert cmd == ['node', '--max-old-space-size=24576', str(copy_core.GLTF_SCRIPT), str(src), str(glb)]
    assert kw['timeout'] == 720


def test_the_gltf_cap_is_the_input_cap_not_the_output_cap():
    # A2: 520 MiB, the largest original the worker accepts; the other routes keep 400 MiB.
    assert copy_core.MAX_INPUT_BYTES == 520 * MIB and copy_core.MAX_OUTPUT_BYTES == 400 * MIB


@pytest.mark.parametrize('suffix', GLTF)
def test_a_glb_copy_may_be_bigger_than_its_original_and_than_400_mib(tmp_path, suffix):
    # A copy of 450 MiB from a 300 MiB original: over MAX_OUTPUT_BYTES and over its original, under 520 MiB.
    src = sized(tmp_path / ('input' + suffix), 300 * MIB)
    assert copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=450 * MIB)) == 'gltf'


def test_a_glb_copy_of_exactly_520_mib_is_fine(tmp_path):
    src = sized(tmp_path / 'input.glb', 500 * MIB)
    assert copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=520 * MIB)) == 'gltf'


@pytest.mark.parametrize('suffix', GLTF)
def test_a_glb_copy_over_520_mib_is_a_verdict(tmp_path, suffix):
    src = sized(tmp_path / ('input' + suffix), 150 * MIB)
    with pytest.raises(JobFailed, match='too_large_output'):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=520 * MIB + 1))


def test_the_gltf_cap_is_read_when_the_copy_is_checked(tmp_path, monkeypatch):
    monkeypatch.setattr(copy_core, 'MAX_INPUT_BYTES', 1000)
    src = sized(tmp_path / 'input.glb', 200)
    assert copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=1000)) == 'gltf'
    with pytest.raises(JobFailed, match='too_large_output'):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=1001))


def test_the_other_routes_keep_the_400_mib_cap(tmp_path):
    src = sized(tmp_path / 'input.obj', 100 * MIB)
    with pytest.raises(JobFailed, match='too_large_output'):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(copy_size=400 * MIB + 1))


@pytest.mark.parametrize('rc,reason', [(2, 'unreadable'), (3, 'no displayable geometry'), ('timeout', 'timeout')])
def test_gltf_verdicts(tmp_path, rc, reason):
    src = sized(tmp_path / 'input.glb', 200 * MIB)
    with pytest.raises(JobFailed, match=reason):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(rc=rc))


@pytest.mark.parametrize('rc', [1, -9, 64, 137])
def test_a_gltf_build_that_crashes_is_transient(tmp_path, rc):
    src = sized(tmp_path / 'input.gltf', 200 * MIB)
    with pytest.raises(RuntimeError) as e:
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(rc=rc))
    assert not isinstance(e.value, JobFailed)


def test_a_crash_names_the_script_that_crashed_and_both_routes_share_the_contract(tmp_path):
    with pytest.raises(RuntimeError, match=r'^build_mesh\.mjs exited 9: boom$'):
        copy_core.run_mesh(tmp_path / 'input.obj', tmp_path / 'copy.glb', run=lambda cmd, **kw: R(9, stderr='boom'))
    with pytest.raises(RuntimeError, match=r'^build_gltf\.mjs exited 9: boom$'):
        copy_core.run_gltf(tmp_path / 'input.glb', tmp_path / 'copy.glb', run=lambda cmd, **kw: R(9, stderr='boom'))


def test_a_gltf_copy_that_is_not_a_glb_is_a_verdict(tmp_path):
    src = sized(tmp_path / 'input.glb', 200 * MIB)
    with pytest.raises(JobFailed, match='bad_glb'):
        copy_core.convert(src, tmp_path, tmp_path / 'copy.glb', run=gltf_runner(write_glb=b'nope'))


def test_the_gltf_route_logs_counts_and_no_names(tmp_path, capsys):
    secret = '{"parts":3,"droppedParts":0,"name":"secret-part-name","mode":"exact","triangles":7}\n'
    counts = copy_core.run_gltf(tmp_path / 'input.glb', tmp_path / 'copy.glb', run=gltf_runner(stdout=secret))
    out = capsys.readouterr().out
    assert counts == {'mode': 'exact', 'parts': 3, 'droppedParts': 0, 'triangles': 7}
    assert out == 'copy-worker: gltf copy {"mode": "exact", "parts": 3, "droppedParts": 0, "triangles": 7}\n'


def test_the_gltf_counts_keep_their_own_keys():
    assert copy_core.mesh_counts(GLTF_COUNTS, copy_core.GLTF_COUNT_KEYS) == json.loads(GLTF_COUNTS)
    assert len(copy_core.GLTF_COUNT_KEYS) == 10 and 'centringVertices' in copy_core.GLTF_COUNT_KEYS
    assert copy_core.mesh_counts(GLTF_COUNTS) == {'triangles': 10, 'glbBytes': 4000, 'seconds': 0.5, 'peakRssGiB': 0.2}


def test_a_gltf_job_is_saved_under_its_suffix(server, tmp_path):
    seen = []

    def convert(src, workdir, glb):
        seen.append(src.name)
        glb.write_bytes(GLB)
        return 'gltf'

    payload = copy_core.process_job(job(server, filename='Plant.GLTF'), tmp_path, convert=convert, sleep=lambda s: None)
    assert seen == ['input.gltf'] and payload['ok'] is True
