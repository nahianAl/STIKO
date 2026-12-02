'use client';

import React, { useState } from 'react';
import type { BillingStatusPayload } from '@/lib/billing';
import { startCheckout, useResetOnPageShow } from '@/components/billing/checkout';
import { formatBytes } from '@/lib/design';
import { PLANS } from '@/lib/plans';

// The payload now lives in lib/billing.ts; re-exported so AvatarMenu's import keeps working.
export type { BillingStatusPayload } from '@/lib/billing';

/**
 * Upgrade in the account menu. Managing a subscription (card, invoices,
 * cancel) lives in Settings → Plan & billing, which the menu links to just below.
 */
export default function BillingActions({ status }: { status: BillingStatusPayload | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Back from Stripe restores the page mid-"Opening…".
  useResetOnPageShow(() => setBusy(null));

  if (!status || status.action !== 'upgrade') return null;

  async function go(key: string, run: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await run();
      // Leave the spinner on: the page is navigating away.
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setBusy(null);
    }
  }

  const prices = status.prices;
  return (
    <div className="border-t border-stiko-border px-4 py-3">
      <div className="text-[12.5px] font-bold text-stiko-ink">Upgrade to Standard</div>
      <div className="mb-[10px] text-[11.5px] text-stiko-muted">{formatBytes(PLANS.standard.storageBytes)} storage, unlimited projects and packages</div>
      <div className="grid grid-cols-2 gap-2">
        {(['month', 'year'] as const).map((interval) => (
          <button
            key={interval}
            disabled={busy !== null}
            onClick={() => go(interval, () => startCheckout(interval))}
            className="rounded-[10px] border border-stiko-border px-3 py-[9px] text-left transition hover:border-stiko-primary hover:bg-stiko-tint disabled:opacity-60"
          >
            <div className="text-[10px] font-extrabold uppercase tracking-label text-stiko-primary">
              {interval === 'month' ? 'Monthly' : 'Yearly'}
            </div>
            <div className="text-[14px] font-bold text-stiko-ink">
              {busy === interval ? 'Opening…' : `${prices?.[interval].perMonth ?? ''}/mo`}
            </div>
            <div className="text-[10.5px] text-stiko-muted">{prices?.[interval].note}</div>
          </button>
        ))}
      </div>
      {error && <ErrorLine text={error} />}
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  return <div className="px-1 pt-2 text-[11.5px] text-red-600">{text}</div>;
}
