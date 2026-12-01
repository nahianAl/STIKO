import 'server-only';
import { v4 as uuidv4 } from 'uuid';
import { sql } from '@/lib/db';
import type { ClientReport } from '@/lib/clientReports';

/** Nobody needs more than this to diagnose a day; past it, reports are noise or abuse. */
const MAX_PER_USER_PER_DAY = 200;
const MAX_ANONYMOUS_PER_DAY = 500;
const RETENTION_DAYS = 90;

/** 42P01 undefined_table: migration 022 has not been applied yet. */
const isMissingTable = (err: unknown) => (err as { code?: string } | null)?.code === '42P01';

/**
 * Store reports, best effort: losing one must never surface to the person it is about. Every report
 * is also logged, so it reaches the Vercel logs even while the table does not exist.
 */
export async function storeClientReports(
  reports: ClientReport[],
  userId: string | null,
  userAgent: string | null
): Promise<void> {
  for (const r of reports) {
    console.warn('[client-report]', JSON.stringify({ kind: r.kind, userId, ...r.details }));
    try {
      const cap = userId ? MAX_PER_USER_PER_DAY : MAX_ANONYMOUS_PER_DAY;
      await sql`
        INSERT INTO client_reports (id, user_id, kind, details, user_agent)
        SELECT ${uuidv4()}, ${userId}::text, ${r.kind}::text, ${JSON.stringify(r.details)}::jsonb,
               ${(userAgent ?? '').slice(0, 300)}::text
        WHERE (
          SELECT COUNT(*) FROM client_reports
          WHERE user_id IS NOT DISTINCT FROM ${userId}::text
            AND created_at > now() - interval '1 day'
        ) < ${cap}::int
      `;
    } catch (err) {
      if (!isMissingTable(err)) console.error('[client-report] could not store', err);
    }
  }
}

/** For the nightly job. Returns how many rows went; 0 while the table does not exist. */
export async function pruneClientReports(): Promise<number> {
  try {
    const rows = await sql`
      DELETE FROM client_reports
      WHERE created_at < now() - ${`${RETENTION_DAYS} days`}::interval
      RETURNING id
    `;
    return rows.length;
  } catch (err) {
    if (isMissingTable(err)) return 0;
    throw err;
  }
}
