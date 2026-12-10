import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { auth } from '@/lib/auth';
import { getPackageAccess } from '@/lib/access';
import { authProvider } from '@/lib/authProvider';
import { MAX_SUGGESTIONS, companyDomain, suggestPatterns } from '@/lib/peopleSuggest';

/**
 * People the caller could invite without retyping an address. Three sources,
 * chosen by the product owner on 2026-12-09, and nothing else — this must never
 * become a way to browse Stiko's users:
 *
 * 1. Connections: everyone on a package the caller can open (people whose name
 *    and email the caller already sees on that package's roster), and the owner
 *    and members of projects the caller is themselves the owner or a member of.
 *    On a project where the caller is only a guest, the owner and coordinators
 *    are NOT suggested: a guest sees their names but not their emails.
 * 2. Anyone the caller has invited by email, whether or not they ever signed up.
 *    The caller typed those addresses themselves.
 * 3. Colleagues: users whose address is on the caller's own work domain. Never
 *    for free mail (companyDomain() returns null for gmail.com and the like),
 *    and only under WorkOS, whose sign-in requires the caller to have proved
 *    they own their address (an emailed code, or an invitation to it). Under the
 *    NextAuth rollback anyone could sign up as name@yourcompany.com and read
 *    the company's addresses, so this source is off there.
 *
 * `portalId` is optional. With it — the Share dialog — the caller must be able
 * to invite to that package, and people who can already open it are left out.
 * Without it — Add people across several packages, the New package page — there
 * is no package to check, and every source above is already the caller's own.
 */
export async function GET(request: NextRequest) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const portalId = request.nextUrl.searchParams.get('portalId') || null;
  if (portalId) {
    const access = await getPackageAccess(userId, portalId);
    if (!access?.canManagePeople) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }

  const patterns = suggestPatterns(request.nextUrl.searchParams.get('q') ?? '');
  // The answer carries email addresses, so no cache may keep it.
  const noStore = { headers: { 'Cache-Control': 'no-store' } };
  if (!patterns) return NextResponse.json([], noStore);

  const domain = authProvider() === 'workos' ? companyDomain(session.user.email) : null;

  // `visible` is visiblePackageIds() from lib/access.ts written as a CTE, so
  // the whole answer is one round trip. If that function's rule changes, this
  // must change with it. `is_member` marks the projects the caller belongs to
  // as owner or member; only there are the owner and members suggested, since
  // a guest on one package sees their names but not their emails.
  //
  // `already` is everyone who can open the target package today: suggesting
  // them would only produce a redundant invitation. With no portalId every
  // branch compares against NULL and it is empty.
  //
  // `candidates` is lower-cased addresses from the three sources; `matched`
  // puts a name to each one that belongs to an account. An invitee who never
  // signed up has none, and is suggested by address alone.
  const rows = await sql`
    WITH visible AS (
      SELECT DISTINCT po.id AS portal_id, po.project_id, pr.owner_id,
             (pr.owner_id = ${userId} OR pm.user_id IS NOT NULL) AS is_member
      FROM portals po
      JOIN projects pr ON pr.id = po.project_id
      LEFT JOIN project_members pm
        ON pm.project_id = pr.id AND pm.user_id = ${userId}
      LEFT JOIN participants pa
        ON pa.portal_id = po.id AND pa.user_id = ${userId}
      WHERE po.deleted_at IS NULL
        AND pr.deleted_at IS NULL
        AND (pr.owner_id = ${userId} OR pm.user_id IS NOT NULL OR pa.user_id IS NOT NULL)
    ),
    connections AS (
      SELECT pa.user_id FROM participants pa JOIN visible v ON v.portal_id = pa.portal_id
      UNION
      SELECT v.owner_id FROM visible v WHERE v.is_member
      UNION
      SELECT pm.user_id
      FROM project_members pm JOIN visible v ON v.project_id = pm.project_id
      WHERE v.is_member
    ),
    already AS (
      SELECT pa.user_id FROM participants pa WHERE pa.portal_id = ${portalId}
      UNION
      SELECT pr.owner_id
      FROM portals po JOIN projects pr ON pr.id = po.project_id
      WHERE po.id = ${portalId}
      UNION
      SELECT pm.user_id
      FROM portals po JOIN project_members pm ON pm.project_id = po.project_id
      WHERE po.id = ${portalId}
    ),
    candidates AS (
      SELECT lower(u.email) AS email
      FROM users u
      WHERE u.id IN (SELECT user_id FROM connections WHERE user_id IS NOT NULL)
      UNION
      SELECT lower(t.email)
      FROM invite_tokens t
      WHERE t.invited_by = ${userId} AND t.email IS NOT NULL
      UNION
      SELECT lower(u.email)
      FROM users u
      WHERE ${domain}::text IS NOT NULL
        AND lower(split_part(u.email, '@', 2)) = ${domain}::text
    ),
    matched AS (
      SELECT DISTINCT ON (c.email) c.email, u.id AS user_id, u.name, u.company
      FROM candidates c
      LEFT JOIN users u ON lower(u.email) = c.email
      ORDER BY c.email, u.created_at
    )
    SELECT m.name, m.email, m.company
    FROM matched m
    WHERE (
        m.user_id IS NULL
        OR (
          m.user_id <> ${userId}
          AND m.user_id NOT IN (SELECT user_id FROM already WHERE user_id IS NOT NULL)
        )
      )
      AND (
        m.email ILIKE ${patterns.prefix}
        OR m.name ILIKE ${patterns.prefix}
        OR m.name ILIKE ${patterns.word}
      )
    ORDER BY m.name NULLS LAST, m.email
    LIMIT ${MAX_SUGGESTIONS}
  `;

  // An allowlist of fields, and no user ids: the field only needs something to
  // show and an address to fill in.
  return NextResponse.json(
    rows.map((r) => ({
      name: (r.name as string | null) ?? null,
      email: r.email as string,
      company: (r.company as string | null) ?? null,
    })),
    noStore
  );
}
