"""Stiko copy worker on Modal: 3D files -> their viewing copy (GLB), on CPUs.

Spec: docs/superpowers/specs/2026-12-13-step-server-copies-design.md. The NVIDIA CAD worker
(cad-worker/, app stiko-cad-worker) is a separate app; nothing here touches it.
Mesh files (OBJ, FBX, 3MF, STL, PLY, DAE, 3DS): docs/superpowers/specs/2026-12-15-large-mesh-copies-design.md.
GLB and glTF files: docs/superpowers/specs/2026-12-18-large-glb-copies-design.md.

Deploy (from the repo root):    modal deploy copy-worker/app.py
Fidelity gate (ephemeral app):  modal run copy-worker/app.py::fidelity --samples DIR --out DIR [--ocp-only]
See README.md for the secret, the runbook and the gate.
"""
import os
import sys
import tempfile
import time
from pathlib import Path

import modal

try:
    import fastapi
except ImportError:  # the copy image has no fastapi; only the web image serves requests
    fastapi = None

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
APP_DIR = '/root/app'
WORK = f'{APP_DIR}/copy-worker'
NODE = 'v24.24.0'
NODE_DIR = f'/opt/node-{NODE}-linux-x64'

secret = modal.Secret.from_name('stiko-copy-worker')

# The copy image: Node for the browser's own converter (occt-import-js, the version in package.json), the
# app's GLB builder and three.js's own loaders for mesh files (mesh/); Python OCP for files that converter
# cannot open. build_glb.mjs and the app's lib/model/ files sit at the same relative paths as in the repo,
# so its imports resolve the same way here as on a laptop. The lib/ files are copied at deploy time:
# redeploy after changing them. The occt-import-js, three and @gltf-transform pins below follow
# package.json, and meshoptimizer and fflate the versions its lockfile resolves: change them whenever
# those change. linkedom is the worker's own.
copy_image = (
    modal.Image.debian_slim(python_version='3.12')
    .apt_install('curl', 'xz-utils', 'libgl1', 'libglu1-mesa', 'libxrender1', 'libxext6', 'libx11-6', 'libxi6',
                 'libxcursor1', 'libxft2', 'libxinerama1')
    .run_commands(
        f'curl -fsSL https://nodejs.org/dist/{NODE}/node-{NODE}-linux-x64.tar.xz | tar -xJ -C /opt',
        f'ln -s {NODE_DIR}/bin/node /usr/local/bin/node',
        f'mkdir -p {APP_DIR} && echo \'{{"type":"module","private":true}}\' > {APP_DIR}/package.json',
        f'cd {APP_DIR} && {NODE_DIR}/bin/npm install --no-audit --no-fund @gltf-transform/core@4.4.2 '
        '@gltf-transform/extensions@4.4.2 @gltf-transform/functions@4.4.2 meshoptimizer@1.0.1 fflate@0.8.2 '
        'linkedom@0.18.15 three@0.169.0 occt-import-js@0.0.23',
    )
    .uv_pip_install('cadquery-ocp==8.0.1.1.0', 'numpy==2.5.5')
    .add_local_file(REPO / 'lib' / 'model' / 'stepToGlb.ts', f'{APP_DIR}/lib/model/stepToGlb.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'stepWireframe.ts', f'{APP_DIR}/lib/model/stepWireframe.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'partTree.ts', f'{APP_DIR}/lib/model/partTree.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'meshCopy.ts', f'{APP_DIR}/lib/model/meshCopy.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'buildEdges.ts', f'{APP_DIR}/lib/model/buildEdges.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'upAxis.ts', f'{APP_DIR}/lib/model/upAxis.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'creaseEdges.ts', f'{APP_DIR}/lib/model/creaseEdges.ts')  # the gate's edges
    # The linear dedup (the mesh and GLB routes), and the browser's own GLB tidy-up with its part line (the GLB route).
    .add_local_file(REPO / 'lib' / 'model' / 'fastDedup.ts', f'{APP_DIR}/lib/model/fastDedup.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'optimizeGlb.ts', f'{APP_DIR}/lib/model/optimizeGlb.ts')
    .add_local_file(REPO / 'lib' / 'model' / 'glbCopy.ts', f'{APP_DIR}/lib/model/glbCopy.ts')
    # The mesh route, without its tests, generators or local node_modules (the image installs its own).
    .add_local_dir(HERE / 'mesh', f'{WORK}/mesh',
                   ignore=lambda p: bool(p.parts) and p.parts[0] in ('tests', 'gen', 'node_modules'))
    # The GLB and glTF route, without its tests or local node_modules, as the mesh route.
    .add_local_dir(HERE / 'gltf', f'{WORK}/gltf',
                   ignore=lambda p: bool(p.parts) and p.parts[0] in ('tests', 'gen', 'node_modules'))
    .add_local_file(HERE / 'build_glb.mjs', f'{WORK}/build_glb.mjs')
    .add_local_file(HERE / 'cad_read.py', f'{WORK}/cad_read.py')
    .add_local_file(HERE / 'copy_core.py', f'{WORK}/copy_core.py')
    .add_local_file(REPO / 'cad-worker' / 'worker_core.py', f'{WORK}/worker_core.py')
)
web_image = (
    modal.Image.debian_slim(python_version='3.12')
    .uv_pip_install('fastapi[standard]==0.146.0')
    .add_local_file(HERE / 'copy_core.py', f'{WORK}/copy_core.py')
    .add_local_file(REPO / 'cad-worker' / 'worker_core.py', f'{WORK}/worker_core.py')
)

app = modal.App('stiko-copy-worker')


def _core():
    if WORK not in sys.path:
        sys.path.insert(0, WORK)
    import copy_core
    return copy_core


# No secrets here: this container parses untrusted files and process_job never reads the environment.
# max_containers bounds a burst of spend; at 2 cores / 32 GiB a container costs about $0.35 an hour.
# Time: the phase limits (browser 180 s, OCP read 720 s, build 240 s, PUT 600 s) add up to 1740 s, not
# counting the download, so a file that needs every phase's full limit is killed by Modal at 1500 s.
# That counts as transient: nothing is reported, the claim goes stale at 30 minutes (lib/serverCopy.ts),
# the next open retries, and the file is given up after 3 attempts. A whole-job deadline is planned for 2b.
# The mesh route has two phases: build_mesh.mjs (720 s) and the PUT (600 s), 1320 s plus the download; the GLB
# and glTF route the same, with build_gltf.mjs.
# Untrusted native parsing (OpenCascade): one container per job, so nothing is reused across customers,
# and no access to the Modal workspace.
@app.function(image=copy_image, cpu=2.0, memory=32768, timeout=1500, retries=0, max_containers=4,
              restrict_modal_access=True, single_use_containers=True)
def copy_job(job: dict):
    copy_core = _core()
    with tempfile.TemporaryDirectory() as d:
        result = copy_core.process_job(job, Path(d))
    # Modal keeps a spawned call's result: never leave the callback token in it.
    return {k: v for k, v in result.items() if k != 'token'} if isinstance(result, dict) else None


@app.function(image=web_image, secrets=[secret])
@modal.fastapi_endpoint(method='POST')
async def start(request: 'fastapi.Request'):
    import hmac

    from fastapi.responses import JSONResponse

    copy_core = _core()
    worker_core = copy_core.worker_core
    expected = os.environ.get('COPY_WORKER_SECRET', '')
    given = request.headers.get('x-worker-secret', '')
    if not expected or not hmac.compare_digest(given.encode(), expected.encode()):
        return JSONResponse({'error': 'unauthorized'}, status_code=401)
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({'error': 'body must be JSON'}, status_code=400)
    try:
        job = copy_core.validate_job(
            body,
            worker_core.parse_hosts(os.environ.get('WORKER_STORAGE_HOSTS', '.r2.cloudflarestorage.com')),
            worker_core.parse_hosts(os.environ.get('WORKER_CALLBACK_HOSTS', '')),
        )
    except worker_core.Refused as e:
        return JSONResponse({'error': e.reason}, status_code=e.status)
    try:
        call = await copy_job.spawn.aio(job)
    except Exception as e:  # noqa: BLE001
        print(f'copy-worker: spawn failed: {e!r}')
        return JSONResponse({'error': 'spawn failed'}, status_code=503)
    return {'callId': call.object_id}


# Untrusted native parsing, as in copy_job: no reuse across calls, no workspace access.
@app.function(image=copy_image, cpu=2.0, memory=32768, timeout=1500,
              restrict_modal_access=True, single_use_containers=True)
def copy_bytes(name: str, data: bytes, use_browser: bool = True) -> dict:
    """The fidelity gate only: the same conversion as copy_job, on bytes, with no storage or callback.
    use_browser=False forces the OCP route, so the gate can check it too. A mesh file always takes the mesh
    route, and a GLB or glTF file the gltf route. 'path' says which route made the copy."""
    copy_core = _core()
    suffix = copy_core.input_suffix(name)
    if suffix is None:
        return {'name': name, 'error': 'not a 3D file this worker copies'}
    with tempfile.TemporaryDirectory() as d:
        src, glb = Path(d) / ('input' + suffix), Path(d) / 'copy.glb'
        src.write_bytes(data)
        t = time.time()
        try:
            path = copy_core.convert(src, Path(d), glb, use_browser=use_browser)
        except copy_core.JobFailed as e:
            return {'name': name, 'error': str(e)}
        return {'name': name, 'path': path, 'seconds': round(time.time() - t, 2), 'glb': glb.read_bytes()}


@app.local_entrypoint()
def fidelity(samples: str, out: str, ocp_only: bool = False):
    """Copies every file the worker takes directly in `samples` to out/<name>.glb (STEP / IGES / BREP for copy-worker/fidelity.mjs, mesh files for copy-worker/mesh/compare_copy.mjs, GLB and glTF files for the gltf route).
    --ocp-only skips the browser's converter, to check the OCP route on the same files."""
    sys.path[:0] = [str(HERE), str(REPO / 'cad-worker')]
    import copy_core

    out_dir = Path(out)
    out_dir.mkdir(parents=True, exist_ok=True)
    files = sorted(p for p in Path(samples).iterdir() if p.is_file() and copy_core.input_suffix(p.name))
    for r in copy_bytes.starmap([(p.name, p.read_bytes(), not ocp_only) for p in files]):
        glb = r.pop('glb', None)
        if glb:
            (out_dir / (r['name'] + '.glb')).write_bytes(glb)
        print(r)


# The mesh fidelity gate: a 300 MB original and its copy do not fit a laptop, so the copy and the
# comparison both run here. Untrusted parsing, as in copy_job. Synthetic files only (copy-worker/mesh/gen/).
# The files reach it on a Modal Volume, mounted read-only at GATE_DIR for the gate's run only (mesh_fidelity's
# with_options), so the deployed app never refers to that Volume. They cannot come as call arguments: Modal
# keeps an argument over 2 MiB in its blob store, and a container with restrict_modal_access may not ask
# Modal's API for it (BlobGet answered 401 on 2026-12-16 and 2026-12-17, so no file was ever copied).
GATE_DIR = '/gate'


@app.function(image=copy_image, cpu=2.0, memory=32768, timeout=2400,
              restrict_modal_access=True, single_use_containers=True)
def mesh_gate(name: str) -> dict:
    """The worker's copy of one mesh file, GATE_DIR/name, then compare_copy.mjs against three's own loading
    of the original (copy_core.gate_file). Returns the copy's counts and the comparison line, or this file's
    own failed line (a verdict, or a crash naming its error class only); no file content comes back."""
    copy_core = _core()
    data = (Path(GATE_DIR) / Path(name).name).read_bytes()
    with tempfile.TemporaryDirectory() as d:
        return copy_core.gate_file(name, data, Path(d))


def _fetch_errors():
    """What a dropped connection raises while FunctionCall.get waits for a result. Modal's gRPC layer retries
    briefly, then raises modal.exception.ConnectionError (not an OSError) or grpclib's StreamTerminatedError.
    get reads a stored result, so asking again is safe. A remote failure (Modal's timeout, a crash) is a
    modal Error, not one of these, so it is not retried."""
    import aiohttp
    import grpclib.exceptions
    import modal.exception
    return (OSError, aiohttp.ClientError, modal.exception.ConnectionError, grpclib.exceptions.StreamTerminatedError)


def _retrying(step, errors, attempts=4, sleep=time.sleep):
    """step(), and again after 30, 60 and 90 s while it raises one of `errors`. Only the gate uses it: its
    result fetches run over the caller's own connection."""
    for attempt in range(attempts):
        try:
            return step()
        except errors:
            if attempt == attempts - 1:
                raise
            sleep(30 * (attempt + 1))


@app.local_entrypoint()
def mesh_fidelity(samples: str, volume: str):
    """The mesh fidelity gate: every OBJ / FBX / 3MF / STL / PLY / DAE / 3DS / GLB / glTF file directly in `samples` is
    copied and compared on Modal (mesh_gate), which reads it from the Modal Volume `volume`, where
    `modal volume put` placed it first (README). A file missing from the Volume, or there at another size,
    stops the run before anything is sent. One line per file; it passes when every line's compare has
    "ok": true. A call that crashed (an out-of-memory kill, Modal's timeout) gets its own line,
    {'name', 'error': 'crashed', 'class'}, and the other files' lines still come. The last line is the
    verdict (copy_core.gate_verdict): {'gate': 'PASS' | 'FAIL', the counts, 'failing': [names]}. The exit
    stays 0 either way, so nothing above it is lost."""
    sys.path[:0] = [str(HERE), str(REPO / 'cad-worker')]
    import copy_core

    taken = copy_core.MESH_SUFFIXES | copy_core.GLTF_SUFFIXES
    files = sorted(p for p in Path(samples).iterdir() if p.is_file() and p.suffix.lower() in taken)
    vol = modal.Volume.from_name(volume)
    on_volume = {Path(entry.path).name: entry.size for entry in vol.listdir('/')}
    stale = [p.name for p in files if on_volume.get(p.name) != p.stat().st_size]
    if stale:
        raise SystemExit(f'not on the Volume {volume!r} at the size they have here: {stale}')
    gate = mesh_gate.with_options(volumes={GATE_DIR: vol.with_mount_options(read_only=True)})
    # Each call carries only its file's name, so it is sent at once. A call that could not be sent, or that
    # raised (an out-of-memory kill, Modal's timeout), becomes its exception, in the files' order, so it gets
    # its own crash line and the other files' lines still come.
    # Each "sent" line names the call, so a result the run could not fetch can be read afterwards with
    # modal.FunctionCall.from_id(id).get(); run with --detach so the app outlives a dropped connection.
    fetch_errors = _fetch_errors()
    calls = []
    for i, p in enumerate(files, 1):
        try:
            call = gate.spawn(p.name)
        except Exception as exc:
            calls.append(exc)
        else:
            calls.append(call)
            print(f'sent {p.name} ({i}/{len(files)}) as {call.object_id}', flush=True)
    results = []
    for call in calls:
        try:
            results.append(call if isinstance(call, BaseException) else _retrying(call.get, fetch_errors))
        except Exception as exc:
            results.append(exc)
    lines = []
    for line in copy_core.gate_lines([p.name for p in files], results):
        print(line)
        lines.append(line)
    print(copy_core.gate_verdict(lines))
