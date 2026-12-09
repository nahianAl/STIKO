# Onboarding walkthrough: design

Date: 2026-12-07. Status: approved in conversation, not built.
Branch: `feature/onboarding-walkthrough`, cut from main at a50bc89 (same as origin/main).
Mockup of four key moments (private artifact): https://claude.ai/artifact/PGScxPKsWFiBWATmJd7oXb

## Why

A new owner who finishes the /welcome questions lands on the first-run screen in `app/page.tsx`
(the "Welcome to stiko" EmptyState with three explainer cards). It describes the product rather
than letting them use it, and nothing teaches the viewer: pins, markup, the green tick, switching
files, Share. The founders want a new owner to land on the dashboard and be walked through the real
product once, with no friction, and then be left on an empty dashboard to start their own project.

## Scope

**This release:**

- A nine-step interactive walkthrough on real data, for new self-signup owners.
- A demo library on the upload screen, and a server-side "demo package" that copies the fixed
  demo files instead of uploading.
- A **Help** button on the dashboard top bar (how-to video, replay the walkthrough).
- A **‹ Home** button (a bare chevron, no label; left of the logo since 2026-12-08) on every
  signed-in page except the dashboard.
- The empty dashboard replaces the three-card first-run screen for everyone, and **New project**
  glows for 5 seconds whenever the dashboard is completely empty.
- PostHog events for each step, a kill switch, and the cleanup of walkthrough projects.

**Not in this release:**

- A walkthrough for invited reviewers.
- Mobile or tablet walkthroughs (below 1024 px it waits).
- Translations, or per-industry variants of the demo files.
- A simulated reviewer replying to the user's comment.
- Help anywhere but the dashboard top bar.

## Decisions made by the user (do not relitigate)

- The walkthrough project is **deleted outright** when the walkthrough is finished or skipped.
  Nothing goes to the Trash, and the dashboard is empty afterwards.
- The nine-step sequence below, including **‹ Home** as step 8. Step 3 asks for **at least two**
  demo files (user, 2026-12-08; it asked for every one before: four, then nine), with **Add all**
  one click away. The package holds only the files added.
- The look in the mockup: a dark dim with one lit target, one hint bubble per step, progress and
  **Skip walkthrough** in a floating bar at the bottom, the demo tray inside the upload card beside
  the drop box.
- Build approach: our own walkthrough layer on real data. Not a tour library, not a simulated
  sandbox.
- The user will supply the how-to video link later. The demo files were chosen by the user on
  2026-12-08 from files Claude collected (see §5).

## The sequence

Copy follows the vocabulary rules: "package", "submission", "review" only as a verb, never
"portal", "version" or "participant".

| # | Screen | Lit target | Hint (title / body) | Moves on when | Skip step |
|---|--------|-----------|---------------------|---------------|-----------|
| 1 | Dashboard | **New project** | *Start with a project* / A project holds the files you send out for review. We'll make a practice one together. It takes about two minutes. | the walkthrough project exists | yes: creates it for them |
| 2 | Dashboard | **Add a package** in the Packages panel (opened automatically) | *Add a package* / A package is a set of files you send for review. | Add a package clicked (navigates to `/new?project=<id>`) | yes: navigates for them |
| 3 | Upload | the drop box and demo tray together; then **Create & send for review** | *Drag the demo files in* / These are practice files, so you can try everything safely. Drag at least two onto the box, or click one to add it. **N of 9 added · add at least 2**, **Add all**. Once two are in: *Send it for review* / This creates the package and opens it. You can still add more files first. (The library stays lit, so more can go in.) | the demo package is published | **no**; only Skip walkthrough |
| 4 | Viewer (3D model open) | first a **pause** (nothing lit; see "Pauses" below), then **Comment pin**, then the viewport, then the comment box | *Take a look around* / Drag to turn the model and scroll to zoom. Pinning a comment comes next. → *Pin a comment* / Click the pin, then click anywhere on the model. → *Click anywhere on the model* → *Write a comment and send it* | a pinned comment is sent | yes |
| 5 | Viewer | a drawing tool (Freehand or Shapes), then **Arrow**, then the green tick, then **Send** (no Text since 2026-12-08, user) | *Mark it up* / Draw on the model, freehand or with a shape. → *Add an arrow* → *Press the green tick* / It attaches your markup to a comment. → *Send it* | a comment with the markup attached is sent | yes: discards an open markup session |
| 6 | Viewer | the file list, then a **pause** | *Switch files* / Every file in the package is here. Open another one. → *Have a look* / Take your time with this file, or open another. Sharing comes next. | any other file is opened, and its pause ends | yes |

**Pauses (user, 2026-12-08: "the walkthrough moves too fast").** Before step 4's pin and after step 6's
switch, nothing is dimmed or lit: a card above the bar says what to look at, with a **Next** button
and a bar that fills over 12 s (`PAUSE_MS`). The clock starts once the open file is on screen
(`file-shown`, from the viewer's onReady, which also fires on a failure), and starts again when
another file is opened. It ends at 12 s, at Next, or (step 4) when the pin is picked up. A broken
viewer (model and PDF both failed) gets no pause, so step 4 can still skip itself. Pauses are client
state only: the saved step is unchanged, and a reload at step 4 shows the pause again.
| 7 | Viewer | **Share**, then the whole Share window | *Share with your team* / See how to invite people or share a link. → (in the window) You don't have to invite anyone now. | **I understand** clicked (a button the Share window shows only during the walkthrough) | yes |
| 8 | Viewer | **‹ Home** | *Head back to your dashboard* / This button is on every page. | Home clicked: the walkthrough ends as finished and the project is purged | yes: ends and navigates for them |
| 9 | Dashboard (empty) | **Help** | *Help is always here* / We've cleared away the practice project, so this space is all yours. Come back here whenever you want a refresher. Shows the Help menu's two items. **Got it**. | Got it | n/a |
| 10 | Dashboard (empty) | **New project**, no dim, 5 s | *Now you can create your own project.* | timeout | n/a |

Steps 1–9 show "N of 9" in the bottom bar. Step 10 is not counted and does not freeze anything.

**On a replay by an account that already has projects:** step 9's body drops "so this space is all
yours" (the dashboard is not empty), and step 10 does not run, because the glow only fires on an
empty dashboard.

Sub-hints (steps 3, 4, 5, 7) follow real state, not a script: if pin mode is switched off mid-step 4,
the hint goes back to "Click the pin"; if a markup session is discarded mid-step 5, it goes back to
"Mark it up". Step 5's first sub-hint accepts freehand, line, rectangle, ellipse, cloud or
highlighter. Step 4 and 5 hint copy says "the model" on a 3D file and "the drawing" on a PDF (see
Failure handling).

## Rules

### Who gets it

- **Eligible:** an account whose /welcome submission is the `full` variant (`OnboardingKind`,
  `lib/kyc/profile.ts`), i.e. a self-signup owner. The POST `/api/welcome` handler sets the account's
  walkthrough to `active`, step 1, **only if the status is still NULL**. It is never reset.
- **Never automatic:** invited reviewers (`role` variant), reviewers creating a first project
  (`company` variant), and every account that already exists. Anyone can start it from
  **Help → Replay the walkthrough**.
- **Auto-start also requires zero owned projects**, live or trashed, not counting walkthrough
  projects. An eligible account that already has a project (e.g. it signed up while the kill switch
  was off) has its walkthrough quietly retired (`skipped`, no analytics event). This also covers
  existing users who submit the v2 `full` form late.
- **Desktop only:** the walkthrough runs when the viewport is at least 1024 px wide (Tailwind `lg`).
  Narrower, it stays `active` and simply does not show; it appears the next time the window is wide
  enough.

### Starting and resuming

- /welcome keeps redirecting to its `callbackUrl` (normally `/`). The walkthrough starts when the
  account reaches the dashboard.
- Progress is saved on the account after every step.
- **Off-route state:** when the walkthrough is active and the current page is not the step's page,
  nothing is dimmed and only the bottom bar shows, with **Continue walkthrough** (navigates to the
  step's page) and **Skip walkthrough**. On the dashboard this appears as a centred prompt:
  *Pick up where you left off?* This one mechanism covers coming back after closing the tab, typing
  a URL, opening Settings, or a second tab. The step's page is the dashboard (steps 1, 2), `/new` for
  the walkthrough project (3), or `/portal/<walkthrough package>` (4–8).

### Skipping and ending

- **Skip step:** on every step except 3. On steps 1, 2 and 8 it performs the step's action, because
  later steps depend on it.
- **Skip walkthrough:** always visible in the bottom bar (steps 1–8, and in the off-route state).
  It ends the walkthrough as `skipped`, purges the walkthrough project, navigates to the dashboard
  and runs steps 9 and 10, so skippers still learn where Help is.
- **Finishing:** step 8's Home click ends it as `finished`, purges the project, and runs 9 and 10 on
  the dashboard.
- **Escape** never ends or skips anything. Leaving is always a click.

### While it runs

Suppressed while a step is on screen (not in the off-route state): the ⌘K command palette. The
upgrade dialog cannot fire (the walkthrough project is exempt from every limit), and `PlanBanner` and
the activity rail stay where they are under the dim: hiding them would shift the layout under the
lit target. Toasts still show (z-80 is above the walkthrough).

*Amended 2026-12-07 while planning (was: also hide the upgrade dialog, PlanBanner and the rail).*

### The walkthrough project

- Named "Walkthrough project", flagged `is_walkthrough`. Its one package is "Walkthrough demo",
  submission note "First submission".
- **Not counted** toward the Free project limit (2) or the Free storage limit (2 GiB), including its
  comment attachments (step 5's markup snapshot is one). The package limit (2 per project) is never
  reached: it has one package.
- **Closed to everything but the demo:** presigned file uploads into it, new packages in it, new
  submissions in it, and package moves into **or out of** it are refused (409,
  `{code:'walkthrough_project'}`). Moving the demo package out would both break the walkthrough and
  carry uncounted bytes into a real project.
  Comment attachments are allowed (step 5 needs them). This is what makes the limit exemption safe.
- **Purged** at the end of the walkthrough (finished or skipped), and by the daily cleanup cron when
  it is older than 7 days, whatever its account's status.

### After the walkthrough

- Whenever the dashboard is completely empty (no owned projects and nothing shared, the same
  condition as today's first-run branch), **New project** glows for 5 seconds with the hint
  *Now you can create your own project.* Nothing is dimmed or blocked. It shows on every such load,
  not once.
- A reviewer whose dashboard shows shared packages never sees the glow.

## Design

### 1. Data: migration `023-walkthrough.sql`

```sql
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_status TEXT
  CHECK (walkthrough_status IN ('active', 'finished', 'skipped'));      -- NULL = never offered
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_step SMALLINT;    -- 1..8 while active
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_project_id TEXT
  REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_started_at TIMESTAMPTZ;  -- first shown
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_ended_at TIMESTAMPTZ;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_walkthrough BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS projects_walkthrough_created_idx
  ON projects (created_at) WHERE is_walkthrough;
```

`lib/schema.sql` gains the same columns. No backfill: existing accounts stay NULL. Steps 9 and 10
are client-only and not persisted (a reload during step 9 just skips the Help pointer).

### 2. Server API: `app/api/walkthrough/`

All routes require a session and act on the session user only.

- `GET /api/walkthrough`: `{ enabled, status, step, projectId, portalId, videoUrl }`. `enabled`
  is false when the kill switch is off, and the client then shows nothing (Replay is hidden too).
  `portalId` is the walkthrough project's package, once it exists.
- `POST /api/walkthrough/start` `{ replay: boolean }`: purges any walkthrough project left over
  from an earlier run, then sets `active`, step 1, `walkthrough_started_at = now()`. The first
  automatic display calls it with `replay: false` (stamps `started_at`, fires `walkthrough_started`).
- `POST /api/walkthrough/project`: creates the walkthrough project, or returns the existing one
  (idempotent). No plan check, no company-profile 409. Advances to step 2.
- `POST /api/walkthrough/package`: requires step 3 and the walkthrough project. Copies the demo
  files server-side, creates the package, submission and file rows, publishes, and returns
  `{ portalId }`. Advances to step 4. Idempotent: a retry after success returns the same package.
- `POST /api/walkthrough/step` `{ step, skipped, auto }`: records step `step` as done and advances to
  `step + 1`. Refuses anything but the current step (stale tabs get 409 plus the current state).
- `POST /api/walkthrough/end` `{ outcome: 'finished' | 'skipped' }`: purges the walkthrough project,
  sets the status and `walkthrough_ended_at`, clears `walkthrough_step` and
  `walkthrough_project_id`. Idempotent.

Pure rules live in `lib/walkthrough/rules.ts` (eligibility, auto-start, next step, step validation)
with no `@/` imports and `import type` only from `lib/queries`, so `node --test` can load them.

### 3. The walkthrough layer (client): `components/walkthrough/`

- **`lib/walkthrough/steps.ts`**: the table above as data, one entry per step: `id`, `page`
  (`'dashboard' | 'upload' | 'viewer'`), `targets` (ordered sub-hints, each with a target id and
  copy), `skippable`, `skipAction`, and the signal that completes each sub-hint.
- **`WalkthroughProvider`**, mounted once in `app/providers.tsx`. It loads `GET /api/walkthrough`,
  holds the current step and sub-hint, listens for signals, saves progress, decides the off-route
  state, and exposes `useWalkthrough()` to the few components that change behaviour during it
  (New project, the demo tray, Share's I understand, the suppressed dialogs).
- **`Spotlight`**: finds `[data-walkthrough="<target>"]`, measures it with `getBoundingClientRect`,
  and draws four fixed dark panels around it (`rgba(22,25,40,0.55)`), a white gap and a lilac ring
  with a soft pulse, at z-70. The hole is genuinely empty, so clicks in it reach the real element:
  the button, the Konva stage or the WebGL canvas. Clicks on the panels are swallowed. It re-measures
  on resize, scroll and a `ResizeObserver` on the target, and waits for the target to mount.
- **`Coachmark`**: the hint bubble (z-71), placed below the target, else above, else right, else
  left, always inside the viewport, with an arrow pointing at the target. Title, body, optional
  inline extras (step 3's counter and Add all, step 9's Help items), **Skip step** where allowed.
- **`WalkthroughBar`**: the floating bottom bar (z-72): "Walkthrough", nine segments, "N of 9",
  **Skip walkthrough**. In the off-route state: **Continue walkthrough** and **Skip walkthrough**.
- z-order: above Drawer (58/59) and Modal (60/61), so step 7 can light the Share window; below
  Toast (80).

### 4. Signals from existing screens

`lib/walkthrough/signals.ts` exports `walkthroughSignal(name, detail?)`, which dispatches a
`stiko:walkthrough` window event (the same pattern `openUpgradeDialog` uses). With no walkthrough
running, nothing listens. Each call site is one line.

| Signal | Sent from |
|--------|-----------|
| `add-package-clicked` | `components/home/PackagesPanel.tsx`, Add a package |
| `demo-files-changed` `{count}` | the demo tray on `/new` |
| `pin-mode` `{on}`, `pin-placed`, `pin-cleared`, `comment-sent` `{pinned, hasAttachment}` | `app/portal/[id]/page.tsx` (tagging toggle, pin placement, successful comment POST) |
| `markup-session` `{open}`, `markup-object-added` `{type}`, `markup-applied` | portal page (`startAnnotationSession`, `endSession`, object creation, `handleAnnotationDone`) |
| `file-switched` | portal page, selected file changes |
| `share-opened`, `share-closed`, `share-understood` | `components/portal/PortalTopBar.tsx`, `ShareModal.tsx` |
| (a direct call, not a signal) | the Home button calls `finish()` at step 8, because it must also stop its own navigation |
| `viewer-load-failed` `{model}` | the viewers' existing error paths; `model` is true for the 3D viewer. Only `model: true` falls back to the drawing. A drawing that fails too sets `drawingFailed`, and steps 4 and 5 are then each skipped after 8 s |

`project-created` and `package-created` come from the provider itself, since it makes those calls.
Targets are tagged `data-walkthrough="new-project" | "add-package" | "demo-drop" | "package-name" | "create-package" |
"comment-pin" | "viewport" | "composer" | "draw-tools" | "shapes-menu" | "arrow-tool" | "markup-apply" |
"file-list" | "share" | "share-modal" | "home" | "help"`.

### 5. The demo package

- **Files:** `lib/walkthrough/demoFiles.ts` lists them: id, display name, label, content type, and the
  storage key under the fixed prefix `demo/walkthrough/`, the GLB model first. No optimised GLB variant is
  stored: the demo GLB is prepared light, and the viewer loads the original (amended while planning).
  Sizes are read from R2 after the copy, not configured. Swapping a file means replacing the object,
  its entry and its thumbnail. Each file should be under about 3 MB.
- **The set (chosen by the user 2026-12-08, replacing the four stand-ins):** nine files, mostly 3D, in
  seven formats: Microscope.glb, Lounge chair.glb, Cycloidal drive.stp (56-part assembly), Machined
  housing.stp, Die-cast enclosure.sldprt, Webb telescope.stl, Castle door.obj, Bevel gear.3dm and
  Housing drawing.pdf (the machined housing's drawing), about 13 MB in all. The image and the video
  were dropped: no step needs them. The PDF stays for the model fallback.
- **A native CAD part** (`convertedSourceKey`) ships with a ready-made GLB, made once from the part's
  STEP export with `lib/model/stepToGlb.ts` (the viewer's own STEP converter). The package copies it
  to `cadGlbKey(key)` and writes the row as the CAD worker leaves a converted part
  (`converted_storage_key`, `conversion_status = 'completed'`), so the part opens at once and is never
  sent to the worker.
- **Thumbnails:** each id has a 240 x 180 JPEG in `components/walkthrough/demo-thumbs/` (a crop of
  the file in Stiko's viewer), imported by `components/walkthrough/demoThumbs.ts` so it is served
  from `/_next/static`.
- **Credits:** `DEMO_CREDITS`, under a **Credits** disclosure at the foot of the library. The drive's
  MIT licence asks for its copyright notice; the rest are courtesy lines (Poly Haven CC0, NIST public
  domain, NASA with "Not endorsed by NASA", openNURBS sample). The bevel gear's licence for the data
  file is unclear; the user chose to keep it.
- **Upload screen (`app/new/page.tsx`) in walkthrough mode** (active, step 3, `project` is the
  walkthrough project):
  - `components/walkthrough/DemoUpload.tsx` replaces `FileDropzone` in this mode: a drop box on
    top and the demo library below it, labelled "Demo library: practice files for the walkthrough",
    a three-column grid of cards with a thumbnail, a title and a format chip. Added files show in the
    drop box as small rows with their thumbnails. Cards can be dragged onto the drop box or clicked;
    **Add all** adds the rest. Added cards dim and read "Added". **Create & send for review** is
    enabled once two are in; the request sends their ids (`files`), and the server copies only
    those, in library order. The PDF is last in the library, so the viewer always opens on a 3D
    model. When that model fails and the PDF was not added, steps 4 and 5 skip themselves as if
    the PDF had failed too.
  - Files dropped from the computer are refused with an inline note: *In the walkthrough, use the
    demo files.*
  - The package name is pre-filled "Walkthrough demo" and editable. The project row shows
    "Walkthrough project". The invite field is under the dim and not used.
  - **Create & send for review** calls `POST /api/walkthrough/package` instead of the upload
    pipeline, then navigates to `/portal/<portalId>` with the 3D model selected.
  - The real upload path is untouched outside walkthrough mode.
- **Server copy:** `lib/s3.ts` gains `copyObject(sourceKey, destKey)` (S3 `CopyObjectCommand`,
  which R2 supports). Destination keys come from the same `uploadStorageKey` helper real uploads use,
  so purge and access treat them like any other file. Rows are inserted with the size R2 reports
  for the copy (HeadObject). The route writes the rows itself; it does not call the HTTP routes.
- **No normal analytics:** creating the walkthrough project, package and files does not fire
  `project_created`, `sent_for_review`, `file_uploaded` or `file_processed`, so activation numbers
  stay real.

### 6. Purge

A new `lib/purge.ts` exports `purgeProjects(projectIds)`, with the same order and key collection as
the trash purge in `app/api/cron/purge-trash/route.ts`: collect the files' keys with
`storageKeysForFiles`, `DELETE FROM projects` (portals, versions, files and comments cascade), then
chunked `deleteObjects`. Comment snapshots and attachments are orphaned in the bucket exactly as the
trash purge orphans them (see the note above `storageKeysForFiles`). `POST /api/walkthrough/end` and
`/start` (replay) call it for the account's walkthrough projects, and the cron calls it for
walkthrough projects older than 7 days, in its own try/catch after the trash purge.

*Amended while planning: the trash purge's existing code is left as it is rather than moved, so the
change cannot disturb its batching and ordering guarantees.*

### 7. Changes to existing screens

- **`app/page.tsx` (dashboard):**
  - The first-run branch (`packages.length === 0 && projects.length === 0`) stops rendering
    `EmptyState` with three explainers. It renders the normal dashboard header ("Your projects",
    "No projects yet", **New project**) and three dashed placeholder cards (the first reads
    "Your projects appear here"), keeping the `hasTrash` Trash button and the command palette.
  - The 5-second glow runs on that branch whenever no walkthrough step is on screen.
  - During step 1, **New project** calls the provider (`POST /api/walkthrough/project`) instead of
    opening `NewProjectModal`, then selects the new card so the Packages panel opens.
- **Help button:** a new `components/shell/HelpMenu.tsx` in the dashboard top bar, for everyone,
  in both dashboard branches. Items: **Watch the how-to video** (only when `videoUrl` is set; plays
  in a `Modal` with an embedded player for YouTube, Loom and Vimeo links, else opens a new tab) and
  **Replay the walkthrough** (only when `enabled` and the window is at least 1024 px wide; confirms
  first if the account has projects:
  *This adds a practice project for a few minutes. It's removed when you finish.*).
- **‹ Home:** `TopBar` (`components/ui/Shell.tsx`) gains an optional `home` prop that renders a
  bare chevron link to `/` (aria-label and tooltip "Home") before the logo. `app/new/page.tsx` and
  `components/settings/SettingsShell.tsx` pass it; the dashboard does not. `PortalTopBar` renders the
  same control, only for a signed-in viewer (a public-link viewer has no dashboard).
- **Share window:** during step 7, `ShareModal` shows an **I understand** primary button at the
  bottom of its body that closes it and sends `share-understood`. Its invite and link controls are
  disabled for the step (a disabled `fieldset`), so nobody is invited to a package about to be
  deleted.
- **Plan gates:** `getAccountUsage` (`lib/queries.ts`) leaves walkthrough projects out of
  `projectCount` and out of the file and attachment byte sums. `POST /api/files/upload` (presign),
  `POST /api/portals` (new package), `POST /api/versions` (new submission) and
  `PATCH /api/portals/[id]` (move) refuse a walkthrough project as above.

### 8. Analytics

Sent through the existing helpers (`track` on the server, `captureClient` in the browser). Event
names are plain strings at the call site, as everywhere else in the app:

- `walkthrough_started` `{ replay }`
- `walkthrough_step_completed` `{ step, step_key, skipped, auto_skipped }` (`step_key`, not
  `step_name`: the analytics scrubber drops any key ending in `_name`)
- `walkthrough_finished`
- `walkthrough_skipped` `{ at_step }`
- `walkthrough_help_opened` `{ item: 'video' | 'replay' }`

### 9. Configuration

- `WALKTHROUGH=on` turns it on; anything else is off. Read on the server by `GET /api/walkthrough`.
  Off means no walkthrough, no Replay, and the empty-dashboard glow still works.
- `HOWTO_VIDEO_URL`: the video link. Unset hides the video item.
- Both are Vercel environment variables. A change takes effect after a redeploy, with no code
  change.

## Failure handling

- **Target missing:** if a step's target has not mounted within 8 s (the 3D toolbar can be slow),
  the step is auto-skipped (`auto_skipped: true`) so nobody is left behind a dim with nothing to
  click. Steps 1 and 3 are never auto-skipped (step 3 cannot be skipped at all); if their target is
  missing the dim lifts and the bar stays, with Skip walkthrough.
- **3D will not load** (`viewer-load-failed` on the model, or no WebGL): the provider selects the
  PDF once and runs steps 4 and 5 there with "the drawing" copy. If the PDF then fails too, the
  missing-target rule above skips what cannot be shown; there is no second fallback.
- **Demo package fails:** the error shows in the page's error banner and in the step 3 bubble;
  pressing **Create and send for review** again is the retry, and Skip walkthrough stays available.
  The route is idempotent, so a retry never makes a second package.
- **Skipping step 7 with Share open:** the provider closes the Share window first, so its scrim
  cannot cover the Home button at step 8.
- **API save fails** mid-walkthrough: the step still advances on screen and the save is retried once
  on the next step. A 409 from a stale tab adopts the server's state.
- **Window below 1024 px:** the dim, bubble and bar hide; they return when it is wide again.
- **Purge fails** at the end: the walkthrough still ends on screen; the project keeps its
  `is_walkthrough` flag and the 7-day cron removes it.
- **Kill switch flipped mid-walkthrough:** the next `GET` returns `enabled: false` and everything
  disappears. A leftover project is removed by the cron.

## Testing

- **Unit (`node --test`):** `lib/walkthrough/rules.ts` (eligibility per `OnboardingKind`, auto-start
  with and without projects, next-step and stale-step rules, skip actions), the step table's
  integrity (every target id is in the tag list, step 3 not skippable), and `getAccountUsage`'s
  exemption math where it is unit-testable.
- **Routes (PGlite harness, see the project's PGlite notes):** start, project (idempotent, bypasses
  the limit at 2 projects), package (rows created, idempotent; `copyObject` stubbed), step (409 on
  stale), end (project, package, files, comments and attachments gone; storage keys passed to the
  delete stub), presign/new package/new submission/move into a walkthrough project refused, comment
  attachment allowed, cron purges a 7-day-old walkthrough project and leaves a 6-day-old one.
- **Browser (stubbed APIs, minted session, dummy env):** all nine steps at 1280 and 1024 px wide,
  Skip step on each skippable step, Skip walkthrough from steps 1, 3 and 6, leaving and resuming
  (off-route bar and dashboard prompt), the 3D-fails path, the 5-second glow, Help menu with and
  without a video URL, Home on `/new`, Settings and the viewer, and no Home for a public-link viewer.
- **Production only:** the real R2 copy. Checked with a fresh test signup straight after the switch
  is turned on.

## Rollout and rollback

There is no staging environment, so it ships dark.

1. Apply migration 023 to Neon and confirm it in `schema_migrations` **before** the merge deploys.
2. Upload the demo files (stand-ins until the real ones arrive) to `demo/walkthrough/` in R2.
3. Merge and push with `WALKTHROUGH` unset (off). The empty-dashboard change, Help and Home go live
   at this point; the walkthrough does not.
4. Set `WALKTHROUGH=on` (and `HOWTO_VIDEO_URL` once known), redeploy, and run a fresh test signup
   through all nine steps on production.
5. **Rollback:** unset `WALKTHROUGH` and redeploy; the walkthrough disappears and leftover projects
   are removed by the cron within 7 days. A full code rollback is `git revert -m 1 <merge>`; the
   migration only adds nullable columns and a defaulted flag, so it can stay.

## Decided during the build

- **Comment attachments** in the practice project skip the storage limit, but are capped at 50 MiB
  per practice project.
- **Sharing and invites** are off for the practice package at every step of an active run. The
  server refuses them (409 `walkthrough_project`); the Share window only explains why.
- **`/new`** shows the demo screen for the practice project at any step of an active run.
- **The bar** stays at the bottom, and moves to the top only while it would cover a lit control, or
  the markup banner's tick on another package.
- **A viewer that can't load** is skipped: the model falls back to the drawing, and if that fails
  too, steps 4 and 5 are each skipped after 8 seconds.
- **The walkthrough waits** while the cookie notice is unanswered, and while the tracking script's
  geo lookup is pending, for at most 2.5 s.
- **The drawing toolbar** wraps onto a second row in a narrow viewer, for every user, but only when
  a button would otherwise be cut off. The colour swatches stay together.

## Open items

- **Demo files:** the user will send a 3D model, a PDF, a PNG and a short video. Until then the
  build uses stand-ins with the mockup's names (Desk lamp.glb, Floor plan.pdf, Living room.png,
  Site walk.mp4).
- **How-to video link:** the user will send it. Until then the video item is hidden.
