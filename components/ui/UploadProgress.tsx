'use client';

import React from 'react';
import { FileChip } from './Primitives';
import { formatBytes } from '@/lib/design';
import { submissionBadge } from '@/lib/submissionName';

/**
 * 'optimizing': the file is in, and a lighter copy for the viewer is being made.
 * 'skipped': the person chose to leave it out.
 */
export type UploadState = 'pending' | 'uploading' | 'optimizing' | 'done' | 'failed' | 'blocked' | 'skipped';

export interface UploadItem {
  path: string;
  filename: string;
  /** 0–100. */
  progress: number;
  bytes: number;
  state: UploadState;
  /** Why a failed row failed, in words the person can act on. */
  error?: string;
  /** An attempt dropped and another is on its way. */
  reconnecting?: boolean;
  /** 2e: a file that supersedes an existing one carries a REPLACES S4 chip. */
  replacesVersion?: number | null;
}

/**
 * Upload progress row (02). Every state shares one shape so nothing jumps as a
 * file moves between them.
 *
 * `onSkip` leaves the file out (or, on a row being optimised, skips that step).
 * `onRetry` runs a failed row again, or adds a skipped one back.
 */
export function UploadProgressRow({
  item,
  onRetry,
  onSkip,
}: {
  item: UploadItem;
  onRetry?: (path: string) => void;
  onSkip?: (path: string) => void;
}) {
  const skip = onSkip && item.state !== 'done' && item.state !== 'skipped' && (
    <button
      onClick={() => onSkip(item.path)}
      aria-label={
        item.state === 'optimizing' ? `Skip optimising ${item.filename}` : `Skip ${item.filename}`
      }
      className="font-bold text-stiko-muted hover:text-stiko-ink"
    >
      Skip
    </button>
  );
  const retry = (label: string) =>
    onRetry && (
      <button
        onClick={() => onRetry(item.path)}
        aria-label={`${label} ${item.filename}`}
        className="font-bold text-stiko-primary hover:text-stiko-primary-hover"
      >
        {label}
      </button>
    );

  const track =
    item.state === 'done'
      ? '#EDFFDA'
      : item.state === 'blocked' || item.state === 'skipped'
        ? '#F1F1F4'
        : item.state === 'failed'
          ? '#FFE2E2'
          : '#F1F3FF';

  return (
    <div className="flex flex-col gap-[6px]">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-[10px]">
          <FileChip filename={item.filename} />
          <span className="truncate text-[12.5px] font-bold text-stiko-ink">
            {item.filename}
          </span>
          {item.replacesVersion != null && (
            <span
              className="shrink-0 rounded-chip px-[6px] py-[3px] text-[10px] font-extrabold uppercase"
              style={{ background: '#FFFCCE', color: '#7A5E00' }}
            >
              Replaces {submissionBadge(item.replacesVersion)}
            </span>
          )}
        </div>

        <div className="shrink-0 text-[11.5px]">
          {item.state === 'done' && (
            <span className="font-bold text-[#4B7A28]">Done</span>
          )}
          {item.state === 'failed' && (
            <span className="flex items-center gap-2">
              <span className="font-bold text-[#B23A52]">Upload failed</span>
              {retry('Retry')}
              {skip}
            </span>
          )}
          {item.state === 'blocked' && (
            <span className="flex items-center gap-2">
              <span className="font-semibold text-stiko-muted">Not uploaded — storage full</span>
              {skip}
            </span>
          )}
          {item.state === 'skipped' && (
            <span className="flex items-center gap-2">
              <span className="font-semibold text-stiko-muted">Skipped</span>
              {retry('Add back')}
            </span>
          )}
          {item.state === 'optimizing' && (
            <span className="flex items-center gap-2">
              <span className="text-stiko-muted">Optimising…</span>
              {skip}
            </span>
          )}
          {(item.state === 'uploading' || item.state === 'pending') && (
            <span className="flex items-center gap-2">
              <span className="text-stiko-muted">
                {item.reconnecting ? 'Reconnecting… ' : ''}
                {item.progress}% · {formatBytes(item.bytes)}
              </span>
              {skip}
            </span>
          )}
        </div>
      </div>

      <div
        className="h-[5px] w-full overflow-hidden rounded-full"
        style={{ background: track }}
      >
        <div
          className={`h-full rounded-full transition-[width] duration-200 ${
            item.state === 'done'
              ? 'bg-[#7BC24A]'
              : item.state === 'blocked' || item.state === 'skipped'
                ? 'bg-stiko-faint'
                : item.state === 'failed'
                  ? 'bg-[#FF6B6B]'
                  : 'bg-gradient-to-r from-[#8094F5] to-[#5B60FF]'
          }`}
          style={{
            width: `${item.state === 'done' || item.state === 'optimizing' || item.state === 'failed' || item.state === 'blocked' ? 100 : item.state === 'skipped' ? 0 : item.progress}%`,
          }}
        />
      </div>

      {item.state === 'failed' && item.error && (
        <p className="text-[11.5px] text-[#B23A52]" role="status">
          {item.error}
        </p>
      )}
    </div>
  );
}
