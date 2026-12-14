# Copy worker

Makes the viewing copy (a GLB) of every STEP, IGES and BREP file, on CPUs, so no browser has to
convert those files on every open. Spec: `docs/superpowers/specs/2026-12-13-step-server-copies-design.md`.

The NVIDIA CAD worker (`cad-worker/`, Modal app `stiko-cad-worker`) is a different app. Deploying this
one never touches it.

## How a copy is made

1. Stiko's start route (`app/api/files/[id]/server-copy/route.ts`) claims the file and calls `start` with
   presigned URLs and an HMAC token.
2. `copy_job` downloads the file (at most 520 MiB) and runs `build_glb.mjs browser`: the browser's own
   converter (`stepToGlb`, occt-import-js 0.0.23 in Node), with its curve-only fallback. So the copy of
   any file a browser can open is exactly what that browser would have made.
3. Only when that fails (too big for its 2 GiB WASM memory, over 3 minutes, or any error) does the job
   run `cad_read.py`, which reads the file with Python OCP the way occt-import-js does, using the
   browser's tessellation settings. `build_glb.mjs` then builds the GLB with the app's own
   `buildGlbDocument`; a STEP file with no surfaces gets the browser's curve-only fallback instead.
   OCP is a newer OpenCascade (8.0, the browser's is 7.6.1): on rare surfaces it meshes differently.
4. The GLB (at most 400 MiB) is PUT to storage, and the result is POSTed to
   `/api/conversions/copy-callback`. That route attaches the GLB as `converted_storage_key`.

How failures are handled:
- **Verdicts on the file** (too large, unreadable, no geometry, timeout, output too large) are reported
  and final.
- **Crashes and network errors** are not reported. The claim goes stale after 30 minutes, the next open
  or upload retries, and a file is marked failed after 3 attempts.

## Files

| File | What |
|---|---|
| `app.py` | Modal app: `start` (web), `copy_job` (2 CPU, 32 GiB, 25 min, no secrets), `copy_bytes` + `fidelity` (the gate) |
| `copy_core.py` | The job, free of Modal. Download, PUT and callback come from `cad-worker/worker_core.py` |
| `cad_read.py` | OCP reader mirroring occt-import-js 0.0.23 |
| `build_glb.mjs` | The browser's converter and the app's GLB builder as a command (Node type stripping imports the app's `.ts`) |
| `fidelity.mjs` | Compares copies with the browser's own conversion |

The image copies `lib/model/stepToGlb.ts`, `stepWireframe.ts` and `partTree.ts` when the worker is
deployed, and installs `occt-import-js@0.0.23`. **After changing any of them, or upgrading
occt-import-js in package.json (change the pin in `app.py` to match), redeploy the worker**, or the
copies will drift from what browsers make.

## Tests (no Modal)

```bash
python3 -m venv /tmp/copyw-venv && /tmp/copyw-venv/bin/pip install -r copy-worker/requirements-dev.txt
/tmp/copyw-venv/bin/python -m pytest -q cad-worker/tests/test_worker_core.py copy-worker/tests
node --test scripts/tests/copyWorker.test.mjs
```

## Fidelity gate

Run it before the first release, and again after changing the occt-import-js or OCP pin, `cad_read.py`
or the app's builder.

1. Put sample STEP, IGES and BREP files flat in one folder. The occt-import-js test files plus the NIST
   reference STEPs were used on 2026-12-13.
2. From the repo root, run the normal route, then the OCP route on its own:

   ```bash
   modal run copy-worker/app.py::fidelity --samples DIR --out OUT
   node copy-worker/fidelity.mjs DIR OUT
   modal run copy-worker/app.py::fidelity --samples DIR --out OUT-OCP --ocp-only
   node copy-worker/fidelity.mjs DIR OUT-OCP
   ```

The normal route must print `"ok":true` for every file, each made by `path: browser`. On the OCP route
a different part tree blocks release. Bounding-box and triangle differences there are OpenCascade
8.0 meshing some surfaces differently from the browser's 7.6.1: on 2026-12-13 only
`conical-surface.step` differed (208 triangles against 286, one face unmeshed).

## Secret and deploy

- **Modal secret `stiko-copy-worker`.**
  - `COPY_WORKER_SECRET`: the shared secret.
  - `WORKER_STORAGE_HOSTS=.r2.cloudflarestorage.com`
  - `WORKER_CALLBACK_HOSTS=app.stiko.design`
- **Deploy** from the repo root: `modal deploy copy-worker/app.py`. The `start` URL is printed.
- **Vercel** (Production, server-only, redeploy after changing):
  - `COPY_WORKER_URL`: the `start` URL.
  - `COPY_WORKER_SECRET`: the same value as in the Modal secret.
  - `SERVER_COPY_FORMATS=step,iges,brep`
  - optional `COPY_MONTHLY_CAP` (default 1000).
- Set a spending limit on the Modal workspace.

## Rollback

Remove formats from `SERVER_COPY_FORMATS` (or unset it) and redeploy on Vercel. Copies stop being
started, and the browser goes back to keeping its own. Copies already attached keep opening: they are
ordinary GLBs at `converted_storage_key`.

## Cost

Measured on Modal on 2026-12-13 (2 cores / 16 GiB): about $0.018 for the 600 MB synthetic STEP. At
32 GiB a container costs about $0.35 an hour:
- a typical STEP of a few MB is about $0.003;
- a 100 MB STEP is about $0.01;
- 1,000 copies a month is $5–10 at most.
