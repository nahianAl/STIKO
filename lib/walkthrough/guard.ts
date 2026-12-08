import 'server-only';
import { NextResponse } from 'next/server';
import { sql } from '@/lib/db';

/**
 * The practice project holds the server's demo copy and nothing else (walkthrough spec, "The
 * walkthrough project"). That is what makes leaving it out of the Free limits safe: no upload, new
 * package, new submission or move can put uncounted bytes in it, or carry them out of it.
 * Comment attachments are allowed, because step 5 needs one.
 */
export const WALKTHROUGH_PROJECT_CODE = 'walkthrough_project';

export async function isWalkthroughProject(projectId: string): Promise<boolean> {
  const rows = await sql`SELECT is_walkthrough FROM projects WHERE id = ${projectId}`;
  return rows[0]?.is_walkthrough === true;
}

export async function isWalkthroughPackage(portalId: string): Promise<boolean> {
  const rows = await sql`
    SELECT pr.is_walkthrough FROM portals po JOIN projects pr ON pr.id = po.project_id
    WHERE po.id = ${portalId}
  `;
  return rows[0]?.is_walkthrough === true;
}

export function walkthroughProjectResponse(): NextResponse {
  return NextResponse.json(
    { error: 'The practice project only holds the demo files.', code: WALKTHROUGH_PROJECT_CODE },
    { status: 409 },
  );
}
