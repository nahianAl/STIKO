/**
 * A comment attachment, from the browser to storage: ask stiko for a link, then PUT the bytes.
 *
 * The PUT goes through lib/transfer.ts (XHR), the same road every file upload takes, and not fetch.
 * On 2026-12-01 a reviewer's comment failed with "TypeError: Failed to fetch" thrown from inside
 * frame_ant.js, a browser extension that replaces window.fetch. Storage accepted the identical
 * request from here, with the right CORS headers. XHR is not what such extensions wrap, and it
 * retries a dropped connection where fetch gave up at once.
 *
 * Storage's refusals carry no CORS headers, so a browser cannot tell a refused link from a dead
 * connection through fetch either: both were "Failed to fetch". Every failure now ends as a sentence
 * naming the file, because both comment composers show the error's message as it is.
 *
 * Pure and free of `@/` imports so it runs under plain `node --test`.
 */
import type { CommentAttachment } from './types.ts';
import { putWithRetry, type TransferEnv } from './transfer.ts';
import { UploadFailure, apiFailure, asUploadFailure } from './uploadFailure.ts';

export interface AttachmentEnv {
  transfer: TransferEnv;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  isOnline: () => boolean;
  /** Throws when the response is a plan-limit refusal (after opening the upgrade dialog). */
  refusePlanLimit: (res: Response) => Promise<void>;
}

export interface AttachmentFile extends Blob {
  readonly name: string;
}

/**
 * When the bytes never reached storage. Not the upload rows' wording: that one blames the
 * connection, and the one case seen so far was an extension, on a connection that worked.
 */
const UNREACHABLE =
  'It didn’t reach storage. Check your connection and send again. If it keeps failing, a browser extension may be blocking it: try a private window.';

export class AttachmentUploadError extends Error {
  reason: UploadFailure['reason'];
  status: number | null;
  constructor(filename: string, failure: UploadFailure) {
    const why = failure.reason === 'network' || failure.reason === 'stalled' ? UNREACHABLE : failure.message;
    super(`Couldn’t attach ${filename}. ${why}`);
    this.name = 'AttachmentUploadError';
    this.reason = failure.reason;
    this.status = failure.status;
  }
}

export async function sendAttachment(
  env: AttachmentEnv,
  file: AttachmentFile,
  fileId: string
): Promise<CommentAttachment> {
  const fail = (err: unknown) => new AttachmentUploadError(file.name, asUploadFailure(err, env.isOnline()));

  let res: Response;
  try {
    res = await env.fetch('/api/comments/attachments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The server signs this length into the link, so it must match the body PUT below.
      body: JSON.stringify({ filename: file.name, contentType: file.type, size: file.size, fileId }),
    });
  } catch (err) {
    throw fail(err);
  }

  // Outside every catch here: the upgrade dialog has explained it, and the composers stay silent
  // only for the error object this throws.
  await env.refusePlanLimit(res);

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    // The route's own words beat the generic ones for a refused file and a view-only role.
    const own = (res.status === 400 || res.status === 403) && typeof body.error === 'string' ? body.error : null;
    const generic = apiFailure(res.status);
    throw new AttachmentUploadError(
      file.name,
      own ? new UploadFailure(generic.reason, res.status, own) : generic
    );
  }

  const { presignedUrl, storageKey } = (await res.json()) as { presignedUrl: string; storageKey: string };

  try {
    await putWithRetry(env.transfer, presignedUrl, file, { contentType: file.type });
  } catch (err) {
    throw fail(err);
  }

  return { storageKey, filename: file.name, contentType: file.type, size: file.size };
}
