# Server copies of STEP, IGES and BREP files — design

Date: 2026-12-13 · Branch: `feature/step-server-copies` · Piece 2a of the large-3D-files work
(report: Claude Doc "Large 3D files", GvpairG7AcshgYxMrHiPNZ). Piece 1 (click index) is live as 2fa0b58.
Piece 2b adds the other 3D formats over 100 MB, the admins' 520 MB uploads, big GLBs without a Parts panel
and the click-index memory fix; it reuses everything built here.

## In one paragraph

Every STEP, IGES and BREP file gets a viewing copy (a GLB) made once, on a server, right after it is
uploaded, or the first time an older file is opened. Once the copy exists the file opens fast for everyone,
because the browser no longer has to convert it on every open. The copy is made by a new CPU worker on
Modal that reads the file the same way the browser's converter does and builds the GLB with Stiko's own
code, so parts, part names, colours, position and scale stay as they are today. Pins, measurements and part
colours do not move. Until a copy exists, files open the way they do today. If the browser fails while a
copy is on its way, the viewer waits for the copy instead of showing an error.

## Why

- Since the 2026-09-03 kill switch every STEP / IGES / BREP open is tessellated in the viewer's browser
  against a 120 s budget. The same file passes on one open and fails on the next, depending on the machine
  and its load (memory `stiko-step-keep-conversion`). The stopgap that keeps the browser's first result
  only works when the uploader opens the file.
- Heavy files never convert in a browser. occt-import-js runs in WASM with a 2 GiB heap; the 505 MB customer
  STEP fails even with no timeout. Server OCCT (Python OCP) converted it in 2.5 min, and the 1.4 GB one in
  10 min (spike, 2026-12-13).
- Piece 2b and the three tiers need the same pipeline for every format, so building it on the formats that
  already hurt pays off twice.

## Decisions (user, 2026-12-13)

- Approach: a CPU worker that mirrors occt-import-js's reading in Python OCP, then Stiko's own GLB builder.
  Rejected: the NVIDIA worker (HOOPS splits parts differently, so saved part colours would land on the
  wrong parts; GPU cost; open licence questions). Running occt-import-js on the server was rejected on
  2026-12-13 (same 2–4 GiB WASM ceiling, so big files still fail); (amended 2026-12-14, user decision) it
  is now the FIRST route, with the OCP reader taking over only when it fails. See the amendment at the end.
- The worker has 32 GB of memory.
- At most 1,000 copies a month. Over the cap, files open the way they do today.
- Older files get their copy the first time anyone opens them. Nothing is backfilled in bulk.
- The browser stops keeping its own copies (the 2026-12-08 stopgap). Copies it already kept stay.
- While a copy is not ready, files open the way they do today. If that fails and a copy is coming, the
  viewer waits for the copy.

## What people see

| Situation | Today | After 2a |
|---|---|---|
| File has a copy | Opens fast (only if the uploader's browser kept one) | Opens fast, for every file |
| Copy still being made, browser succeeds | Converts in the browser (up to 120 s) | Same; if the copy finishes first, the copy opens instead |
| Copy still being made, browser fails | "This 3D file could not be displayed." | "Preparing model…", then the model when the copy lands |
| Copy failed, capped, or switched off | — | Exactly today's behaviour |

A model already on screen is never swapped mid-session, even if its copy lands while someone is looking at
it. The next open uses the copy.

There is no new upload step and no new wait: the upload finishes as before, and the copy is made in the
background.

## Fidelity rules (hard requirements)

Comment pins, measurements and calibrations are stored in model coordinates; part colours and hidden parts
are stored by part key (an index path in the part tree). A copy that moved, rescaled or re-parented
anything would break them. So the copy must have:

1. **The same part tree as the browser's conversion:** same node names, same nesting, same order, same
   meshes per node, same colours. Then every part key is the same.
2. **The same coordinates:** millimetres, the file's own axes, no rotation baked in. (The viewer stands
   Z-up formats upright at load time, by the original filename; the copy must not do it again.)
3. **The same tessellation settings:** `STEP_TESSELLATION` from `lib/model/stepToGlb.ts` (3% of the average
   bounding-box side of each top-level shape, angular deflection 0.5). Triangles may still differ slightly
   because the OCCT build differs (version, platform); the surface must stay within that deflection.
4. **The same GLB builder:** `buildGlbDocument` and, for curve-only STEP files, `extractWireframe` +
   `buildWireframeDocument`, taken from the app's own `lib/model/` at deploy time, never re-implemented.

Because of rules 1–3, attaching a copy does **not** clear the file's calibrations or part colours. This is
the exception `copyKeepsPartKeys` in `lib/model/viewerCopy.ts` already makes for the browser-kept copies.
The schema notes (`lib/schema.sql`, part colours and calibrations) name it as the one other exception.

Known, accepted difference: automatic accent colours rank the top-level parts by triangle count. If two of
them are within a few triangles of each other, the copy may swap their accents once. Explicit part colours
are unaffected.

## Scope

In: `.step`, `.stp`, `.iges`, `.igs`, `.brep`, at any size the upload accepts (100 MB for everyone in 2a).

Out (2b or later): every other 3D format; uploads over 100 MB (including the admins' 520 MB); the Parts
panel for many-part GLBs; the click-index memory fix; finer per-part meshing for big IGES/BREP files; bulk
backfill of old files.

## Architecture

```
upload registered ─┐
                   ├─► POST /api/files/[id]/server-copy ─► claim row ─► worker start (Modal) ─► 200 {callId}
first open, no copy┘                                                     │
                                                                         ▼
         copy_job: download → browser's converter (stepToGlb) → check → PUT
                                │ only if it fails                ▲
                                ▼ (amended 2026-12-14)            │
                          read (OCP) → build GLB (Stiko's code) ──┘
                                                                         │
                                                                         ▼
                                      POST /api/conversions/copy-callback ─► converted_storage_key = copy
```

### 1. Rules module: `lib/serverCopy.ts` (pure, `node --test`)

- `SERVER_COPY_FORMATS`: a comma list (`step,iges,brep`), the same style as `NEXT_PUBLIC_CAD_CONVERSION_FORMATS`.
  `step` covers `.step`/`.stp`, `iges` covers `.iges`/`.igs`. Read on the server only (no `NEXT_PUBLIC_`):
  the browser learns everything it needs from the routes. Unset or empty means off. 2b adds formats to the
  same list.
- `serverCopyFormatOf(filename)`, `serverCopyEnabled(filename, env)`.
- Claims in `files.conversion_job_id`: `copy:<attempt>:<ISO time>`. A claim is stale after 30 minutes (the
  worker gives up at 25; both raised from 20 and 15 by the 2026-12-14 amendment); a file whose claim goes stale 3 times is marked failed. Same shape as the CAD
  claims (`cad:`); `parseCadClaim` / `claimDecision` are generalised by prefix rather than copied.
- Old rows: a STEP file may still carry a CloudConvert-era `conversion_status` / `conversion_job_id` from
  before 2026-09-03. Anything that is not a `copy:` claim counts as "no copy attempted yet", whatever its
  status, as long as `converted_storage_key` is empty.
- Monthly cap: `COPY_MONTHLY_CAP`, default 1000, counted as this UTC month's `copy:` claims (the same
  LIKE-pattern count the CAD cap uses).
- Copy key: `<storage_key>.glb`.

### 2. Start route: `POST /api/files/[id]/server-copy`

Session + `getFileAccess`, like `convert-cad`: anyone who can see the file may start its copy (old files are
copied on first open by whoever opens them). Then:

1. Not a server-copy format → 400. Has a copy → answer it. Format switched off → 503 `disabled`.
   `COPY_WORKER_URL` / `COPY_WORKER_SECRET` / app URL missing → 503 `not-configured`, logged.
2. Claim decision: final (failed with a `copy:` claim) / wait (a live claim) / give up (3 stale claims →
   failed) / claim.
3. Over the monthly cap → 200 with `reason: 'capped'`, no claim, logged once per request.
4. Compare-and-set claim, then call the worker's start endpoint with presigned GET and PUT URLs (1 h), the
   callback URL and an HMAC token bound to the file and the claim. `redirect: 'manual'`, 15 s timeout.
5. Only a 200 with a call id counts as started. Anything else releases the claim (only if it is still this
   claim, still processing and still has no copy) and answers 503 `retry`.

Every 200 and 503 reply carries `{ conversionStatus, convertedStorageKey, reason? }`, so the viewer and the
uploader need no other call. 401, 404 and 400 answer `{ error }` (amended 2026-12-14).

### 3. Callback route: `POST /api/conversions/copy-callback`

Public in `lib/routeAccess.ts`, matched exactly. The HMAC token (secret `COPY_WORKER_SECRET`, separate from
the CAD worker's) is the only authentication, and the claim id must start with `copy:`.

- Not the current claim → 200 `ignored` (so the worker does not retry).
- Failure → `conversion_status = 'failed'`, logged with the worker's reason, analytics `file_upload_failed`
  `{ reason_code: 'conversion_failed', converter: 'copy' }`.
- Success → check that the object exists (`headObjectSize`), then in one statement set
  `conversion_status = 'completed'` and `converted_storage_key = COALESCE(converted_storage_key, <copy key>)`
  for this claim. If a copy was already there (an old tab kept one in the meantime), keep it and delete the
  new object. Analytics `file_processed` `{ conversion: 'server-copy' }`. Calibrations and part colours are
  left alone (fidelity rules).

### 4. The worker: `copy-worker/`, Modal app `stiko-copy-worker`

The live NVIDIA app `stiko-cad-worker` is not touched or redeployed.

- **`start`** (web endpoint, small image, holds the secret): checks `X-Worker-Secret`, validates the job
  (fields, https only, storage and callback host allow-lists, a server-copy file extension), spawns
  `copy_job` and returns `{ callId }`. Same contract as the CAD worker.
- **`copy_job`**: CPU only, 2 cores, 32 GiB, `timeout=1500` (900 before the 2026-12-14 amendment), `retries=0`, `max_containers=4`, **no secrets**
  (it parses untrusted files). Steps:
  1. Download with the presigned URL. More than 520 MiB (545,259,520 bytes, the largest tier accepted) is a
     verdict, so 2b needs no worker change for size.
  2. `cad_read.py`: the spike's `cad_dump.py`, productionised, in browser mode only. It reads STEP, IGES
     or BREP with Python OCP, walks the XCAF document exactly as occt-import-js 0.0.23 does
     (`importer-xcaf.cpp`, `importer-utils.cpp`), meshes with the browser's settings, and writes the
     tree + mesh table + one binary buffer. It runs as a subprocess with a 12-minute limit.
  3. `build_glb.mjs`: a bundle of the app's own `buildGlbDocument`, `extractWireframe` and
     `buildWireframeDocument`, built from `lib/model/` when the worker is deployed. For a STEP file with no
     surfaces, or one OCP cannot read, it tries the curve-only wireframe path, as the browser does.
  4. Check the result: a GLB, at most 400 MiB (the 1.4 GB customer STEP gave 381 MB). Then PUT it and call
     back.
- **Transfer and callback code** come from `cad-worker/worker_core.py` (download, PUT, callback, URL
  checks), generalised with parameters that default to today's CAD values, so the CAD worker behaves
  exactly as before. Its pytest suite keeps passing.
- **The OCP build** is pinned. The plan picks the `cadquery-ocp` release closest to the OCCT inside
  occt-import-js 0.0.23, and the fidelity gate below decides whether it is good enough.
- **Two kinds of failure**, kept apart as in the CAD worker:
  - **Verdicts on the file**, reported with `ok: false` and final: too large, unreadable, no geometry,
    timeout, output too large, output not a GLB (`bad_glb`, amended 2026-12-14).
  - **Transient failures**, never reported: crash, out-of-memory kill, network. The claim goes stale and
    the next open retries, at most 3 attempts. (A re-upload is a new file.)

### 5. Uploader

`afterRegistered` in `lib/useUpload.ts` fires `POST /api/files/[id]/server-copy` (keepalive, fire-and-forget)
for every STEP / IGES / BREP file. It is cheap when the switch is off (a 503). The upload itself does not
change.

### 6. Viewer

In `ViewerContainer`, for a STEP / IGES / BREP file with no copy:

- On open, call the start route once per file per tab (this is how old files get their copy).
- While the browser is still converting and the route said a copy is processing: poll
  `/api/files/[id]/conversion-status` every 3 s. If the copy lands first, switch to it (the parent records
  the key as it does for CAD and drawings).
- Once a model is on screen: stop polling and never swap.
- If the browser fails and a copy is processing: show a preparer ("Preparing model…") instead of the
  error, keep polling for up to 5 minutes, then show the copy. (Amended 2026-12-14, user decision; the
  strings are in `components/viewers/ServerCopyWaiter.tsx`.)
  - The wait timed out: NOT today's error, because the copy can still land (up to 25 minutes). Show
    "Still preparing this model." with "Check back in a few minutes."
  - The copy failed: the "could not be displayed" title, "This 3D file could not be displayed.", with the
    detail "It may be too complex to prepare, or the file may not have uploaded correctly."
  - No copy is coming (capped, off, not configured): today's error message.

The browser-kept copy stops while server copies are on for the format:
- `canSaveViewerCopy` is false for those files in `app/api/files/route.ts`.
- The variant route refuses OCCT copies for them (403), so a tab opened before the deploy cannot attach one.
- GLB copies made by the uploader are unchanged.

### 7. What does not change

- Downloads are always the original file.
- Storage meters do not count copies (as today for every GLB copy).
- Deleting a file or emptying the trash already removes `converted_storage_key` objects. The plan checks
  both paths.
- No database migration: the existing `conversion_status`, `conversion_job_id` and
  `converted_storage_key` columns are reused.

## Failure table

| What happens | Kind | Result |
|---|---|---|
| Unreadable file, no geometry, too large, output too large, output not a GLB (`bad_glb`), 12-min read limit | Verdict | Row `failed`; viewer behaves as today |
| Worker crash, OOM kill, network or storage error | Transient | No callback; claim stale after 30 min (amended 2026-12-14); next open retries; 3rd stale claim → `failed` |
| Worker start endpoint down or slow | Transient | Claim released; next open retries |
| Monthly cap reached | — | No claim; today's behaviour |
| Format switched off, or worker not configured | — | 503; today's behaviour |
| Callback for an old claim, or a copy already attached | — | Ignored; any extra object deleted |

## Switch, rollout and rollback

- **Environment.** Vercel (server only): `SERVER_COPY_FORMATS`, `COPY_WORKER_URL`, `COPY_WORKER_SECRET`,
  optional `COPY_MONTHLY_CAP`. Modal secret `stiko-copy-worker`: `COPY_WORKER_SECRET`,
  `WORKER_STORAGE_HOSTS`, `WORKER_CALLBACK_HOSTS=app.stiko.design`.
- **Rollout.**
  1. Merge and push with `SERVER_COPY_FORMATS` unset (nothing changes).
  2. Deploy the worker and create its secret.
  3. Set the Vercel variables and redeploy.
  4. Upload a small STEP on production, watch its copy attach, and open it from a second account.
  5. Set a Modal workspace spending limit.
- **Rollback.** Remove formats from `SERVER_COPY_FORMATS` (or unset it) and redeploy. Starting stops, the
  browser-kept copies come back, and copies already attached keep opening: they are ordinary GLBs at
  `converted_storage_key`, which the viewer already opens. `git revert` of the merge is also safe for the
  same reason.

## Cost

Measured on Modal (2026-12-13, 2 cores / 16 GiB, billed ≈ 1.15× list): the 600 MB synthetic STEP cost about
$0.018. At 32 GiB the per-second price is about 1.6× that, ≈ $0.35 an hour. A typical STEP (a few MB, about
30 s including container start) is ≈ $0.003; a 100 MB one ≈ $0.01. 1,000 copies a month typically cost
≈ $5–10: the typical cost, not a ceiling (amended 2026-12-14).
`max_containers=4` bounds a burst. Cold start time is unknown and is measured in the plan's worker task.

The ceiling (amended 2026-12-14) is `COPY_MONTHLY_CAP` × 3 attempts × 25 min × ≈ $0.35 an hour: ≈ $440 a
month at the default cap of 1000. The Modal workspace (`hello-63953`) is SHARED with the live CAD worker
(`stiko-cad-worker`), whose runbook (`cad-worker/README.md`) sets a workspace spending limit of about $30. A
runaway copy worker would hit that limit and stop production CAD conversions. So the workspace spending
limit is chosen with both apps in mind, and `COPY_MONTHLY_CAP` starts low (for example 150) for the first
days.

## Security and privacy

- The container that parses the file holds no secrets. It gets presigned URLs only, valid for 1 hour.
- Host allow-lists cover the storage and callback URLs. Redirects are refused both ways.
- The HMAC token is bound to the file and the claim, so a late callback, or one for another file, never
  verifies.
- Customer files are processed only in Stiko's own Modal workspace and deleted with the job's temporary
  folder. No third party sees them.
- Input and output size caps, plus subprocess time limits.

## Testing

- **Rules:** `node --test` for `lib/serverCopy.ts`: formats, the switch, claims, stale and give-up, old
  CloudConvert rows, the cap pattern, the key.
- **Routes:** the PGlite harness (memory `stiko-pglite-sql-harness`) runs the real SQL of both routes:
  claim races, cap, release, give-up, callback guards (wrong prefix, old claim, bad token, a copy already
  there → orphan deleted), and that calibrations and part colours survive the attach.
- **Worker:** pytest for validation, the verdict/transient split and the generalised CAD helpers (the
  existing CAD tests unchanged); `node --test` for `build_glb.mjs` on small fixtures.
- **Fidelity gate** (run on the real deployed worker, before release). For the NIST STEP reference files
  plus IGES and BREP samples, the server copy and the browser converter (`stepToGlb` under node) must give:
  - identical part trees (names, nesting, order, meshes per node, colours);
  - bounding boxes equal within the deflection;
  - triangle counts within a few per cent;
  - no rotation or scale change.

  Any difference in the tree blocks release.
- **Browser check:** production build with stubbed API data. Cover a file that has a copy; one without
  (the old way, then the copy landing while the browser is still converting); and a file that fails in the
  browser (preparer, then the copy). Check that pins and part colours sit in the same place on the copy.
- **After deploy:** one real STEP upload on production, opened by a second account.

## Amendment, 2026-12-14: the browser's own converter first (user decision)

The plan's local fidelity check (26 sample files) found every tree identical, but one file differed in its
triangles: `conical-surface.step` from occt-import-js's own tests, a cone that ends at its apex. The browser
gives 286 triangles; the server gave 208, because one face was left unmeshed. OpenCascade 7.8, 7.9 and 8.0
all fail to mesh that face; the browser's occt-import-js 0.0.23 is built on OpenCascade 7.6.1 (submodule
d2abb6d, 2022-02-01), which meshes it. No cadquery-ocp build of 7.6 exists for Python 3.12, so no version
pin fixes it.

The user chose to have the worker run **the browser's own converter first**. It is `stepToGlb` from
`lib/model/stepToGlb.ts`: the same occt-import-js 0.0.23 in WASM, with its 2 GiB memory. The OCP reader is
used only when that fails: too big for its memory, over its time limit, or any other error. So:

- A copy of any file the browser can open is the browser's own result, by construction.
- A rare missing face (the OpenCascade 8.0 difference above) can only appear in a copy of a file the browser
  could not open at all.
- Verdicts come from the OCP route and from the check of the result (`check_glb`), which also runs on a
  copy the browser's converter made: such a copy over 400 MiB, or not a GLB, gives `too_large_output` or
  `bad_glb`. A failure of the browser's converter itself is never a verdict on the file. (Reworded
  2026-12-14.)

New limits:
- The browser's converter gets 180 s. The viewer gives up on its own conversion after 120 s.
- The OCP read keeps its 12 minutes and the GLB build its 4 minutes.
- So the Modal job limit rises from 900 s to **1500 s**, and a claim goes stale after **30 minutes** instead
  of 20.
- The worker image installs `occt-import-js@0.0.23`, the app's exact version. Redeploy the worker after
  upgrading it.

The fidelity gate now runs twice:
1. Normal route: every sample must match the browser exactly.
2. OCP route forced: every tree must be identical; triangle differences are recorded, and the known
   `conical-surface.step` difference is accepted.
