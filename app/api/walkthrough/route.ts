import { auth } from '@/lib/auth';
import { respondWith, unauthorized } from '@/lib/walkthrough/respond';

export const dynamic = 'force-dynamic';

/** GET: the account's walkthrough, healed (spec §2). With the switch off: `enabled: false`. */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  return respondWith(session.user.id);
}
