"""Job logic for the Stiko copy worker, kept free of Modal so it can be tested on a laptop.

A job: download a file from a presigned GET URL, make its viewing copy (a GLB), PUT it to a presigned
URL and POST the result to Stiko's callback (/api/conversions/copy-callback).
- STEP / IGES / BREP: the browser's own converter (build_glb.mjs browser: occt-import-js in Node), or,
  when that cannot, Python OCP read the way occt-import-js does (cad_read.py) and the app's own GLB
  builder (build_glb.mjs). Spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md.
- OBJ / FBX / 3MF / STL / PLY / DAE / 3DS (only files over 100 MiB are ever sent): three.js's own
  loaders in Node (mesh/build_mesh.mjs), the copy written in layout v1 (lib/model/meshCopy.ts). Spec:
  docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.
- GLB / glTF (only files over 100 MiB are ever sent): the browser's own tidy-up, lib/model/optimizeGlb.ts,
  run here (gltf/build_gltf.mjs). Spec: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.

Download, upload, callback and URL checks are the CAD worker's (cad-worker/worker_core.py, copied
beside this file in the image). Failures are kept apart the same way:
- JobFailed: a verdict on the FILE (too large, unreadable, no geometry, too slow, output too large).
  Reported with ok=false; Stiko marks the file 'failed' for good.
- anything else: transient (a crash, an out-of-memory kill, the network). Nothing is reported; the
  claim goes stale after 30 minutes and Stiko retries, at most three attempts in all.
"""
import json
import subprocess
import sys
import time
from pathlib import Path

import worker_core
from worker_core import JobFailed

# The largest upload any tier accepts (520 MiB, counted like MAX_MODEL_BYTES in lib/fileFormats.ts),
# so bigger uploads (piece 2b) need no worker change for size.
MAX_INPUT_BYTES = 520 * 1024 * 1024
# The 1.4 GB customer STEP made a 381 MB copy; a bigger one would not open well in a browser anyway.
MAX_OUTPUT_BYTES = 400 * 1024 * 1024
READ_TIMEOUT_S = 720
BUILD_TIMEOUT_S = 240
# The upload of a copy (up to MAX_OUTPUT_BYTES, or MAX_INPUT_BYTES = 520 MiB for a GLB or glTF copy) must not be
# cut short by the CAD worker's 120 s default; 520 MiB in 600 s needs about 0.9 MiB/s (unmeasured at that size).
PUT_TIMEOUT_S = 600
HERE = Path(__file__).resolve().parent
NODE = 'node'
READ_SCRIPT = HERE / 'cad_read.py'
BUILD_SCRIPT = HERE / 'build_glb.mjs'
MESH_SCRIPT = HERE / 'mesh' / 'build_mesh.mjs'
# three's loaders read the whole file into one process. 24 GiB of heap in the 32 GiB container leaves
# room for the typed arrays, which live outside the heap.
MESH_HEAP_MB = 24576
MESH_TIMEOUT_S = 720
# build_mesh.mjs exit codes
MESH_UNREADABLE, MESH_EMPTY = 2, 3
# What a mesh copy's log line may hold: counts and the mode, never text from the file.
MESH_COUNT_KEYS = ('triangles', 'objects', 'materials', 'textures', 'morphed', 'missingImages',
                   'droppedAttributes', 'glbBytes', 'seconds', 'peakRssGiB')
MESH_SUFFIXES = {'.obj', '.fbx', '.3mf', '.stl', '.ply', '.dae', '.3ds'}
# The GLB and glTF route: the same heap, time limit and exit codes as the mesh route. Its copy may be bigger
# than its original (textures cannot shrink without changing the look, and an already well-packed file can
# come out a few bytes over), so its output cap is MAX_INPUT_BYTES (520 MiB), not MAX_OUTPUT_BYTES (400 MiB),
# and not the original's size (convert; plan amendment A2).
GLTF_SCRIPT = HERE / 'gltf' / 'build_gltf.mjs'
GLTF_SUFFIXES = {'.glb', '.gltf'}
# What a GLB copy's log line may hold: counts only.
GLTF_COUNT_KEYS = ('parts', 'droppedParts', 'primitivesBefore', 'primitives', 'triangles', 'lineIndices',
                   'centringVertices', 'glbBytes', 'seconds', 'peakRssGiB')
# The mesh fidelity gate's comparison (gate_file; app.py's mesh_gate). Its heap leaves the 32 GiB container
# room for the typed arrays, as MESH_HEAP_MB does.
COMPARE_SCRIPT = HERE / 'mesh' / 'compare_copy.mjs'
COMPARE_HEAP_MB = 28672
COMPARE_TIMEOUT_S = 1500

# Which reader a file goes to. Keep in step with occtFormatOf in lib/storageKeys.ts, and MESH_COPY_FORMATS
# and GLTF_COPY_FORMATS in lib/serverCopy.ts, which SERVER_COPY_FORMATS draws from. Rhino (3dm) is not taken
# until its own check passes (plan Task 11): the start route must never send one.
SUFFIX_BY_EXTENSION = {
    'step': '.step', 'stp': '.step', 'iges': '.iges', 'igs': '.iges', 'brep': '.brep',
    **{s[1:]: s for s in MESH_SUFFIXES},
    **{s[1:]: s for s in GLTF_SUFFIXES},
}

# cad_read.py exit codes
READ_OK, READ_UNREADABLE, READ_EMPTY = 0, 2, 3
# build_glb.mjs exit code: a STEP file with no curves either (wireframe mode)
BUILD_EMPTY = 3
# build_glb.mjs browser exit code: the browser's own converter could not make the copy
BROWSER_FAILED = 4
# The viewer gives up on its own conversion after 120 s; here the same converter gets 3 minutes before the
# OCP reader takes over. Spec amendment 2026-12-14.
BROWSER_TIMEOUT_S = 180
# The browser's converter only gets what a browser can be given: MAX_MODEL_BYTES (lib/fileFormats.ts).
# Larger files go straight to the OCP reader. On Modal, 2026-12-15, the browser's converter spent its
# full 3 minutes on a 281 MB STEP, and left every part empty in 286 and 485 MB BREPs and a 284 MB IGES.
BROWSER_MAX_BYTES = 100 * 1024 * 1024


def browser_can_open(src):
    return Path(src).stat().st_size <= BROWSER_MAX_BYTES


def input_suffix(filename):
    """The suffix the downloaded file is saved with ('.step', '.obj', ...), or None if this worker does not take it."""
    name = (filename or '').rsplit('/', 1)[-1].lower()
    dot = name.rfind('.')
    if dot <= 0:
        return None
    return SUFFIX_BY_EXTENSION.get(name[dot + 1:])


def validate_job(body, storage_hosts, callback_hosts, allow_local_http=False):
    return worker_core.validate_job(
        body, storage_hosts, callback_hosts, allow_local_http,
        accepts=lambda name: input_suffix(name) is not None,
        refusal='not a 3D file this worker copies',
    )


def run_read(src, prefix, run=subprocess.run, python=sys.executable):
    """cad_read.py: READ_OK, READ_UNREADABLE or READ_EMPTY. A timeout is a verdict; a crash is transient."""
    cmd = [python, str(READ_SCRIPT), str(src), str(prefix)]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=READ_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise JobFailed('timeout') from None
    if p.returncode in (READ_OK, READ_UNREADABLE, READ_EMPTY):
        return p.returncode
    # A signal (out of memory, SIGSEGV) or a traceback is not a verdict on the file.
    raise RuntimeError(f'cad_read.py exited {p.returncode}: ' + (p.stderr or '').strip()[-300:])


def run_build(args, run=subprocess.run, node=NODE):
    """build_glb.mjs <args>: 0 or BUILD_EMPTY. A timeout is a verdict; anything else is transient."""
    cmd = [node, str(BUILD_SCRIPT), *[str(a) for a in args]]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=BUILD_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise JobFailed('timeout') from None
    if p.returncode in (0, BUILD_EMPTY):
        return p.returncode
    raise RuntimeError(f'build_glb.mjs exited {p.returncode}: ' + (p.stderr or '').strip()[-300:])


def check_glb(glb, max_bytes=None):
    """A GLB, of at most max_bytes (MAX_OUTPUT_BYTES when None)."""
    glb = Path(glb)
    if not glb.exists() or glb.stat().st_size < 12:
        raise JobFailed('bad_glb')
    with open(glb, 'rb') as f:
        if f.read(4) != b'glTF':
            raise JobFailed('bad_glb')
    if glb.stat().st_size > (MAX_OUTPUT_BYTES if max_bytes is None else max_bytes):
        raise JobFailed('too_large_output')


def mesh_counts(stdout, keys=MESH_COUNT_KEYS):
    """build_mesh.mjs's (or build_gltf.mjs's, with GLTF_COUNT_KEYS) JSON line (its last line), keeping only
    the known numeric keys and the mode, so a log line can never carry text from the file, whatever the
    script printed."""
    lines = (stdout or '').strip().splitlines()
    try:
        data = json.loads(lines[-1]) if lines else None
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    out = {}
    if data.get('mode') in ('exact', 'merged'):
        out['mode'] = data['mode']
    for key in keys:
        value = data.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            out[key] = value
    return out


def crash_report(error):
    """The mesh fidelity gate's report of a step that crashed: an error, an out-of-memory kill, a timeout,
    or a call Modal gave up on. Only the error's class is named: its message can quote the file's path,
    a stack or the file's own text."""
    return {'error': 'crashed', 'class': type(error).__name__}


def gate_file(name, data, workdir, run=subprocess.run, node=NODE):
    """The mesh fidelity gate for one file (app.py's mesh_gate): the worker's copy (run_mesh or run_gltf, then
    check_glb), then compare_copy.mjs against three's own loading of the original. Always this file's own line, and
    never file content: a verdict ('error'), a crash in the build (crash_report), or the build's counts
    with the comparison's line, or with crash_report when the comparison crashed or ran out of time."""
    suffix = input_suffix(name)
    if suffix not in MESH_SUFFIXES and suffix not in GLTF_SUFFIXES:
        return {'name': name, 'error': 'not a mesh, GLB or glTF file this worker copies'}
    workdir = Path(workdir)
    src, glb = workdir / ('input' + suffix), workdir / 'copy.glb'
    src.write_bytes(data)
    t = time.time()
    try:
        if suffix in GLTF_SUFFIXES:
            counts = run_gltf(src, glb, run=run, node=node)
            check_glb(glb, max_bytes=MAX_INPUT_BYTES)
        else:
            counts = run_mesh(src, glb, run=run, node=node)
            check_glb(glb)
    except JobFailed as e:
        return {'name': name, 'error': str(e)}
    except Exception as e:  # noqa: BLE001 - a build crash or an out-of-memory kill fails this file's line only
        return {'name': name, **crash_report(e)}
    line = {'name': name, 'seconds': round(time.time() - t, 1), 'glbBytes': glb.stat().st_size, 'build': counts}
    cmd = [node, f'--max-old-space-size={COMPARE_HEAP_MB}', str(COMPARE_SCRIPT), suffix[1:], str(src), str(glb)]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=COMPARE_TIMEOUT_S)
    except Exception as e:  # noqa: BLE001 - over COMPARE_TIMEOUT_S (TimeoutExpired), or it could not start
        return {**line, 'compare': crash_report(e)}
    lines = (p.stdout or '').strip().splitlines()
    try:
        compare = json.loads(lines[-1])
    except (ValueError, IndexError):
        compare = {'error': f'compare_copy.mjs exited {p.returncode}'}
    return {**line, 'compare': compare}


def gate_lines(names, results):
    """mesh_fidelity's lines: one per file, in the files' order, whatever became of its call. Each result
    is mesh_gate's line, or the exception its call ended in (a crash, an out-of-memory kill,
    Modal's timeout, a call that could not be sent), which becomes a crash line for that file. A count of results
    that differs from the files' raises ValueError, after the lines that pair up."""
    for name, result in zip(names, results, strict=True):
        yield {'name': name, **crash_report(result)} if isinstance(result, BaseException) else result


def gate_passed(line):
    """One mesh_fidelity line passes only when its compare is a dict whose "ok" is exactly True, with no
    "error" on the line or in the compare (a verdict, a crash, a compare that printed no line)."""
    compare = line.get('compare') if isinstance(line, dict) else None
    return isinstance(compare, dict) and 'error' not in line and 'error' not in compare and compare.get('ok') is True


def gate_verdict(lines):
    """mesh_fidelity's last line: PASS only when there is at least one line and every line passes
    (gate_passed); the counts, and the names of the lines that failed, in their order."""
    lines = list(lines)
    failing = [line.get('name') if isinstance(line, dict) else None for line in lines if not gate_passed(line)]
    return {'gate': 'PASS' if lines and not failing else 'FAIL', 'files': len(lines),
            'passed': len(lines) - len(failing), 'failed': len(failing), 'failing': failing}


def _run_node_copy(script, args, label, count_keys, run, node):
    """The two Node copy routes (mesh/build_mesh.mjs and gltf/build_gltf.mjs) share one exit-code contract,
    kept here: exit 2 (unreadable), exit 3 (nothing to draw) and a timeout are verdicts (JobFailed); any other
    non-zero exit (a crash, an out-of-memory kill) is transient (RuntimeError, retried). On exit 0 the counts
    (only count_keys and the mode, never text from the file) are logged under `label` and returned."""
    cmd = [node, f'--max-old-space-size={MESH_HEAP_MB}', str(script), *args]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=MESH_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise JobFailed('timeout') from None
    if p.returncode == MESH_UNREADABLE:
        raise JobFailed('unreadable')
    if p.returncode == MESH_EMPTY:
        raise JobFailed('no displayable geometry')
    if p.returncode != 0:
        raise RuntimeError(f'{Path(script).name} exited {p.returncode}: ' + (p.stderr or '').strip()[-300:])
    counts = mesh_counts(p.stdout, count_keys)
    print(f'copy-worker: {label} copy {json.dumps(counts)}')
    return counts


def run_mesh(src, glb, run=subprocess.run, node=NODE):
    """mesh/build_mesh.mjs: the copy of an OBJ, FBX, 3MF, STL, PLY, DAE or 3DS file, read by three's own
    loaders as a browser reads it. Unreadable, nothing to draw and a timeout are verdicts; anything else
    (a crash, an out-of-memory kill) is transient (_run_node_copy). Logs and returns the counts."""
    return _run_node_copy(MESH_SCRIPT, [Path(src).suffix[1:], str(src), str(glb)], 'mesh', MESH_COUNT_KEYS, run, node)


def run_gltf(src, glb, run=subprocess.run, node=NODE):
    """gltf/build_gltf.mjs: the copy of a GLB or glTF file, optimizeGlb's as the browser makes it. A refusal or
    an unreadable file, nothing to draw and a timeout are verdicts; anything else (a crash, an out-of-memory
    kill) is transient (_run_node_copy). Logs and returns the counts."""
    return _run_node_copy(GLTF_SCRIPT, [str(src), str(glb)], 'gltf', GLTF_COUNT_KEYS, run, node)


def run_browser(src, glb, run=subprocess.run, node=NODE):
    """build_glb.mjs browser: the browser's own converter (occt-import-js 0.0.23, OpenCascade 7.6.1), so a
    copy of any file the browser can open is exactly the browser's. True when it made the copy. Never a
    verdict: whatever stops it (too big for its 2 GiB WASM memory, too slow, unreadable, a crash), the OCP
    reader decides."""
    cmd = [node, str(BUILD_SCRIPT), 'browser', str(src), str(glb)]
    try:
        p = run(cmd, capture_output=True, text=True, timeout=BROWSER_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        reason = f'over {BROWSER_TIMEOUT_S} s'
    else:
        if p.returncode == 0:
            return True
        reason = f'exit {p.returncode}: ' + (p.stderr or '').strip()[-300:]
    Path(glb).unlink(missing_ok=True)
    print(f'copy-worker: the browser converter did not make the copy ({reason}); using the OCP reader', file=sys.stderr)
    return False


def convert(src, workdir, glb, run=subprocess.run, use_browser=True):
    """src → glb. First the browser's own converter (run_browser), for a file a browser could be given
    (BROWSER_MAX_BYTES). When it cannot, or the file is larger, the OCP reader, the way the browser's
    STEPLoader would (stepToGlb in lib/model/stepToGlb.ts): the surfaces if there are any; for a STEP file
    without them, its curves; otherwise a verdict. Returns which route made the copy: 'browser', 'ocp',
    'mesh' or 'gltf'. use_browser=False forces the OCP route for a CAD file, for the fidelity gate only; a
    mesh file always takes the mesh route, and a GLB or glTF file the gltf route, whose copy may be as big as
    MAX_INPUT_BYTES (520 MiB)."""
    if Path(src).suffix in MESH_SUFFIXES:
        run_mesh(src, glb, run=run)
        check_glb(glb)
        return 'mesh'
    if Path(src).suffix in GLTF_SUFFIXES:
        run_gltf(src, glb, run=run)
        check_glb(glb, max_bytes=MAX_INPUT_BYTES)
        return 'gltf'
    if use_browser and browser_can_open(src) and run_browser(src, glb, run=run):
        check_glb(glb)
        return 'browser'
    prefix = Path(workdir) / 'dump'
    read = run_read(src, prefix, run=run)
    if read == READ_OK:
        if run_build(['mesh', prefix, glb], run=run) != 0:
            raise RuntimeError('build_glb.mjs found nothing in a dump that has meshes')
    else:
        reason = 'unreadable' if read == READ_UNREADABLE else 'no displayable geometry'
        if Path(src).suffix != '.step' or run_build(['wireframe', src, glb], run=run) == BUILD_EMPTY:
            raise JobFailed(reason)
    check_glb(glb)
    return 'ocp'


def process_job(job, workdir, *, convert=convert, sleep=time.sleep):
    """Run one job end to end and report it. Returns the payload it attempted to send (the callback
    may still have failed), or None when nothing was sent because the failure was transient."""
    workdir = Path(workdir)
    base = {'fileId': job['fileId'], 'claimId': job['claimId'], 'token': job['token']}
    src, glb = workdir / ('input' + input_suffix(job['filename'])), workdir / 'copy.glb'
    try:
        worker_core.download(job['sourceUrl'], src, max_bytes=MAX_INPUT_BYTES)
        started = time.monotonic()
        route = convert(src, workdir, glb)
        seconds = round(time.monotonic() - started, 1)
        worker_core.put_file(job['targetUrl'], glb, timeout=PUT_TIMEOUT_S)
        payload = {**base, 'ok': True, 'glbBytes': glb.stat().st_size}
        # Which route made the copy, so a broken browser route in the image cannot hide behind the OCP one.
        # Only the file id: never the token, the URLs or the filename.
        print(f'copy-worker: {job["fileId"]} made by {route} in {seconds} s')
    except JobFailed as e:
        payload = {**base, 'ok': False, 'reason': str(e)[:500]}
    except Exception as e:  # noqa: BLE001 - transient by definition; the claim goes stale and Stiko retries
        print(f'copy-worker: transient failure for {job["fileId"]}, not reported: {e!r}', file=sys.stderr)
        return None
    worker_core.post_callback(job['callbackUrl'], payload, sleep=sleep)
    return payload
