# Onboarding walkthrough: rollout

Spec: `docs/superpowers/specs/2026-12-07-onboarding-walkthrough-design.md`.
Plan: `docs/superpowers/plans/2026-12-07-onboarding-walkthrough.md`.

The code ships switched off. Nothing changes for anyone until `WALKTHROUGH=on` is set in Vercel. The empty dashboard, the New project glow, Help (once a video link is set) and ← Home ship to everyone at once.

## Before you start

You need:
- the four demo files, named `desk-lamp.glb`, `floor-plan.pdf`, `living-room.png` and `site-walk.mp4`, in one folder;
- the how-to video link (YouTube, Loom or Vimeo, `https` only). It is optional: without it, Help shows only Replay the walkthrough.

Run every command below in the VS Code terminal, in the `STIKO-main` folder, on the `feature/onboarding-walkthrough` branch.

## 1. See which migrations are outstanding

```bash
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env.local | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" npm run migrate -- --dry 2>&1 | sed -E 's#postgres(ql)?://[^ ]*#<redacted-url>#g'
```

The list should end with `023-walkthrough.sql`. If it lists anything else as well, stop and ask before going on.

## 2. Apply migration 023, before merging

```bash
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env.local | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" npm run migrate 2>&1 | sed -E 's#postgres(ql)?://[^ ]*#<redacted-url>#g'
```

Expect a ✓ for each `023-walkthrough.sql` statement. The migration only adds columns, so the live app is unaffected. The new code reads these columns, so this step comes before the merge, never after.

## 3. Upload the demo files

```bash
node scripts/uploadDemoFiles.mjs ~/path/to/demo-folder
```

Expect four ✓ lines and `All 4 demo files are in R2.`

## 4. Merge and push (the walkthrough is still off)

```bash
git checkout main && git pull && git merge --no-ff feature/onboarding-walkthrough -m "merge: onboarding walkthrough" && npm test && git push
```

Vercel deploys main. Check that the empty dashboard and ← Home look right on production.

## 5. Switch it on

In Vercel → the stiko project → Settings → Environment Variables (Production):
- `WALKTHROUGH` = `on`
- `HOWTO_VIDEO_URL` = the video link, if you have it

Then Deployments → the latest → Redeploy, untick "Use existing build cache". Environment changes only apply to a new deploy.

Sign up with a fresh email address and go through all nine steps on a laptop-size window. Check that the practice project is gone from the dashboard afterwards.

## Rollback

- **Turn the walkthrough off:** set `WALKTHROUGH` to anything but `on` (or delete it) and redeploy. People in the middle of it see their dashboard as normal. Leftover practice projects are removed by the nightly job within 7 days.
- **Remove the whole feature:** `git revert -m 1 <merge commit> && git push`. Migration 023 can stay. Its columns are unused without the code, and harmless.
