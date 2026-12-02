'use client';

import type { ReactNode } from 'react';
import Button from '@/components/ui/Button';
import { openPortal } from '@/components/billing/checkout';
import type { BillingOverview } from '@/lib/billingOverview';
import type { Go } from './api';

/** The card on file and the billing details. Buttons only when billing is on (canManage). */
export default function PaymentMethodCard({
  overview,
  canManage,
  busy,
  go,
}: {
  overview: BillingOverview;
  canManage: boolean;
  busy: string | null;
  go: Go;
}) {
  const { card, details } = overview;
  const failed = overview.failed.includes('card');
  const disabled = busy !== null;

  return (
    <section className="rounded-panel bg-white px-6 py-[22px] shadow-stiko-panel">
      <h2 className="text-[17px] font-extrabold text-stiko-ink">Payment method</h2>
      <div className="mt-4 divide-y divide-stiko-border rounded-[12px] border border-stiko-border">
        <Row
          label="Card"
          action={
            canManage ? (
              <Button variant="secondary" size="sm" disabled={disabled} onClick={() => go('card', () => openPortal('card'))}>
                {busy === 'card' ? 'Opening…' : 'Update card'}
              </Button>
            ) : null
          }
        >
          {card ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[14px] font-semibold text-stiko-ink">{card.label}</span>
              {card.expires && <span className="text-[12.5px] text-stiko-muted">Expires {card.expires}</span>}
              <span className="rounded-chip bg-note-green px-[7px] py-[2px] text-[10px] font-extrabold uppercase tracking-label text-note-green-text">
                Default
              </span>
            </div>
          ) : (
            <span className="text-[13px] text-stiko-muted">{failed ? "Couldn't load your card." : 'No card on file'}</span>
          )}
        </Row>
        <Row
          label="Billing details"
          action={
            canManage ? (
              <Button variant="ghost" size="sm" disabled={disabled} onClick={() => go('details', () => openPortal('details'))}>
                {busy === 'details' ? 'Opening…' : 'Edit details'}
              </Button>
            ) : null
          }
        >
          {details ? (
            <div className="min-w-0">
              <div className="truncate text-[14px] font-semibold text-stiko-ink">{details.name ?? '—'}</div>
              {details.email && <div className="truncate text-[12.5px] text-stiko-muted">{details.email}</div>}
            </div>
          ) : (
            <span className="text-[13px] text-stiko-muted">
              {failed ? "Couldn't load your billing details." : '—'}
            </span>
          )}
        </Row>
      </div>
    </section>
  );
}

function Row({ label, action, children }: { label: string; action: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-[14px]">
      <div className="w-[120px] shrink-0 text-[10.5px] font-extrabold uppercase tracking-label text-stiko-muted">
        {label}
      </div>
      <div className="min-w-[12rem] flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
