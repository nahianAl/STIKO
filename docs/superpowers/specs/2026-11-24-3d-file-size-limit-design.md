# 100 MB limit for 3D files: design

Date: 2026-11-24. Status: approved; built on feature/3d-size-limit.
Branch: `feature/3d-size-limit`, worktree `~/Desktop/STIKO-3d-size-limit`, cut from origin/main at ff1980f.

## Why

Stiko has no per-file size limit for 3D files. Only two things stop an upload: the owner's plan storage (Free 2 GiB, Standard 100 GiB) and R2's 5 GiB ceiling on a single PUT. Real capacity differs a lot by format. The 2026-11-13 audit and browser benchmark (`.superpowers/audit-200mb/`, gitignored) found:

- **GLB, STL and OBJ** work well up to 100 MB. Above that they slow down:
  - GLB optimisation stops at 100 MiB, and a fragmented 200 MiB GLB runs at 13 fps.
  - A 200 MiB STL freezes for 0.5 s on every click.
  - A 200 MiB OBJ freezes the tab for 3 s while it loads.
- **STEP, IGES and BREP** are tessellated in each reviewer's browser within 60 s. A real 13 MB file used 21 s of that, and nothing larger has been tested.
- **Server-converted CAD** (SolidWorks, Inventor, Parasolid, JT, ACIS) is refused above 200 MiB, but only by the worker after the upload has finished (`cad-worker/worker_core.py:25`). The person sits through the upload, uses up storage, and then sees the conversion fail.

The user chose **100 MB for every 3D format**, the same on every plan, enforced at upload. The limit is not to be mentioned on the FAQ, the pricing page or the Webflow site for now.

## Scope

**This release:** refuse 3D files over 100 MB in the browser before upload, refuse them again on the server, and count the refusals.

**Not in this release:**

- **Server-side conversion for STEP, IGES and BREP.** This is the follow-up that lets those formats actually work up to 100 MB. Until it ships, a STEP file between roughly 30 and 100 MB is accepted and can still time out in the viewer, as it does today. Nothing gets worse.
- **Testing the formats never measured at 100 MB:** PLY, FBX, DAE, 3DS, 3MF, 3DM and glTF. This belongs with the follow-up.
- **The CAD viewer giving up at 300 s while the worker can run for 600 s** (`lib/cadConversion.ts:150` against `cad-worker/app.py:46`). Also the follow-up.
- **DWG and DXF.** Their converter refuses sources over 50 MiB (`converter/api/convert_drawing.py:54`), and only after upload: the same trap, but for drawings, not 3D. Left as it is.
- **Any mention of the limit before someone hits it:** the dropzone hint, the FAQ (`app/pricing/content.ts:176`), the pricing page and Webflow.
- **Different limits per plan.**

## Rules

1. **Limit: 104,857,600 bytes (100 MiB).** A file is refused when its size is greater than this; exactly 100 MiB is allowed. Stiko shows sizes in 1024-based units (`formatFileSize` in `components/ui/FileDropzone.tsx`, `lib/versionDetail.ts`), so a file listed as "100.0 MB" is accepted and one listed as "100.1 MB" is refused. Copy always says "100 MB".
2. **"3D" means `MODEL_FORMATS`** (`lib/fileFormats.ts`): the 15 viewer formats plus every converted CAD format switched on by `NEXT_PUBLIC_CAD_CONVERSION_FORMATS`. Extensions are matched through `extensionOf`, so case doesn't matter, a Creo version file such as `part.prt.5` counts as `.prt`, and a dot in a folder name is ignored.
3. **PDFs, images, video and DWG/DXF are not limited** by this rule.
4. **The same limit applies on every plan, whether `BILLING_ENABLED` is on or off.** It is not a plan limit: it never returns 402 and never opens the upgrade dialog.
5. **Files already stored over 100 MB are untouched.** They still list, open and download. The limit only applies to new uploads, including re-uploading the same file into a new submission.

## Design

### 1. The rule, in one place

`lib/fileFormats.ts` gains:

- `MAX_MODEL_BYTES = 100 * 1024 * 1024`
- `isModelTooLarge(filename: string, bytes: number): boolean`, which is true when `extensionOf(filename)` is in `MODEL_FORMATS` and `bytes > MAX_MODEL_BYTES`.

The browser and both routes use these and keep no copy of their own. The module stays free of `@/` imports so `node --test` can load it.

### 2. Browser: refused when the file is added (`components/ui/FileDropzone.tsx`)

The one place where the drop, the file picker and the folder picker all meet is `addFiles`. There, after `partitionBySupport`, the supported files are split again: those where `isModelTooLarge(f.file.name, f.file.size)` is true are refused and never reach `onFilesChange`. Nothing about them uploads, and no storage is used. Both upload screens use this component: `app/new/page.tsx` and `components/portal/NewVersionDrawer.tsx`.

The existing red notice shows both kinds of refusal. Its `rejected` state (names) becomes a `notice` state, `{ refusals, added }`: `refusals` are entries `{ name, reason: 'format' | 'size', bytes }`, and `added` is how many files that same add accepted. Both are set in one state update, so the notice can never show a count that belongs to another add.

- **Heading:** unchanged, "1 file can't be added" or "N files can't be added".
- **Sentence under it** (`refusalSentence(refusals, added)` in `lib/uploadMessages.ts`). "Everything else was added." is only said when something was added, so the sentence depends on `added`, the number of files the same add accepted:
  - When every refusal is a format refusal and `added` is above 0, keep today's sentence: "stiko can't open this format yet. Everything else was added." (or "these formats").
  - When every refusal is a format refusal and nothing was added, the same sentence without its tail: "stiko can't open this format yet." (or "stiko can't open these formats yet.").
  - When any refusal is a size refusal and `added` is above 0, use "Everything else was added." Each line gives its own reason.
  - When any refusal is a size refusal and nothing was added, there is no sentence at all (the function returns `null` and the line is not rendered): the heading and the rows say it all.
- **Order of the lines:** size refusals come before format refusals. The notice shows 5 lines, and a folder drop with many unsupported files must not push the one model that needs re-exporting under "+N more".
- **Line for a size refusal:** **`<name>`** followed by " — `<size>`. 3D files can be up to 100 MB. Export a lighter file, then upload." The size is formatted with `formatLargeSize` in `lib/uploadMessages.ts`, for example "142.3 MB". It rounds up, so a refused file never reads as within the limit (100 MiB plus 1 byte reads "100.1 MB", not "100.0 MB"), and it picks the unit after rounding, so a size just under 1 GiB reads "1.0 GB", never "1024.0 MB".
- **Line for a format refusal:** unchanged, with the advice or the extension. There is one exception, in the mixed case. When the notice also holds a size refusal, the format sentence above is not shown. A format line with no advice would then give no reason, so it reads **`<name>`** — "stiko can't open .`<ext>` files yet." (or "files with no extension").
- **A file that is both unsupported and over 100 MB** is a format refusal: the format check runs first.
- **The cap of 5 lines and "+N more"** apply to the combined list, after the ordering above.

The copy must not suggest compressing the file. Draco- and meshopt-compressed GLBs don't open, because the viewer has no decoders, and ZIP files aren't accepted.

Size refusals are **not** sent to `/api/uploads/rejected`. That table counts demand for formats Stiko can't open, and a 120 MB GLB is not one of those.

### 3. Server: refused twice

**`app/api/files/upload/route.ts` (presign).**

- **Where:** straight after the `isDeclaredFileSize` check and before the version lookup. It needs only the body, so the database is never queried.
- **Refusal:** when `isModelTooLarge(filename, fileSize)`, return `413 { error: '3D files can be up to 100 MB.', code: 'file_too_large', maxBytes: MAX_MODEL_BYTES }`. No URL is signed.
- **Analytics:** `track('file_upload_failed', { extension, reason_code: 'too_large' })`, using `extensionOf` from `lib/analytics/events`.

**`app/api/files/complete/route.ts` (register).**

- **Where:** once `storedSize` is known (from the HEAD, or the declared size if the HEAD fails), and before the plan check.
- **Refusal:** when `isModelTooLarge(filename, storedSize)`, follow the same steps as the existing storage refusal:
  1. Check `isRegistered` again, and answer 409 if the file is already registered.
  2. Delete the object, and its optimised variant where the type has one.
  3. Track `file_upload_failed` with `reason_code: 'too_large'`.
  4. Return the same 413 body as the presign route.
- **Why this check is needed:** the presign signs `ContentLength`, but R2 has never been confirmed to enforce a signed length (see the "Not verified" note in project memory for the plan-limits work). Without the check, a script could presign 1 byte, PUT 500 MB and register it.

**Design change since approval: no new on-screen state for a server 413.** The approved design said a file refused by the server would show "Not uploaded — over 100 MB" with no Retry button. That is dropped, because no current screen can reach it:

- The browser applies the same `isModelTooLarge` to the same `file.name` and `file.size` it then sends.
- `MODEL_FORMATS` is fixed at build time on both sides, because Next inlines `NEXT_PUBLIC_CAD_CONVERSION_FORMATS` into the client and server bundles alike.

So only two callers ever get the server refusal:

- **A tab opened before the deploy.** It runs the old code, which couldn't show a new label anyway.
- **A script.**

A new `UploadState` would touch `retryFailed`, the publish gate and the "not uploaded" banner on both screens, all for a path nothing reaches. A 413 is therefore an ordinary failure in `lib/useUpload.ts`. The row shows "Upload failed", and a retry is refused again.

### 4. Counting refusals

When the dropzone refuses files for size, it calls `captureClient('file_upload_failed', { extension, reason_code: 'too_large', size_mb })` once per refused file. `extension` is `extensionOf(file.name)`, not `reportableExtension`. The two are equivalent here: `isModelTooLarge` only matches `MODEL_FORMATS`, all of which are known extensions, so `reportableExtension` would always keep the real extension too. `size_mb` is `Math.round(bytes / 1048576)`. No file name is sent.

`captureClient` holds events until PostHog consent and the keys allow sending. The PostHog keys are not set in production yet, so nothing is sent until they are.

This tells us how often the limit is hit, by which formats and by how much. That is the evidence for when to raise it.

## Testing

**Unit tests (`node --test`)** for `isModelTooLarge` and `MAX_MODEL_BYTES`:

- exactly 104,857,600 bytes is allowed, and one byte more is refused;
- a 500 MB `.pdf`, `.mp4`, `.png` and `.dwg` are all allowed;
- `MODEL.GLB` in upper case is refused when over the limit;
- `bracket.prt.5` is refused when `prt` is enabled and over the limit;
- an extension switched off is not counted as 3D, because the format rule refuses it first;
- `Rev1.2/sheet` with no extension is allowed.

**PGlite route checks** (`stiko-pglite-sql-harness` memory):

- the presign answers 413 for an oversized 3D file and does not touch the database;
- the presign answers 200 for an oversized PDF;
- complete with an oversized stored size answers 413 and deletes both the object and its variant;
- complete answers 409 when the file is already registered, and deletes nothing;
- a file under the limit still completes as before.

**Browser check** on a production build (`next build && next start`), on both upload screens:

- drop one 120 MB `.glb` with one small `.pdf`: the PDF is listed, and the notice names the GLB with its size;
- drop one unsupported `.skp` with one 120 MB `.stl`: both lines appear, each with its own reason;
- drop a folder that holds an oversized model: only that file is refused;
- a 99 MB `.glb` uploads and opens.

Large test files can be sparse or generated. Their contents don't matter, because the check reads only the name and size.

## Rollout and rollback

- **No migration and no environment change.**
- **Merge** onto main with `--no-ff`, then push; main auto-deploys.
- **Rollback:** `git revert -m 1 <merge>` and push. Nothing persists that a revert would orphan: no table, no column and no stored file is created.
- **Production check after deploy:** add a file over 100 MB on the new-package page and confirm the notice appears and nothing uploads.
