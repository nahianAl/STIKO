'use client';

import { useEffect, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import {
  formatBillingDate,
  standardLabel,
  type BillingOverview,
  type InvoiceRow,
  type InvoiceStatus,
} from '@/lib/billingOverview';
import { formatAmount } from '@/lib/payments';
import { fetchInvoicePage } from './api';

const CHIPS: Record<InvoiceStatus | 'upcoming', { label: string; className: string }> = {
  upcoming: { label: 'Upcoming', className: 'bg-stiko-tint text-stiko-primary' },
  paid: { label: 'Paid', className: 'bg-note-green text-note-green-text' },
  due: { label: 'Due', className: 'bg-note-red text-note-red-text' },
  void: { label: 'Void', className: 'bg-stiko-idle text-stiko-secondary' },
  unpaid: { label: 'Unpaid', className: 'bg-note-red text-note-red-text' },
};

/** Desktop columns; on a phone each row wraps instead. */
const GRID = 'md:grid md:grid-cols-[112px_minmax(0,1fr)_96px_96px_40px] md:items-center md:gap-3';

/** Invoices, newest first, with the upcoming charge on top and Show more for older pages. */
export default function BillingHistory({ overview }: { overview: BillingOverview }) {
  const [source, setSource] = useState(overview);
  const [rows, setRows] = useState<InvoiceRow[]>(overview.invoices);
  const [cursor, setCursor] = useState<string | null>(overview.nextCursor);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Tracks the newest overview so an in-flight Show more can tell it went stale.
  const latest = useRef(overview);
  useEffect(() => {
    latest.current = overview;
  }, [overview]);

  // A fresh overview (after Cancel or Resume) starts the list again. Adjusted
  // during render, React's pattern for state that follows a prop.
  if (source !== overview) {
    setSource(overview);
    setRows(overview.invoices);
    setCursor(overview.nextCursor);
    setLoading(false);
    setError(null);
  }

  const more = async () => {
    if (!cursor) return;
    const requestedFor = overview;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchInvoicePage(cursor);
      // A newer overview arrived while this page loaded; its list must not get
      // the old page, and its loading flag was already reset by the render.
      if (latest.current !== requestedFor) return;
      setRows((current) => [...current, ...page.invoices]);
      setCursor(page.nextCursor);
      setLoading(false);
    } catch {
      if (latest.current !== requestedFor) return;
      setError("Couldn't load more invoices. Try again.");
      setLoading(false);
    }
  };

  const failed = overview.failed.includes('invoices');
  const upcoming = overview.upcoming;
  const empty = rows.length === 0 && !upcoming;

  return (
    <section className="rounded-panel bg-white px-6 py-[22px] shadow-stiko-panel">
      <h2 className="text-[17px] font-extrabold text-stiko-ink">Billing history</h2>

      {failed ? (
        <p className="mt-3 text-[12.5px] text-stiko-muted">Couldn&apos;t load your invoices.</p>
      ) : empty ? (
        <p className="mt-3 text-[12.5px] text-stiko-muted">No invoices yet.</p>
      ) : (
        <div className="mt-4" role="table" aria-label="Billing history">
          <div
            role="row"
            className={`hidden border-b border-stiko-border px-2 pb-2 text-[10.5px] font-extrabold uppercase tracking-label text-stiko-muted ${GRID}`}
          >
            <span role="columnheader">Date</span>
            <span role="columnheader">Description</span>
            <span role="columnheader">Status</span>
            <span role="columnheader" className="text-right">
              Amount
            </span>
            <span role="columnheader">
              <span className="sr-only">Download</span>
            </span>
          </div>
          {upcoming && (
            <Line
              date={upcoming.date}
              description={standardLabel(overview.subscription?.interval)}
              chip="upcoming"
              amount={formatAmount(upcoming.amountCents, upcoming.currency)}
            />
          )}
          {rows.map((row) => (
            <Line
              key={row.id}
              date={row.date}
              description={row.description}
              transactionId={row.transactionId}
              chip={row.status}
              amount={formatAmount(row.amountCents, row.currency)}
              pdfUrl={row.pdfUrl}
              payUrl={row.payUrl}
            />
          ))}
        </div>
      )}

      {!failed && cursor && (
        <div className="mt-3">
          <Button variant="ghost" size="sm" disabled={loading} onClick={more}>
            {loading ? 'Loading…' : 'Show more'}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-red-600">
          {error}
        </p>
      )}
    </section>
  );
}

function Line({
  date,
  description,
  transactionId,
  chip,
  amount,
  pdfUrl,
  payUrl,
}: {
  date: string;
  description: string;
  transactionId?: string | null;
  chip: InvoiceStatus | 'upcoming';
  amount: string;
  pdfUrl?: string | null;
  payUrl?: string | null;
}) {
  const status = CHIPS[chip];
  const day = formatBillingDate(date);
  return (
    <div
      role="row"
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-stiko-border px-2 py-3 last:border-b-0 ${GRID}`}
    >
      <span role="cell" className="text-[13px] text-stiko-secondary">
        {day}
      </span>
      <span role="cell" className="min-w-0 basis-full md:basis-auto">
        <span className="block truncate text-[13px] font-semibold text-stiko-ink">{description}</span>
        {transactionId && <span className="block font-mono text-[10.5px] text-stiko-faint">{transactionId}</span>}
      </span>
      <span role="cell" className="flex items-center gap-2">
        <span className={`rounded-chip px-[8px] py-[3px] text-[11px] font-bold ${status.className}`}>{status.label}</span>
        {payUrl && (
          <a href={payUrl} target="_blank" rel="noopener noreferrer" className="text-[12px] font-bold !text-stiko-primary">
            Pay
          </a>
        )}
      </span>
      <span role="cell" className="ml-auto text-right text-[13px] font-semibold text-stiko-ink md:ml-0">
        {amount}
      </span>
      <span role="cell" className="flex justify-end">
        {pdfUrl && (
          <a
            href={pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Download the ${day} invoice`}
            title="Download PDF"
            className="rounded-lg p-1 text-stiko-muted transition hover:bg-stiko-app hover:text-stiko-ink"
          >
            <svg
              className="h-[18px] w-[18px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" />
            </svg>
          </a>
        )}
      </span>
    </div>
  );
}
