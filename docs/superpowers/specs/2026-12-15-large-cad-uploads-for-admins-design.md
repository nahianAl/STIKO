# Large STEP, IGES and BREP uploads for the admins: design

Date: 2026-12-15 · Branch: `feature/large-cad-admins` · Piece 2b-A of the large-3D-files work
(report: Claude Doc "Large 3D files", GvpairG7AcshgYxMrHiPNZ). Builds on 2a, server copies of STEP / IGES /
BREP files (spec `2026-12-13-step-server-copies-design.md`, live as de756d4 and 5309668). 2b-B (copies of
every other 3D format over 100 MB) and 2b-C (big GLBs without a Parts panel, the click-index memory fix)
come after this, each with its own spec.

## In one paragraph

The four admins can upload STEP, IGES and BREP files up to 520 MB (copy says 500 MB). Everyone else, and
every other 3D format, stays at 100 MB. A STEP / IGES / BREP file over 100 MB is never opened in the
browser: the viewer waits for its server copy, which the copy worker makes with the server's own reader,
skipping the browser's converter. Nothing else changes, and with the new setting unset nobody's limit
changes at all.

## Decisions (user, 2026-12-15)

1. 2b is split: A (this) first, then B and C. The "same limit for every format" rule is set aside for the
   admins until B and C ship.
2. The admins are listed by email in a server-only Vercel setting, not a database flag. It is temporary:
   the Premium plan replaces it when the three tiers ship (memory `stiko-three-tier-pricing`).
3. Accept 520 MiB, say 500 MB: the tiers' hidden buffer (decided 2026-12-13). Counted the way Stiko counts
   MAX_MODEL_BYTES, 1024-based: 520 × 1024 × 1024 = 545,259,520 bytes.

## What people see

- **An admin uploading** a STEP, IGES or BREP file up to 520 MB: it uploads like any file. Over 520 MB, or
  another 3D format over 100 MB, the upload box refuses it with: "STEP, IGES and BREP files can be up to
  500 MB. Other 3D files can be up to 100 MB."
- **Everyone else**: no change, including the message ("3D files can be up to 100 MB. Export a lighter
  file, then upload.").
- **Anyone opening** a STEP / IGES / BREP file over 100 MB that has no copy yet: "Preparing model… Large
  files take a few minutes." The model opens by itself the moment the copy exists. After 15 minutes:
  "Still preparing this model. Check back in a few minutes."
- **If no copy can be made** (the file is unreadable or over 520 MB, three attempts failed, the monthly
  cap is reached, copies are switched off, or the worker could not be started): "This model is too large
  to open in the browser, and Stiko couldn't prepare a viewing copy." with "Try opening it again later, or
  download it." The download control (version detail drawer) is unchanged.
- Files of 100 MB or less, and files that already have a copy, open exactly as today.

## Scope

In: the admins' limit (rule, setting, the three checks, the upload box's message), the viewer's large-file
path, the worker skipping the browser's converter over 100 MiB.

Out, and why:
- Copies of other formats over 100 MB, the Parts panel for big GLBs, the click-index memory fix: 2b-B and
  2b-C. Copies of big CAD files are at most about 50 MB and 1.5M triangles in the 2026-12-15 test, which the
  live click index handles; testing confirms it on a real 300 MB upload.
- Eight upload parts at once: piece 3. Until then a 500 MB upload takes 10–17 minutes on the user's
  connection.
- **A whole-job time limit in the worker, proposed in the design and dropped after checking the code.**
  The conversion steps already end in a final `timeout` verdict (cad_read.py at 720 s and the build at
  240 s, through `JobFailed('timeout')`; the browser's converter at 180 s hands over to them), so a file
  that cannot be read is reported once and never retried. The only way past Modal's 1500 s is a save
  (PUT) still running near the end; copies were about 50 MB in the 2026-12-15 tests (the cap is
  400 MiB), so that is a network fault, which is correctly transient.
- Cleaning up copy objects left behind by a failed callback, the demo walkthrough's pre-made GLBs, the
  `copyPollStep` key-over-status change, the protocol helper refactor: unchanged backlog.

## Architecture

### 1. Rules: `lib/modelLimits.ts` (new, pure, `node --test`)

- `LARGE_MODEL_BYTES = 520 * 1024 * 1024` and `LARGE_MODEL_LABEL = '500 MB'` (the advertised number, not
  derived from the bytes).
- `parseLargeModelEmails(value: string | undefined): Set<string>`: comma-separated, trimmed, lower-cased,
  empty entries dropped. Unset or empty means nobody.
- `UploadLimits`: `{ maxModelBytes: number; largeModelBytes: number | null; largeModelFormats:
  ServerCopyFormat[] }`. `largeModelBytes` is null for everyone not on the list.
- `uploadLimitsFor(email, emailsSetting, copyFormatsSetting): UploadLimits`: on the list (case-insensitive)
  → `largeModelBytes = LARGE_MODEL_BYTES` and `largeModelFormats` = the server-copy formats switched on
  (`parseServerCopyFormats`, lib/serverCopy.ts), as format names (`step`, `iges`, `brep`, always in that
  order). If no format is switched on, `largeModelBytes` is null: a 500 MB file nothing could open is not
  accepted. Off the list → `{ maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: null, largeModelFormats: [] }`.
- `modelLimitFor(filename, limits): number | null`: null for a non-3D file (no limit, as today);
  `largeModelBytes` when the file's format (`serverCopyFormatOf`, so `.stp` and `.igs` count) is in
  `largeModelFormats`; otherwise `maxModelBytes`.
- `isModelTooLargeFor(filename, bytes, limits): boolean` and `tooLargeMessage(limits): string`. Off the
  list the message is the 413's sentence today, "3D files can be up to 100 MB."; the upload box adds
  "Export a lighter file, then upload." as it does today. On the list it is the admin message above,
  naming only the formats switched on ("STEP files can be up to 500 MB. …" with only `step`).
- `isModelTooLarge` and `MAX_MODEL_BYTES` in lib/fileFormats.ts stay: `uploadLimitsFor` for someone off the
  list gives exactly today's rule.

### 2. Server: the setting and the two upload routes

- New server-only setting `LARGE_MODEL_EMAILS`. A server helper reads it and `SERVER_COPY_FORMATS` at
  request time: `uploadLimitsFor(session.user.email, process.env.LARGE_MODEL_EMAILS,
  process.env.SERVER_COPY_FORMATS)`.
- `POST /api/files/upload` (presign) and `POST /api/files/complete` (the re-check that deletes the object)
  use `isModelTooLargeFor` with the uploader's limits in place of `isModelTooLarge`. The limit is the
  uploader's (the signed-in person), not the project owner's.
- `modelTooLargeResponse(filename, limits)` keeps status 413 and code `file_too_large`; its message is
  `tooLargeMessage(limits)` (unchanged for everyone off the list), and `maxBytes` is the limit that
  applied to this file.
- New `GET /api/me/upload-limits` → `UploadLimits` for the signed-in person (401 otherwise). The list
  itself never leaves the server.

### 3. Upload box: `components/ui/FileDropzone.tsx`

- Asks `/api/me/upload-limits` once per tab (a module-level promise, shared by the /new page and the New
  version drawer). When judging dropped files it awaits that promise, so a file dropped before the answer
  arrives is still judged by the right limit. If the request fails it uses today's 100 MB rule; the server
  still enforces the real one.
- The refusal message is `tooLargeMessage(limits)`. The refusal analytics (`/api/uploads/rejected`) are
  unchanged: extension and size band, never the name.

### 4. Viewer: files over 100 MB

- New rule in lib/serverCopy.ts: `skipsBrowser(filename, fileSize, convertedStorageKey)` = a server-copy
  format (by extension, whether or not the switch is on), no copy yet, and `fileSize > MAX_MODEL_BYTES`.
- ViewerContainer: when it holds, the 3D viewer is not rendered with the original's URL (no download, no
  tessellation), and no browser-kept copy is registered. `useServerCopy` gets a new `skipBrowser` option
  that counts as "the browser failed" from the moment the viewer opens: so a copy that is coming is
  waited for, a copy that lands is opened, and no copy coming shows the failure view.
- When the start route says no copy is coming (`disabled`, `not-configured`, `capped`, `retry`, or a
  network failure), a skipped-browser file shows the failure view at once. Today that case leaves the
  browser to try; here there is nothing else to try.
- `COPY_WAIT_LIMIT_MS` stays 5 minutes for files whose browser conversion failed; a new
  `LARGE_COPY_WAIT_LIMIT_MS = 15 * 60_000` applies to skipped-browser files. `copyPollStep` takes the
  limit as a parameter.
- ServerCopyWaiter gets the large-file lines for `waiting` and `failed` (above); `slow` is shared.
- The answer of the start route is cached per tab only when definite (unchanged), so a later open asks
  again after `retry` or a network failure.

### 5. Worker: `copy-worker/copy_core.py`

- `convert` uses the browser's converter only when the input is at most `BROWSER_MAX_BYTES = 100 * 1024 *
  1024`, the same number as MAX_MODEL_BYTES. Larger files go straight to cad_read.py and the build. Files a
  browser can open are unchanged, so the fidelity gate (26 small files) must stay byte-identical.
- A file over 100 MiB was never opened in a browser since the 100 MB limit (2026-12-01); older ones that
  were (uploaded before it) get the OCP route's copy, which differs from the browser's only on rare
  surfaces (OpenCascade 8.0 against 7.6.1; one face of `conical-surface.step` in the 2a gate).
- README: the route rule, and the 2026-12-15 timings (465 MB STEP: read in 170 s; 478 MB IGES: about
  2 minutes once the browser's converter is skipped; the OCP route was not timed on the 485 MB BREP,
  whose browser attempt left every part empty).
- Redeploy the worker after the merge (`modal deploy copy-worker/app.py` from main).

### 6. What does not change

The start and callback routes, the claim, attempts and cap, the copy key, the switch
(`SERVER_COPY_FORMATS`), storage and plan limits, download permissions, the 100 MB rule for everyone off
the list, and every file of 100 MB or less.

## Switch, rollout and rollback

- Merging with `LARGE_MODEL_EMAILS` unset changes nobody's limit. Two things change at once for everyone:
  STEP / IGES / BREP files over 100 MB (only ones uploaded before 2026-12-01) wait for their copy instead of
  being tried in the browser, which failed for them anyway; and the worker skips the browser's converter
  for them.
- Release: merge and push (main auto-deploys), redeploy the worker, then set `LARGE_MODEL_EMAILS` on
  Vercel (Production) to the four admins' emails and redeploy. No migration.
- Rollback of the limit: unset `LARGE_MODEL_EMAILS` and redeploy. Files already uploaded stay and keep
  their copies. Full rollback: `git revert -m 1 <merge>`, push, and redeploy the worker from main.

## Cost

Unchanged per copy. A 500 MB STEP copy takes about 3 minutes once the browser's converter is skipped
(about $0.02 at 2 cores / 32 GiB). The monthly cap (`COPY_MONTHLY_CAP`, 150 now) and the Modal spending
limit still bound it.

## Security and privacy

- The email list is server-only; the limits route returns only the person's own numbers.
- The check runs on the server twice (presign, complete); the upload box's check is a convenience.
- The 520 MiB worker cap (`MAX_INPUT_BYTES`) and every 2a protection are unchanged.

## Testing

- `lib/modelLimits.ts`: the list parser (case, spaces, empties, unset); the limits on and off the list,
  with copies switched on, partly on and off; `modelLimitFor` per format, including `stp` / `igs` and a
  non-3D file; 520 MiB exactly (accepted) and one byte over; the 545,259,520-byte number; both messages.
- Routes (stubbed `sql`, as in 2a): presign and complete accept an admin's 300 MB STEP, refuse their 600 MB
  STEP and their 150 MB GLB, refuse a non-admin's 150 MB STEP, and send the right message and `maxBytes`;
  the limits route for an admin, a non-admin and no session.
- `lib/serverCopy.ts`: `skipsBrowser` (size, format, existing copy, switch off); `copyPollStep` with both
  limits.
- Worker (pytest): `convert` skips the browser's converter over 100 MiB and uses it at 100 MiB exactly.
  The fidelity gate on Modal stays byte-identical (26 files).
- Browser, on a production build with stubbed APIs: the upload box for an admin (300 MB STEP accepted,
  600 MB STEP and 150 MB GLB refused with the admin message) and a non-admin (unchanged); the viewer's
  large-file waiting, copy-lands, slow and failure views, with no request for the original's bytes.
- Production, after release: an admin uploads `cad_300.step` (281 MB); it opens from its copy within a few
  minutes, and clicks and orbit stay smooth. `cad_600.step` (609 MB) is refused in the upload box.
