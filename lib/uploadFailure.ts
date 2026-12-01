/**
 * Why an upload failed, and what to tell the person. Pure.
 *
 * Until 2026-12 a row had no reason at all: an expired link, a dropped connection, a signed-out
 * session and a file that had moved on disk all read "Upload failed". Nobody could act on that, and
 * neither could we: two incidents needed a full reconstruction from storage timestamps.
 */

export type UploadFailureReason =
  | 'offline'
  | 'network'
  | 'stalled'
  | 'expired'
  | 'storage_refused'
  | 'storage_error'
  | 'file_unreadable'
  | 'signed_out'
  | 'no_permission'
  | 'gone'
  | 'too_large'
  | 'server'
  | 'unknown';

const MESSAGES: Record<UploadFailureReason, string> = {
  offline: 'You’re offline. Reconnect, then retry.',
  network: 'The connection dropped. Check your internet or VPN, then retry.',
  stalled: 'The upload stopped moving, so we stopped it. Check your internet or VPN, then retry.',
  expired: 'The upload link expired. Retry to get a new one.',
  storage_refused: 'Storage refused this file. Retry, or skip it.',
  storage_error: 'Storage had a problem. Retry in a minute.',
  file_unreadable:
    'Your browser can’t read this file any more. If it was moved, edited or is on a cloud drive, add it again.',
  signed_out: 'You’ve been signed out. Sign in from another tab, then retry.',
  no_permission: 'You can’t add files to this package any more.',
  gone: 'This package is no longer available.',
  too_large: 'This file is too large.',
  server: 'stiko couldn’t save this file. Retry in a minute.',
  unknown: 'Something went wrong. Retry, or skip this file.',
};

export function failureMessage(reason: UploadFailureReason): string {
  return MESSAGES[reason] ?? MESSAGES.unknown;
}

/** Thrown by every step of an upload, so the row and the report always have a reason. */
export class UploadFailure extends Error {
  reason: UploadFailureReason;
  /** The HTTP status, or null when no response ever arrived. */
  status: number | null;
  constructor(reason: UploadFailureReason, status: number | null = null, detail?: string) {
    super(detail ?? failureMessage(reason));
    this.name = 'UploadFailure';
    this.reason = reason;
    this.status = status;
  }
}

/** Thrown when the person skipped the file or the batch was torn down. Never a failure. */
export class UploadCancelled extends Error {
  constructor() {
    super('Upload cancelled');
    this.name = 'UploadCancelled';
  }
}

/** A response from storage (R2) that was not 2xx. */
export function storageFailure(status: number): UploadFailure {
  // R2 answers a lapsed or mismatched signature with 403, and a part sent to a finished or aborted
  // upload with 404 NoSuchUpload. Both are cured by a new link, which is what a retry mints.
  if (status === 403 || status === 404) return new UploadFailure('expired', status);
  if (status === 408 || status === 429 || status >= 500) return new UploadFailure('storage_error', status);
  return new UploadFailure('storage_refused', status);
}

/** A response from stiko's own API that was not 2xx. */
export function apiFailure(status: number): UploadFailure {
  if (status === 401) return new UploadFailure('signed_out', status);
  if (status === 403) return new UploadFailure('no_permission', status);
  if (status === 404) return new UploadFailure('gone', status);
  if (status === 413) return new UploadFailure('too_large', status);
  return new UploadFailure('server', status);
}

/** Anything thrown along the way, as a failure with a reason. */
export function asUploadFailure(err: unknown, online: boolean): UploadFailure {
  if (err instanceof UploadFailure) {
    return err.reason === 'network' && !online ? new UploadFailure('offline', err.status) : err;
  }
  const name = (err as { name?: unknown } | null)?.name;
  // fetch rejects with TypeError when no response arrived; AbortSignal.timeout with TimeoutError.
  if (name === 'TypeError') return new UploadFailure(online ? 'network' : 'offline');
  if (name === 'TimeoutError') return new UploadFailure(online ? 'server' : 'offline');
  // Reading a file that moved or changed on disk throws one of these.
  if (name === 'NotReadableError' || name === 'NotFoundError') return new UploadFailure('file_unreadable');
  return new UploadFailure('unknown', null, err instanceof Error ? err.message : undefined);
}
