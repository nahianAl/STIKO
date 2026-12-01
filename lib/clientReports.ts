/**
 * Operational reports from the browser: uploads that failed, and tabs that died. Pure, and shared
 * by the browser (which builds them) and the route (which accepts nothing it does not recognise).
 *
 * Why these exist: on 2026-12-01 someone reported "site crashed" and "upload stuck", and there was
 * no record of either. A dead tab cannot report itself and a stuck one had nowhere to.
 *
 * Never a file name, a person's text or a URL with an id or token in it: an extension, sizes,
 * timings and codes only.
 */
import { extensionOf } from './fileFormats.ts';

export const REPORT_KINDS = ['upload_failed', 'upload_skipped', 'variant_failed', 'tab_died', 'crash'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** What the upload engine hands over. `filename` is reduced to an extension before it leaves. */
export interface UploadReport {
  kind: 'upload_failed' | 'upload_skipped' | 'variant_failed';
  filename: string;
  reason: string;
  status: number | null;
  sizeBytes: number;
  sentBytes?: number;
  retries?: number;
  parts?: number;
  partsDone?: number;
  elapsedMs?: number;
}

export interface ClientReport {
  kind: ReportKind;
  details: Record<string, string | number | boolean | null>;
}

export const MAX_REPORTS_PER_REQUEST = 10;

const CODE = /^[a-z0-9_.-]{1,40}$/i;

/** Every key a report may carry, and what its value must be. Anything else is dropped. */
const FIELDS: Record<string, 'number' | 'code' | 'boolean'> = {
  ext: 'code',
  reason: 'code',
  status: 'number',
  sizeBytes: 'number',
  sentBytes: 'number',
  retries: 'number',
  parts: 'number',
  partsDone: 'number',
  elapsedMs: 'number',
  online: 'boolean',
  network: 'code',
  downlinkMbps: 'number',
  deviceMemoryGb: 'number',
  heapMb: 'number',
  activity: 'code',
  files: 'number',
  filesDone: 'number',
  bytes: 'number',
  hidden: 'boolean',
  currentExt: 'code',
  currentBytes: 'number',
  currentProgress: 'number',
  silentMs: 'number',
  page: 'code',
};

export function buildUploadReport(r: UploadReport, device: Record<string, unknown>): ClientReport {
  const { kind, filename, ...rest } = r;
  return { kind, details: cleanDetails({ ext: extensionOf(filename) || 'none', ...rest, ...device }) };
}

export function cleanDetails(input: unknown): ClientReport['details'] {
  const out: ClientReport['details'] = {};
  if (!input || typeof input !== 'object') return out;
  const given = input as Record<string, unknown>;
  Object.keys(FIELDS).forEach((key) => {
    if (!Object.prototype.hasOwnProperty.call(given, key)) return;
    const v = given[key];
    const type = FIELDS[key];
    if (type === 'number' && typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    if (type === 'boolean' && typeof v === 'boolean') out[key] = v;
    if (type === 'code' && typeof v === 'string' && CODE.test(v)) out[key] = v;
  });
  return out;
}

/** The reports worth storing out of an untrusted body. 'crash' comes only from the browser itself. */
export function normalizeClientReports(body: unknown): ClientReport[] {
  const list = (body as { reports?: unknown } | null)?.reports;
  if (!Array.isArray(list)) return [];
  const out: ClientReport[] = [];
  for (const raw of list.slice(0, MAX_REPORTS_PER_REQUEST)) {
    const kind = (raw as { kind?: unknown } | null)?.kind;
    if (kind === 'crash' || !(REPORT_KINDS as readonly unknown[]).includes(kind)) continue;
    out.push({ kind: kind as ReportKind, details: cleanDetails((raw as { details?: unknown }).details) });
  }
  return out;
}

/** The first path segment only: '/invite/<token>' and '/portal/<id>' must never be stored. */
export function pageOf(url: unknown): string {
  if (typeof url !== 'string') return 'unknown';
  try {
    const first = new URL(url).pathname.split('/')[1] ?? '';
    if (first === '') return 'home';
    return /^[a-z-]{1,30}$/.test(first) ? first : 'other';
  } catch {
    return 'unknown';
  }
}

/**
 * Crash reports the browser itself sends (Reporting API), which is the only thing that can speak
 * for an "Aw, Snap" page. Chrome gives a reason for some of them: 'oom' or 'unresponsive'.
 */
export function normalizeCrashReports(body: unknown): ClientReport[] {
  if (!Array.isArray(body)) return [];
  const out: ClientReport[] = [];
  for (const raw of body.slice(0, MAX_REPORTS_PER_REQUEST)) {
    const r = raw as { type?: unknown; url?: unknown; body?: { reason?: unknown } } | null;
    if (r?.type !== 'crash') continue;
    const reason = r.body?.reason;
    out.push({
      kind: 'crash',
      details: cleanDetails({ reason: typeof reason === 'string' ? reason : 'unspecified', page: pageOf(r.url) }),
    });
  }
  return out;
}
