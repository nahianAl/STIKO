import type { SubscriptionFacts } from '@/lib/billing';
import type { BillingOverview, CancelRequest, InvoicePage } from '@/lib/billingOverview';

/**
 * Starts an action that may leave the page (a Stripe screen). The page holds
 * the busy state: `key` names the button showing "Opening…".
 */
export type Go = (key: string, fn: () => Promise<void>) => void;

async function readJson<T>(res: Response): Promise<T> {
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data as { error?: unknown }).error;
    throw new Error(typeof message === 'string' ? message : 'Something went wrong.');
  }
  return data as T;
}

export async function fetchOverview(): Promise<BillingOverview> {
  return readJson<BillingOverview>(await fetch('/api/billing/overview', { cache: 'no-store' }));
}

export async function fetchInvoicePage(after: string): Promise<InvoicePage> {
  return readJson<InvoicePage>(
    await fetch(`/api/billing/invoices?after=${encodeURIComponent(after)}`, { cache: 'no-store' })
  );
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
