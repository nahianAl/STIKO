import type { SubscriptionFacts } from '@/lib/billing';
import type { BillingOverview, CancelRequest, InvoicePage } from '@/lib/billingOverview';

/**
 * Starts an action that may leave the page (a Stripe screen). The page holds
 * the busy state: `key` names the button showing "Opening…".
 */
export type Go = (key: string, fn: () => Promise<void>) => void;

/**
 * The parsed body of a successful billing call. Throws on anything else,
 * including a 200 that is not JSON (an expired session follows the redirect to
 * the login page's HTML), so callers never see a half-shaped object.
 */
async function readJson<T>(res: Response): Promise<T> {
  const data: unknown = await res.json().catch(() => null);
  const body = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
  if (!body || !res.ok) {
    const message = body?.error;
    throw new Error(typeof message === 'string' && message ? message : 'Something went wrong.');
  }
  return body as T;
}

export async function fetchOverview(): Promise<BillingOverview> {
  const data = await readJson<Partial<BillingOverview>>(await fetch('/api/billing/overview', { cache: 'no-store' }));
  if (!Array.isArray(data.failed) || !Array.isArray(data.invoices) || typeof data.customer !== 'boolean') {
    throw new Error('Something went wrong.');
  }
  return data as BillingOverview;
}

export async function fetchInvoicePage(after: string): Promise<InvoicePage> {
  const data = await readJson<Partial<InvoicePage>>(
    await fetch(`/api/billing/invoices?after=${encodeURIComponent(after)}`, { cache: 'no-store' })
  );
  if (!Array.isArray(data.invoices)) throw new Error('Something went wrong.');
  return data as InvoicePage;
}

async function post(endpoint: string, body?: object): Promise<{ subscription: SubscriptionFacts }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return readJson(res);
}

export function cancelSubscription(request: CancelRequest): Promise<{ subscription: SubscriptionFacts }> {
  return post('/api/billing/cancel', request);
}

export function resumeSubscription(): Promise<{ subscription: SubscriptionFacts }> {
  return post('/api/billing/resume');
}
