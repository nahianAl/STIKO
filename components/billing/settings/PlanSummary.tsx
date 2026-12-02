'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import Button from '@/components/ui/Button';
import type { UsagePayload } from '@/components/shell/UsageMeters';
import { openPortal, startCheckout, startSwitchToYearly } from '@/components/billing/checkout';
import { PRICE_DISPLAY, type BillingInterval, type BillingStatusPayload } from '@/lib/billing';
import {
  bannerFor,
  formatBillingDate,
  periodEnd,
  YEARLY_SAVING,
  type BillingBanner,
  type BillingOverview,
} from '@/lib/billingOverview';
import { formatAmount, intervalLabel } from '@/lib/payments';
import { formatBytes } from '@/lib/design';
import { PLANS } from '@/lib/plans';
import type { Go } from './api';

interface Props {
  status: BillingStatusPayload | null;
  usage: UsagePayload | null;
  usageFailed: boolean;
  overview: BillingOverview | null;
  busy: string | null;
  go: Go;
  onResume: () => void;
}

/** The Plan card: summary tiles, then the one banner for this account's state. */
export default function PlanSummary({ status, usage, usageFailed, overview, busy, go, onResume }: Props) {
  const sub = overview?.subscription ?? null;
  const planId = usage?.plan.id ?? status?.plan;
  const banner = bannerFor({
    action: status?.action,
    plan: planId,
    limitsEnforced: status?.limitsEnforced,
    subscription: sub,
  });
  const cadence = sub ? intervalLabel(sub.interval) : null;
  const end = periodEnd(sub);
  const upcoming = overview?.upcoming ?? null;

  return (
    <section className="rounded-panel bg-white px-6 py-[22px] shadow-stiko-panel">
      <h2 className="text-[17px] font-extrabold text-stiko-ink">Plan</h2>

      <div
        className={`mt-4 grid gap-px overflow-hidden rounded-[12px] border border-stiko-border bg-stiko-border ${
          sub ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 sm:grid-cols-2'
        }`}
      >
        <Tile label="Plan">
          <div className="flex flex-wrap items-baseline gap-x-1">
            <span className="text-[17px] font-bold text-stiko-ink">{planId ? PLANS[planId].label : '—'}</span>
            {cadence && <span className="text-[13px] text-stiko-muted">({cadence})</span>}
          </div>
          <Link
            href="/pricing"
            className="mt-1 inline-block text-[11px] font-extrabold uppercase tracking-label !text-stiko-primary hover:!text-stiko-primary-hover"
          >
            Compare plans
          </Link>
        </Tile>
        <Tile label="Usage">
          <UsageTile usage={usage} failed={usageFailed} />
        </Tile>
        {sub && (
          <>
            <Tile label={sub.cancelAtPeriodEnd ? 'Ends on' : 'Next billing date'}>
              <span className="text-[17px] font-bold text-stiko-ink">{end ? formatBillingDate(end) : '—'}</span>
            </Tile>
            <Tile label="Next invoice">
              <span className="text-[17px] font-bold text-stiko-ink">
                {sub.cancelAtPeriodEnd
                  ? 'None'
                  : upcoming
                    ? formatAmount(upcoming.amountCents, upcoming.currency)
                    : '—'}
              </span>
            </Tile>
          </>
        )}
      </div>

      {!sub && overview?.failed.includes('subscription') && (
        <p className="mt-3 text-[12px] text-stiko-muted">Couldn&apos;t load your subscription.</p>
      )}

      {banner && (
        <Banner kind={banner} status={status} end={end} busy={busy} go={go} onResume={onResume} />
      )}
    </section>
  );
}

function Tile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 bg-white px-4 py-[14px]">
      <div className="text-[10.5px] font-extrabold uppercase tracking-label text-stiko-muted">{label}</div>
      <div className="mt-[6px]">{children}</div>
    </div>
  );
}

function UsageTile({ usage, failed }: { usage: UsagePayload | null; failed: boolean }) {
  if (failed) return <p className="text-[12.5px] text-stiko-muted">Usage unavailable</p>;
  if (!usage) return <p className="text-[12.5px] text-stiko-faint">Loading…</p>;
  const cap = usage.plan.storageBytes;
  const used = usage.storage.totalBytes;
  const fraction = cap > 0 ? Math.min(1, used / cap) : 0;
  const count = usage.projects.count;
  const projects =
    usage.projects.max === null
      ? `${count} project${count === 1 ? '' : 's'}`
      : `${count} of ${usage.projects.max} projects`;
  return (
    <>
      <div className="text-[15px] font-bold text-stiko-ink">
        {formatBytes(used)}{' '}
        <span className="text-[12.5px] font-semibold text-stiko-muted">of {formatBytes(cap)}</span>
      </div>
      <div className="mt-2 h-[6px] overflow-hidden rounded-full bg-stiko-idle">
        <div
          className="h-full rounded-full"
          style={{ width: `${fraction * 100}%`, background: used > cap ? '#FF6B6B' : '#5B60FF' }}
        />
      </div>
      <div className="mt-2 text-[12px] text-stiko-secondary">{projects}</div>
    </>
  );
}

function Banner({
  kind,
  status,
  end,
  busy,
  go,
  onResume,
}: {
  kind: BillingBanner;
  status: BillingStatusPayload | null;
  end: string | null;
  busy: string | null;
  go: Go;
  onResume: () => void;
}) {
  const disabled = busy !== null;
  const prices = status?.prices ?? PRICE_DISPLAY;

  if (kind === 'granted') {
    return (
      <p className="mt-4 rounded-[12px] bg-stiko-tint px-4 py-3 text-[12.5px] font-semibold text-stiko-secondary">
        Standard, provided by Stiko. There&apos;s nothing to bill.
      </p>
    );
  }

  if (kind === 'past_due') {
    return (
      <BannerFrame
        tone="danger"
        title="Your last payment failed"
        body="Update your card to keep Standard. Stripe will try the charge again."
        action={
          <Button variant="danger" disabled={disabled} onClick={() => go('card', () => openPortal('card'))}>
            {busy === 'card' ? 'Opening…' : 'Update card'}
          </Button>
        }
      />
    );
  }

  if (kind === 'cancelling') {
    return (
      <BannerFrame
        tone="plain"
        title={end ? `Standard ends on ${formatBillingDate(end)}` : 'Standard is set to end'}
        body="After that you move to Free. Nothing is deleted."
        action={
          <Button disabled={disabled} onClick={onResume}>
            {busy === 'resume' ? 'Resuming…' : 'Resume Standard'}
          </Button>
        }
      />
    );
  }

  if (kind === 'switch_yearly') {
    return (
      <BannerFrame
        tone="accent"
        tag={`Save ${YEARLY_SAVING}`}
        title="Switch to yearly"
        body={`${prices.year.note}: ${prices.year.perMonth}/mo instead of ${prices.month.perMonth}. Stripe shows the prorated amount before anything changes.`}
        action={
          <Button disabled={disabled} onClick={() => go('yearly', () => startSwitchToYearly('settings'))}>
            {busy === 'yearly' ? 'Opening…' : 'Switch to yearly'}
          </Button>
        }
      />
    );
  }

  if (kind === 'upgrade') {
    return (
      <BannerFrame
        tone="accent"
        title="Upgrade to Standard"
        body={`${formatBytes(PLANS.standard.storageBytes)} storage, unlimited projects and packages.`}
        action={
          <div className="flex flex-wrap gap-2">
            {(['month', 'year'] as BillingInterval[]).map((interval) => (
              <Button
                key={interval}
                variant={interval === 'year' ? 'primary' : 'secondary'}
                disabled={disabled}
                onClick={() => go(interval, () => startCheckout(interval))}
              >
                {busy === interval
                  ? 'Opening…'
                  : `${interval === 'month' ? 'Monthly' : 'Yearly'} · ${prices[interval].perMonth}/mo`}
              </Button>
            ))}
          </div>
        }
      />
    );
  }

  const unreachable: never = kind;
  return unreachable;
}

function BannerFrame({
  tone,
  tag,
  title,
  body,
  action,
}: {
  tone: 'accent' | 'danger' | 'plain';
  tag?: string;
  title: string;
  body: string;
  action: ReactNode;
}) {
  const frame =
    tone === 'danger'
      ? 'border-stiko-chip-red bg-[#FFF5F5]'
      : tone === 'accent'
        ? 'border-stiko-card-line bg-stiko-tint'
        : 'border-stiko-divider bg-stiko-wash';
  return (
    <div className={`relative mt-5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[12px] border px-5 py-4 ${frame}`}>
      {tag && (
        <span className="absolute -top-[11px] right-6 rounded-[6px] bg-note-green-text px-2 py-[3px] text-[10.5px] font-extrabold uppercase tracking-label text-white">
          {tag}
        </span>
      )}
      <div className="min-w-0 flex-[1_1_14rem]">
        <div className={`text-[14.5px] font-extrabold ${tone === 'danger' ? 'text-[#B23A52]' : 'text-stiko-ink'}`}>
          {title}
        </div>
        <p className="mt-1 text-[12.5px] leading-[1.5] text-stiko-secondary">{body}</p>
      </div>
      <div className="max-w-full">{action}</div>
    </div>
  );
}
