import { MAX_MODEL_BYTES, MAX_MODEL_LABEL, MODEL_FORMATS, extensionOf } from './fileFormats.ts';
import { SERVER_COPY_FORMAT_ORDER, parseServerCopyFormats, serverCopyFormatOf, type ServerCopyFormat } from './serverCopy.ts';

/**
 * How large a 3D file each person may upload. Everyone gets MAX_MODEL_BYTES (100 MiB). The people
 * listed in LARGE_MODEL_EMAILS (server-only) get LARGE_MODEL_BYTES for the formats the server makes
 * viewing copies of (SERVER_COPY_FORMATS: STEP, IGES, BREP and, from 2b-B, OBJ, FBX, 3MF, STL, PLY,
 * DAE, 3DS, and from 2b-C GLB and glTF; Rhino is ignored there until its route is built): a file that large never opens in a
 * browser, only from its copy, so with copies switched off nobody gets it. Temporary: the Premium plan
 * replaces the list.
 * Spec: docs/superpowers/specs/2026-12-15-large-cad-uploads-for-admins-design.md.
 *
 * Pure, so the routes, the upload box and `node --test` share one definition. Relative imports only.
 */

/** 520 MiB: the 500 MB the copy promises, plus the tiers' hidden buffer. Counted like MAX_MODEL_BYTES. */
export const LARGE_MODEL_BYTES = 520 * 1024 * 1024;

/** What copy says: the advertised number, deliberately not derived from LARGE_MODEL_BYTES. */
export const LARGE_MODEL_LABEL = '500 MB';

export interface UploadLimits {
  /** Every 3D format not in largeModelFormats. */
  maxModelBytes: number;
  /** null for everyone not on the list, and for everyone when copies are switched off. */
  largeModelBytes: number | null;
  /**
   * The formats largeModelBytes applies to, in SERVER_COPY_FORMAT_ORDER (STEP, IGES, BREP, OBJ, … Rhino,
   * GLB, glTF).
   */
  largeModelFormats: ServerCopyFormat[];
}

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  maxModelBytes: MAX_MODEL_BYTES,
  largeModelBytes: null,
  largeModelFormats: [],
};

const ORDER = SERVER_COPY_FORMAT_ORDER;
const NAMES: Record<ServerCopyFormat, string> = {
  step: 'STEP', iges: 'IGES', brep: 'BREP',
  obj: 'OBJ', fbx: 'FBX', '3mf': '3MF', stl: 'STL', ply: 'PLY', dae: 'DAE', '3ds': '3DS', '3dm': 'Rhino',
  glb: 'GLB', gltf: 'glTF',
};

/** LARGE_MODEL_EMAILS: separated by commas, semicolons or spaces; case and padding ignored. Unset is nobody. */
export function parseLargeModelEmails(value: string | undefined): Set<string> {
  const emails = new Set<string>();
  for (const part of (value ?? '').split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase();
    if (email) emails.add(email);
  }
  return emails;
}

/** The limits of the person signed in as `email`, from the two settings as the server reads them. */
export function uploadLimitsFor(
  email: string | null | undefined,
  emailsSetting: string | undefined,
  copyFormatsSetting: string | undefined
): UploadLimits {
  const listed = !!email && parseLargeModelEmails(emailsSetting).has(email.trim().toLowerCase());
  const switchedOn = parseServerCopyFormats(copyFormatsSetting);
  const formats = ORDER.filter((f) => switchedOn.includes(f));
  if (!listed || formats.length === 0) return { ...DEFAULT_UPLOAD_LIMITS, largeModelFormats: [] };
  return { maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: LARGE_MODEL_BYTES, largeModelFormats: formats };
}

/**
 * The largest this file may be, or null when it is not a 3D file (only 3D files are limited).
 * `models` is for tests, as in isModelTooLarge.
 */
export function modelLimitFor(
  filename: string,
  limits: UploadLimits,
  models: readonly string[] = MODEL_FORMATS
): number | null {
  if (!models.includes(extensionOf(filename))) return null;
  const format = serverCopyFormatOf(filename);
  if (limits.largeModelBytes !== null && format !== null && limits.largeModelFormats.includes(format)) {
    return limits.largeModelBytes;
  }
  return limits.maxModelBytes;
}

export function isModelTooLargeFor(
  filename: string,
  bytes: number,
  limits: UploadLimits,
  models: readonly string[] = MODEL_FORMATS
): boolean {
  const limit = modelLimitFor(filename, limits, models);
  return limit !== null && bytes > limit;
}

function formatList(formats: readonly ServerCopyFormat[]): string {
  const names = formats.map((f) => NAMES[f]);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Why a 3D file was refused. Everyone off the list keeps the sentence the 413 has always sent. */
export function tooLargeMessage(limits: UploadLimits): string {
  if (limits.largeModelBytes === null || limits.largeModelFormats.length === 0) {
    return `3D files can be up to ${MAX_MODEL_LABEL}.`;
  }
  return `${formatList(limits.largeModelFormats)} files can be up to ${LARGE_MODEL_LABEL}. Other 3D files can be up to ${MAX_MODEL_LABEL}.`;
}

/** GET /api/me/upload-limits's answer, or null when it is not one. */
export function parseUploadLimits(body: unknown): UploadLimits | null {
  if (!body || typeof body !== 'object') return null;
  const { maxModelBytes, largeModelBytes, largeModelFormats } = body as Record<string, unknown>;
  if (typeof maxModelBytes !== 'number' || !Number.isFinite(maxModelBytes) || maxModelBytes <= 0) return null;
  if (largeModelBytes !== null && (typeof largeModelBytes !== 'number' || !Number.isFinite(largeModelBytes))) return null;
  if (!Array.isArray(largeModelFormats)) return null;
  const formats = ORDER.filter((f) => (largeModelFormats as unknown[]).includes(f));
  return { maxModelBytes, largeModelBytes, largeModelFormats: formats };
}

/**
 * For the upload box: asks for the limits once and shares the answer. A failed ask answers today's
 * rule (the server still enforces the real one) and is asked again on the next call.
 */
export function createUploadLimitsLoader(fetchLimits: () => Promise<Response>): () => Promise<UploadLimits> {
  let pending: Promise<UploadLimits> | null = null;
  return () => {
    pending ??= fetchLimits()
      .then(async (res) => (res.ok ? parseUploadLimits(await res.json()) : null))
      .catch(() => null)
      .then((limits) => {
        if (limits) return limits;
        pending = null;
        return DEFAULT_UPLOAD_LIMITS;
      });
    return pending;
  };
}
