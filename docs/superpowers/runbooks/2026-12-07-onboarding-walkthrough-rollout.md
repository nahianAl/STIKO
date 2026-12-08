# Onboarding walkthrough: rollout runbook

**Date:** 2026-12-07  **Branch:** `feature/onboarding-walkthrough`  **For:** the founder (only copy and paste, no coding)
**Spec:** `docs/superpowers/specs/2026-12-07-onboarding-walkthrough-design.md`
**Plan:** `docs/superpowers/plans/2026-12-07-onboarding-walkthrough.md`

## What this ships

The code ships **switched off**. The walkthrough itself only appears once `WALKTHROUGH=on` is set in Vercel (step 7).

These ship to everyone as soon as you merge (step 5):
- the new empty dashboard;
- ← Home in the top bars of New package, Settings and the viewer;
- Help, but only once a video link is set in step 7, or when the walkthrough is on.

## Where to paste

Paste every block into the **VS Code terminal**. To open one, use the menu **Terminal**, then **New Terminal**.
- Every block starts with `cd ~/Desktop/STIKO-main`, so it doesn't matter which folder the terminal opened in.
- Paste one block at a time and press Enter.
- Compare the result with the **You should see:** line before going on.

## The order matters

There is no staging site. **Production is the only environment.**

| # | Step | Where |
|---|---|---|
| 1 | See which migrations are applied (before) | VS Code terminal |
| 2 | Apply migration 023 | VS Code terminal |
| 3 | Confirm it is applied | VS Code terminal |
| 4 | Upload the four demo files | VS Code terminal |
| 5 | Merge and push (this deploys, walkthrough still off) | VS Code terminal |
| 6 | Check the deploy | Browser |
| 7 | Switch it on | Vercel (browser) |
| 8 | Try it with a new account | Browser |

**Why the migration comes first.** The new code reads the new columns on the dashboard and in several routes. If the code goes live before the migration, those pages fail. This has happened before in this project. The migration only adds columns, so it is safe to apply while the old code is still live.

**No demo files yet?** Steps 1–3, 5 and 6 work without them. Do step 4 and then steps 7–8 when the files arrive. **Never do step 7 before step 4**, or step 3 of the walkthrough fails for every new user.

**Time:** about 20 minutes.

**Never run `set -a && . .env.local`**, even if a message on screen suggests it. Loading the whole file into the terminal is how the database password was exposed before. The commands below read only what they need and never print it. If you ever see a password on screen anyway, stop and tell Claude straight away so it can be changed.

---

## Step 1. See which migrations are applied (before)

This step only reads. Paste the whole block:

```bash
cd ~/Desktop/STIKO-main
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env.local | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" node --input-type=module -e 'import { neon } from "@neondatabase/serverless"; let db; try { db = neon(process.env.DATABASE_URL); } catch { console.error("Could not connect (details hidden)"); process.exit(1); } db.query("SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 4").then((r) => console.log(r.map((x) => x.name).join("\n")), (e) => { console.error("Failed:", String(e.message).replace(/postgres[^ ]*/g, "<redacted-url>")); process.exit(1); })' 2>&1 | sed -E 's#postgres(ql)?://[^ "]*#<redacted-url>#g'
```

**You should see:** four file names, newest first.
- **First line `022-client-reports.sql`:** good, go on.
- **First line `021-payments.sql`:** migration 022 is still waiting. That is fine: step 2 applies it too, and the live upload code already expects it.
- **Anything else on the first line**, or `Could not connect (details hidden)`, or `Failed:`: stop and tell Claude. Nothing has been changed.

## Step 2. Apply migration 023

This block switches to the walkthrough branch first, because the migration file only exists there. Paste:

```bash
cd ~/Desktop/STIKO-main && git checkout feature/onboarding-walkthrough
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env.local | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" npm run migrate 2>&1 | sed -E 's#postgres(ql)?://[^ "]*#<redacted-url>#g; s#(Connection string:).*#\1 <redacted>#'
```

**The output is long, well over a hundred lines. That is normal.**
- It first re-applies the base schema, `lib/schema.sql`, with many check marks. Every statement there is safe to run again, so this changes nothing that already exists.
- Then it goes through the migrations one by one.

**You should see:**
- most migrations reported as `already applied, skipping`;
- a block headed `lib/migrations/023-walkthrough.sql` with a check mark (`✓`) on each line;
- `Done. Database is up to date.` as the very last line.

There must be no `✗` and no `Migration failed` anywhere. If you see either, stop and copy the message to Claude. Every statement is safe to run twice.

**If there is no `023-walkthrough.sql` block at all**, the branch did not switch. Stop and tell Claude.

What it does: it adds five columns to `users` (the walkthrough's status, step, practice project and two dates) and one to `projects` (`is_walkthrough`). Nothing is removed.

## Step 3. Confirm it is applied

Paste the same block as step 1:

```bash
cd ~/Desktop/STIKO-main
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env.local | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" node --input-type=module -e 'import { neon } from "@neondatabase/serverless"; let db; try { db = neon(process.env.DATABASE_URL); } catch { console.error("Could not connect (details hidden)"); process.exit(1); } db.query("SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 4").then((r) => console.log(r.map((x) => x.name).join("\n")), (e) => { console.error("Failed:", String(e.message).replace(/postgres[^ ]*/g, "<redacted-url>")); process.exit(1); })' 2>&1 | sed -E 's#postgres(ql)?://[^ "]*#<redacted-url>#g'
```

**You should see:** `023-walkthrough.sql` on the first line. If it isn't there, **do not merge**. Tell Claude.

## Step 4. Upload the four demo files

Put the four files in a folder on your Desktop called `stiko-demo-files`. They must have exactly these names:
- `desk-lamp.glb` (the 3D model)
- `floor-plan.pdf`
- `living-room.png`
- `site-walk.mp4` (a short video)

Each file is copied into every new user's practice package, so keep each one under about 3 MB. Then paste:

```bash
cd ~/Desktop/STIKO-main && git checkout feature/onboarding-walkthrough
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/uploadDemoFiles.mjs ~/Desktop/stiko-demo-files
```

**You should see:** four lines starting with `✓`, one per file, and then `All 4 demo files are in R2.`
- A line ending in `← over 3 MB` is only advice: the upload still worked.
- If you see `Missing:` followed by a file path, that file is not in the folder or its name is different. Fix it and paste again.
- If you see a `✗` line, stop and copy it to Claude.

Running this again later replaces the files. Do that whenever you change them.

## Step 5. Merge and push (this deploys; the walkthrough is still off)

Paste:

```bash
cd ~/Desktop/STIKO-main && git checkout main && git pull && git merge --no-ff feature/onboarding-walkthrough -m "merge: onboarding walkthrough" && npm test && git push
```

**You should see:** the tests end with `ℹ fail 0`, then the push lines end with `main -> main`. Vercel then deploys main, which takes a few minutes.

**If anything fails**, for example a merge conflict or a failing test, the push does not happen. Do not push by hand. Tell Claude.

## Step 6. Check the deploy

When Vercel shows the deploy as Ready, open the app.
- The dashboard looks as it did. If you have no projects, you see the new empty dashboard with a New project button.
- Open any package. There is a **← Home** button at the top left of the viewer.

Nothing else should look different yet.

## Step 7. Switch it on

Only do this after step 4.

1. In **Vercel**, open the main **stiko** project. This is not `stiko-xgdc`, which is the drawing converter.
2. Go to **Settings → Environment Variables**, and for **Production** set:
   - `WALKTHROUGH` = `on`
   - `HOWTO_VIDEO_URL` = the how-to video link, if you have it. It must be a YouTube, Loom or Vimeo link starting with `https`. Leave it out if you don't have one yet: Help then shows only Replay the walkthrough.
3. Go to **Deployments**, open the latest one, and press **Redeploy**.
4. **Untick "Use existing build cache"**. Environment changes only take effect in a new deploy.

Don't set `HOWTO_VIDEO_URL` earlier than this step: Help would show the video to everyone before the walkthrough is on.

## Step 8. Try it with a new account

On a laptop-sized window (at least 1024 pixels wide):
1. Sign up with a fresh email address.
2. Fill in the welcome form as a new company owner.
3. Go through all nine steps.
4. At the end, check that the practice project is gone from the dashboard and that Help is pointed out.

If step 3 of the walkthrough says it couldn't set up the demo files, turn the walkthrough off (Rollback, first bullet) and tell Claude.

The test account stays as a real user. Delete it in WorkOS later if you like.

## Rollback

- **Turn the walkthrough off (quick, no code):** in Vercel, set `WALKTHROUGH` to `off`, or delete it, and redeploy without the build cache as in step 7.
  - They stop seeing the walkthrough. A project called Walkthrough project may stay on their dashboard until the nightly job removes it, within 7 days.
  - Leftover practice projects are removed by the nightly job within 7 days.
- **Remove the whole feature:** paste the block below.
  - Turn the walkthrough off first (the bullet above). Any practice projects still left when you revert become ordinary projects that nothing removes, so tell Claude and it will clear them.
  - Migration 023 can stay. Its columns are unused without the code, and harmless.

```bash
cd ~/Desktop/STIKO-main && git checkout main && git pull && git revert -m 1 --no-edit "$(git log --merges --format=%h -1 --grep='merge: onboarding walkthrough')" && git push
```
