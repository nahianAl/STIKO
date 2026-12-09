import 'server-only';
import { v4 as uuidv4 } from 'uuid';
import { sql } from '@/lib/db';
import { purgeProjects } from '@/lib/purge';
import {
  healedStep, WALKTHROUGH_PROJECT_NAME, type WalkthroughOutcome, type WalkthroughRow,
} from '@/lib/walkthrough/rules';

/**
 * A package created this recently is still being set up (the demo copy takes seconds; the route's
 * maxDuration is 30 s). `ensureDemoPackage` writes the package row before it claims step 4, so a
 * read never sees step 4 without a package that is published or still being set up. The window
 * covers the setup itself, not the claim: healing leaves step 4 alone while the copy runs, or a
 * second request could re-claim step 3 and tear down the first request's package mid-copy.
 */
const PACKAGE_SETUP_WINDOW = '2 minutes';

/**
 * The account's walkthrough. A saved step whose project or package has gone (trashed, or purged by
 * the nightly job) is healed back to the step that recreates it, and saved that way.
 * `portalId` is the walkthrough project's package once its submission is published.
 */
export async function readWalkthrough(userId: string): Promise<WalkthroughRow | null> {
  const rows = await sql`
    SELECT u.walkthrough_status AS status,
           u.walkthrough_step AS step,
           u.walkthrough_started_at AS "startedAt",
           u.walkthrough_project_id AS "projectId",
           (p.id IS NOT NULL AND p.deleted_at IS NULL) AS "projectLive",
           (SELECT po.id
              FROM portals po
              JOIN versions v ON v.portal_id = po.id AND v.published_at IS NOT NULL
             WHERE po.project_id = p.id AND po.deleted_at IS NULL
             ORDER BY po.created_at ASC
             LIMIT 1) AS "portalId",
           EXISTS (SELECT 1 FROM portals pp
                    WHERE pp.project_id = p.id AND pp.deleted_at IS NULL
                      AND pp.created_at > now() - ${PACKAGE_SETUP_WINDOW}::interval) AS "packagePending"
    FROM users u
    LEFT JOIN projects p ON p.id = u.walkthrough_project_id
    WHERE u.id = ${userId}
  `;
  const r = rows[0];
  if (!r) return null;
  const projectLive = Boolean(r.projectLive);
  const step = r.step === null ? null : Number(r.step);
  const healed = r.status === 'active'
    ? healedStep(step, { projectLive, packageLive: r.portalId !== null || Boolean(r.packagePending) })
    : step;
  if (healed !== step) {
    await sql`
      UPDATE users SET walkthrough_step = ${healed}
      WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_step = ${step}
    `;
  }
  return {
    status: r.status,
    step: healed,
    startedAt: r.startedAt,
    projectId: projectLive ? r.projectId : null,
    portalId: projectLive ? r.portalId : null,
  };
}

/** /welcome `full` submission: offer the walkthrough, once. Never resets an account that had it. */
export async function markWalkthroughEligible(userId: string): Promise<void> {
  await sql`
    UPDATE users SET walkthrough_status = 'active', walkthrough_step = 1
    WHERE id = ${userId} AND walkthrough_status IS NULL
  `;
}

/** Projects the account owns, not counting walkthrough projects. */
export async function ownedProjectCount(userId: string, opts: { includeTrashed: boolean }): Promise<number> {
  const rows = opts.includeTrashed
    ? await sql`
        SELECT COUNT(*)::int AS n FROM projects WHERE owner_id = ${userId} AND NOT is_walkthrough
      `
    : await sql`
        SELECT COUNT(*)::int AS n FROM projects
        WHERE owner_id = ${userId} AND NOT is_walkthrough AND deleted_at IS NULL
      `;
  return Number(rows[0]?.n ?? 0);
}

/** The first automatic display. True only for the call that stamped it (it fires the event). */
export async function stampStarted(userId: string): Promise<boolean> {
  const rows = await sql`
    UPDATE users SET walkthrough_started_at = now()
    WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_started_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

/** An eligible account that already owns a project: quietly never shown (no analytics event). */
export async function retireWalkthrough(userId: string): Promise<void> {
  await sql`
    UPDATE users
    SET walkthrough_status = 'skipped', walkthrough_step = NULL, walkthrough_ended_at = now()
    WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_started_at IS NULL
  `;
}

async function walkthroughProjectIds(userId: string): Promise<string[]> {
  const rows = await sql`SELECT id FROM projects WHERE owner_id = ${userId} AND is_walkthrough`;
  return rows.map((r) => r.id as string);
}

/** Help → Replay: clears any earlier practice project, then starts again at step 1. */
export async function restartWalkthrough(userId: string): Promise<void> {
  try {
    await purgeProjects(await walkthroughProjectIds(userId));
  } catch (err) {
    console.error('[walkthrough] purge before replay failed; the nightly job will retry', err);
  }
  await sql`
    UPDATE users
    SET walkthrough_status = 'active', walkthrough_step = 1, walkthrough_project_id = NULL,
        walkthrough_started_at = now(), walkthrough_ended_at = NULL
    WHERE id = ${userId}
  `;
}

/** Moves the account from `from` to `to`, only if it is still on `from`. Two tabs cannot both win. */
export async function advanceStep(userId: string, from: number, to: number): Promise<boolean> {
  const rows = await sql`
    UPDATE users SET walkthrough_step = ${to}
    WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_step = ${from}
    RETURNING id
  `;
  return rows.length > 0;
}

/**
 * Moves step 1 to step 2 with a live walkthrough project behind it, creating the project if the
 * account has none. True only if this call won the step. No plan check and no company gate: the
 * project is exempt from every limit because nothing but the demo can go into it.
 *
 * The step and the project id land in one UPDATE. `readWalkthrough` heals an active step 2 with no
 * live project back to 1, so a step claimed before the project is linked can be undone by a read in
 * the gap (a double click, a second tab), and the second request would then make a second project.
 * A call that loses the step removes the project it just made.
 */
export async function claimWalkthroughProject(userId: string): Promise<boolean> {
  const existing = await sql`
    SELECT p.id FROM users u JOIN projects p ON p.id = u.walkthrough_project_id
    WHERE u.id = ${userId} AND p.deleted_at IS NULL
  `;
  // That project already is the proof that the work began.
  if (existing[0]) return advanceStep(userId, 1, 2);

  const id = uuidv4();
  await sql`
    INSERT INTO projects (id, owner_id, name, is_walkthrough)
    VALUES (${id}, ${userId}, ${WALKTHROUGH_PROJECT_NAME}, TRUE)
  `;
  // The project is empty and nothing references it, so a plain delete removes it. If the delete
  // fails the project keeps `is_walkthrough` and the nightly job removes it.
  const removeUnused = async () => {
    try {
      await sql`DELETE FROM projects WHERE id = ${id}`;
    } catch (cleanupErr) {
      console.error('[walkthrough] could not remove an unused practice project; the nightly job will', cleanupErr);
    }
  };
  let won: boolean;
  try {
    const rows = await sql`
      UPDATE users SET walkthrough_step = 2, walkthrough_project_id = ${id}
      WHERE id = ${userId} AND walkthrough_status = 'active' AND walkthrough_step = 1
      RETURNING id
    `;
    won = rows.length > 0;
  } catch (err) {
    await removeUnused();
    throw err;
  }
  if (!won) await removeUnused();
  return won;
}

/**
 * Ends an active run and purges every walkthrough project the account owns. True only if this call
 * ended it (it fires the event). The purge is attempted on every call, so a retry still cleans up;
 * if it fails, the project keeps its flag and the nightly job removes it within 7 days.
 */
export async function endWalkthrough(userId: string, outcome: WalkthroughOutcome): Promise<boolean> {
  const rows = await sql`
    UPDATE users
    SET walkthrough_status = ${outcome}, walkthrough_step = NULL, walkthrough_project_id = NULL,
        walkthrough_ended_at = now()
    WHERE id = ${userId} AND walkthrough_status = 'active'
    RETURNING id
  `;
  try {
    await purgeProjects(await walkthroughProjectIds(userId));
  } catch (err) {
    console.error('[walkthrough] purge failed; the nightly job will retry', err);
  }
  return rows.length > 0;
}
