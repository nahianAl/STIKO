'use client';

import { useCallback, useState } from 'react';
import Button from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { DangerCard } from '@/components/settings/SettingsShell';
import type { UsagePayload } from '@/components/shell/UsageMeters';
import {
  CANCEL_COMMENT_MAX,
  CANCEL_REASONS,
  formatBillingDate,
  freeLimitWarning,
  type CancelFeedback,
} from '@/lib/billingOverview';
import { cancelSubscription } from './api';

/** The Cancel subscription row and its confirm dialog. Ends Standard at the end of the paid period. */
export default function CancelSubscription({
  periodEnd,
  usage,
  onCancelled,
}: {
  periodEnd: string | null;
  usage: UsagePayload | null;
  onCancelled: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<CancelFeedback | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const date = periodEnd ? formatBillingDate(periodEnd) : null;
  const until = date ? `until ${date}` : "until the end of the period you've paid for";
  const warning = usage
    ? freeLimitWarning({ projects: usage.projects.count, bytes: usage.storage.totalBytes })
    : null;

  // Stable between keystrokes, so Modal's keyboard listener isn't torn down on each one.
  const close = useCallback(() => {
    if (!busy) setOpen(false);
  }, [busy]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelSubscription({ feedback: feedback ?? undefined, comment: comment.trim() || undefined });
      setOpen(false);
      onCancelled();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DangerCard
        rows={[
          {
            title: 'Cancel subscription',
            description: `You'll keep Standard ${until}, then move to Free.`,
            actionLabel: 'Cancel subscription',
            onAction: () => {
              setError(null);
              setOpen(true);
            },
          },
        ]}
      />
      <Modal
        isOpen={open}
        onClose={close}
        title="Cancel Standard?"
        subtitle={`You keep Standard ${until}. Nothing is deleted.`}
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy} autoFocus>
              Keep Standard
            </Button>
            <Button variant="danger" onClick={submit} disabled={busy}>
              {busy ? 'Cancelling…' : 'Cancel subscription'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {warning && (
            <p className="rounded-[10px] bg-note-yellow px-3 py-[10px] text-[12.5px] leading-[1.5] text-note-yellow-text">
              {warning}
            </p>
          )}
          <fieldset>
            <legend className="mb-1 text-[12.5px] font-bold text-stiko-ink">
              Why are you cancelling? <span className="font-normal text-stiko-muted">Optional</span>
            </legend>
            {CANCEL_REASONS.map((reason) => (
              <label
                key={reason.value}
                className="flex cursor-pointer items-center gap-2 py-[5px] text-[13px] text-stiko-secondary"
              >
                <input
                  type="radio"
                  name="cancel-reason"
                  value={reason.value}
                  checked={feedback === reason.value}
                  onChange={() => setFeedback(reason.value)}
                  className="accent-stiko-primary"
                />
                {reason.label}
              </label>
            ))}
          </fieldset>
          <label className="block">
            <span className="mb-1 block text-[12.5px] font-bold text-stiko-ink">
              Anything else? <span className="font-normal text-stiko-muted">Optional</span>
            </span>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={CANCEL_COMMENT_MAX}
              rows={3}
              className="w-full resize-none rounded-[10px] border border-stiko-divider px-3 py-2 text-[13px] text-stiko-ink outline-none focus:border-stiko-primary"
            />
          </label>
          {error && (
            <p role="alert" className="text-[12px] text-red-600">
              {error}
            </p>
          )}
        </div>
      </Modal>
    </>
  );
}
