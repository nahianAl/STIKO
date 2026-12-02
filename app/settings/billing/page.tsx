'use client';

import { useCallback, useEffect, useState } from 'react';
import { SettingsShell } from '@/components/settings/SettingsShell';
import { ACCOUNT_RAIL } from '@/components/settings/accountRail';
import type { UsagePayload } from '@/components/shell/UsageMeters';
import { useResetOnPageShow } from '@/components/billing/checkout';
import PlanSummary from '@/components/billing/settings/PlanSummary';
import PaymentMethodCard from '@/components/billing/settings/PaymentMethodCard';
import BillingHistory from '@/components/billing/settings/BillingHistory';
import CancelSubscription from '@/components/billing/settings/CancelSubscription';
import { fetchOverview, resumeSubscription } from '@/components/billing/settings/api';
import { periodEnd, updatedNotice, type BillingOverview } from '@/lib/billingOverview';
import type { BillingStatusPayload } from '@/lib/billing';

function okJson(res: Response) {
  return res.ok ? res.json() : Promise.reject(new Error(String(res.status)));
}

/**
 * Settings → Plan & billing: plan tiles and banner, card on file, invoice
 * history and Cancel. Buttons come from /api/billing/status (`action`), so the
 * BILLING_ENABLED kill switch leaves this page read-only.
 */
export default function BillingSettings() {
  const [status, setStatus] = useState<BillingStatusPayload | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [usage, setUsage] = useState<UsagePayload | null>(null);
  const [usageFailed, setUsageFailed] = useState(false);
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [overviewFailed, setOverviewFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Back from Stripe restores the page mid-"Opening…".
  useResetOnPageShow(() => setBusy(null));

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await fetchOverview());
      setOverviewFailed(false);
    } catch {
      setOverviewFailed(true);
    }
  }, []);

  useEffect(() => {
    // A failed status call is billing "off" as far as this page goes: no buttons.
    fetch('/api/billing/status')
      .then(okJson)
      .then(setStatus)
      .catch(() => {
        setStatus({ action: 'none' });
        setStatusFailed(true);
      });
    fetch('/api/me/usage')
      .then(okJson)
      .then(setUsage)
      .catch(() => setUsageFailed(true));
    void loadOverview();

    // Back from a Stripe screen: say what changed once, then drop the query.
    const message = updatedNotice(new URLSearchParams(window.location.search).get('updated'));
    if (message) {
      setNotice(message);
      window.history.replaceState(window.history.state, '', window.location.pathname);
    }
  }, [loadOverview]);

  /** For actions that leave the page: the busy state stays on while it navigates. */
  const go = (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    fn().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setBusy(null);
    });
  };

  const resume = () => {
    setBusy('resume');
    setError(null);
    setNotice(null);
    resumeSubscription()
      .then(() => loadOverview())
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Something went wrong.'))
      .finally(() => setBusy(null));
  };

  const canManage = status?.action === 'manage';
  const sub = overview?.subscription ?? null;

  return (
    <SettingsShell
      crumbs={[{ label: 'Settings' }, { label: 'Account' }]}
      railLabel="Account"
      items={ACCOUNT_RAIL}
      active="billing"
    >
      {notice && (
        <p
          role="status"
          className="rounded-[12px] bg-note-green px-4 py-[10px] text-[12.5px] font-semibold text-note-green-text"
        >
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-[12px] bg-[#FFF5F5] px-4 py-[10px] text-[12.5px] font-semibold text-[#B23A52]">
          {error}
        </p>
      )}

      <PlanSummary
        status={status}
        usage={usage}
        usageFailed={usageFailed}
        overview={overview}
        busy={busy}
        go={go}
        onResume={resume}
      />

      {(statusFailed || overviewFailed) && (
        <p className="px-1 text-[12px] text-stiko-muted">
          Billing details are unavailable right now. Try again in a moment.
        </p>
      )}

      {overview?.customer && sub && (
        <PaymentMethodCard overview={overview} canManage={canManage} busy={busy} go={go} />
      )}
      {overview?.customer && <BillingHistory overview={overview} />}
      {canManage && sub && !sub.cancelAtPeriodEnd && (
        <CancelSubscription periodEnd={periodEnd(sub)} usage={usage} onCancelled={() => void loadOverview()} />
      )}
    </SettingsShell>
  );
}
