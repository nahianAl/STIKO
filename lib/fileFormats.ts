/**
 * Which upload formats the review view can do something with.
 *
 * There were three lists before this one and no gate anywhere:
 * ViewerContainer branches on its own extension arrays, fileChips.ts colours a
 * slightly different set, and the dropzone hint copy named a fourth. An
 * unsupported file uploaded fine, registered as a package file, and only
 * failed at the very end — in the viewport, for the reviewer rather than the
 * person who uploaded it. The dropzone gates on THIS list.
 */

const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'];
const VIDEO = ['mp4', 'webm', 'mov', 'avi', 'mkv'];
const DOCUMENT = ['pdf'];
const MODEL = [
  'glb', 'gltf', 'obj', 'stl', '3ds', 'ply', 'dae', 'step', 'stp',
  'fbx', '3mf', '3dm', 'igs', 'iges', 'brep',
];

// DWG and DXF: shown through a PDF. The converter (converter/, its own Vercel project) turns
// each drawing into a PDF once, on upload or on first view, and the PDF viewer shows that
// (lib/drawingConversion.ts). Downloads are always the original file.
const CAD = ['dwg', 'dxf'];

export interface FormatAdvice {
  /** The application the file came from, as a reader would name it. */
  app: string;
  /** One sentence telling them what to export instead. */
  advice: string;
}

const EXPORT_STEP = 'Export STEP, then upload.';
const EXPORT_STEP_FROM_TOOL = 'Export STEP from your CAD tool, then upload.';
const EXPORT_FBX_OR_GLB = 'Export FBX or GLB, then upload.';
const EXPORT_GLB = 'Export GLB, then upload.';

/**
 * Native formats nothing free can read. A file with one of these extensions is refused
 * like any other unsupported file, but the refusal says what to do instead of just "no".
 * Disjoint from SUPPORTED_EXTENSIONS by test. Where a converted format (CAD_CONVERSION_FORMATS)
 * has a row here (sldasm, ipt, catpart, prt, x_t, x_b, jt), formatTables uses this row while the format is
 * switched off; the others (sldprt, sat) get the advice from their own table entry.
 */
const ADVICE_BASE: Readonly<Record<string, FormatAdvice>> = {
  sldasm: { app: 'SolidWorks', advice: 'Save As STEP, then upload.' },
  ipt: { app: 'Inventor', advice: EXPORT_STEP },
  iam: { app: 'Inventor', advice: EXPORT_STEP },
  f3d: { app: 'Fusion', advice: EXPORT_STEP },
  catpart: { app: 'CATIA', advice: EXPORT_STEP },
  catproduct: { app: 'CATIA', advice: EXPORT_STEP },
  prt: { app: 'NX / Creo / Solid Edge', advice: EXPORT_STEP },
  asm: { app: 'NX / Creo / Solid Edge', advice: EXPORT_STEP },
  par: { app: 'Solid Edge', advice: EXPORT_STEP },
  psm: { app: 'Solid Edge', advice: EXPORT_STEP },
  x_t: { app: 'Parasolid', advice: EXPORT_STEP_FROM_TOOL },
  x_b: { app: 'Parasolid', advice: EXPORT_STEP_FROM_TOOL },
  jt: { app: 'JT', advice: EXPORT_STEP_FROM_TOOL },
  rvt: { app: 'Revit', advice: 'Export FBX from a 3D view, then upload.' },
  skp: { app: 'SketchUp', advice: 'Export FBX or OBJ, then upload.' },
  pln: { app: 'ArchiCAD', advice: 'Export OBJ, then upload.' },
  vwx: { app: 'Vectorworks', advice: 'Export FBX or OBJ, then upload.' },
  ifc: { app: 'IFC', advice: "IFC isn't supported yet. Export FBX or OBJ from your BIM tool." },
  c4d: { app: 'Cinema 4D', advice: EXPORT_FBX_OR_GLB },
  ma: { app: 'Maya', advice: EXPORT_FBX_OR_GLB },
  mb: { app: 'Maya', advice: EXPORT_FBX_OR_GLB },
  blend: { app: 'Blender', advice: EXPORT_GLB },
  max: { app: '3ds Max', advice: 'Export FBX, then upload.' },
  usdz: { app: 'USD', advice: EXPORT_GLB },
  usd: { app: 'USD', advice: EXPORT_GLB },
  usda: { app: 'USD', advice: EXPORT_GLB },
  usdc: { app: 'USD', advice: EXPORT_GLB },
};

export interface CadFormat extends FormatAdvice {
  /** How the viewer names one file: "Converting Inventor part…", "Converting JT model…", "Converting SolidWorks assembly…". */
  noun: 'part' | 'model' | 'assembly';
}

/**
 * Native CAD formats the CAD worker (cad-worker/, on Modal) converts to GLB, keyed by extension.
 * Once converted a file opens through its GLB (opensAsModel in lib/cadConversion.ts). A format
 * switched off by NEXT_PUBLIC_CAD_CONVERSION_FORMATS is refused with its advice instead.
 * Keep in step with CAD_EXTENSIONS in cad-worker/worker_core.py.
 */
export const CAD_CONVERSION_FORMATS: Readonly<Record<string, Readonly<CadFormat>>> = Object.freeze({
  sldprt: { app: 'SolidWorks', noun: 'part', advice: 'Save As STEP, then upload.' },
  // A .sldasm converts on its own: SolidWorks stores a display copy of every component inside it.
  sldasm: { app: 'SolidWorks', noun: 'assembly', advice: 'Save As STEP, then upload.' },
  ipt: { app: 'Inventor', noun: 'part', advice: EXPORT_STEP },
  catpart: { app: 'CATIA', noun: 'part', advice: EXPORT_STEP },
  prt: { app: 'NX or Creo', noun: 'part', advice: EXPORT_STEP },
  x_t: { app: 'Parasolid', noun: 'model', advice: EXPORT_STEP_FROM_TOOL },
  x_b: { app: 'Parasolid', noun: 'model', advice: EXPORT_STEP_FROM_TOOL },
  jt: { app: 'JT', noun: 'model', advice: EXPORT_STEP_FROM_TOOL },
  sat: { app: 'ACIS', noun: 'model', advice: EXPORT_STEP_FROM_TOOL },
});

/**
 * The legacy SolidWorks-only switch, read only when NEXT_PUBLIC_CAD_CONVERSION_FORMATS is unset,
 * blank or names no known format. On unless the switch is 'off', so production can turn it off
 * with one env var and a redeploy.
 * Read as the literal process.env.NEXT_PUBLIC_SLDPRT_CONVERSION expression so Next inlines it into
 * the browser bundle: the dropzone decides what to accept on the client.
 */
export function sldprtConversionEnabled(value: string | undefined = process.env.NEXT_PUBLIC_SLDPRT_CONVERSION): boolean {
  return (value ?? '').trim().toLowerCase() !== 'off';
}

/**
 * Which converted formats are switched on. NEXT_PUBLIC_CAD_CONVERSION_FORMATS is a list
 * ('sldprt,ipt,jt'; commas, semicolons, pipes or spaces) or 'off'. Unset or blank, the legacy
 * SolidWorks switch decides; so it does for a list naming no known format, with a warning. Both are
 * read as literal process.env.NEXT_PUBLIC_… expressions so Next inlines them into the browser
 * bundle: the dropzone decides what to accept on the client. Pure given its arguments, for tests.
 */
export function enabledCadFormats(
  list: string | undefined = process.env.NEXT_PUBLIC_CAD_CONVERSION_FORMATS,
  legacy: string | undefined = process.env.NEXT_PUBLIC_SLDPRT_CONVERSION
): string[] {
  const value = (list ?? '').trim().toLowerCase();
  if (!value) return sldprtConversionEnabled(legacy) ? ['sldprt'] : [];
  if (value === 'off') return [];
  // Commas, semicolons, pipes and whitespace all separate names: an env var is typed by hand.
  const names = value.split(/[\s,;|]+/).map((s) => s.trim());
  // Own keys only: 'constructor' or '__proto__' in the env must not count as a format.
  const known = names.filter((n) => Object.prototype.hasOwnProperty.call(CAD_CONVERSION_FORMATS, n));
  if (known.length === 0) {
    // A typo ('solidworks') must not silently change what is converted: say so and let the legacy
    // SolidWorks switch decide, exactly as if this variable were unset.
    console.warn(
      `NEXT_PUBLIC_CAD_CONVERSION_FORMATS=${JSON.stringify(value)} names no known CAD format; ` +
        'falling back to the legacy SolidWorks switch (NEXT_PUBLIC_SLDPRT_CONVERSION).'
    );
    return sldprtConversionEnabled(legacy) ? ['sldprt'] : [];
  }
  return Array.from(new Set(known));
}

/**
 * The model list and the advice table for a set of enabled formats. Pure, for tests. An enabled
 * format joins the model list; a disabled one is refused with advice, and where ADVICE_BASE
 * already has a row for it (prt: 'NX / Creo / Solid Edge'), that row wins.
 */
export function formatTables(enabled: readonly string[]): { model: string[]; advice: Record<string, FormatAdvice> } {
  const on = new Set(enabled);
  const advice: Record<string, FormatAdvice> = {};
  for (const [ext, f] of Object.entries(CAD_CONVERSION_FORMATS)) {
    if (!on.has(ext)) advice[ext] = { app: f.app, advice: f.advice };
  }
  for (const [ext, a] of Object.entries(ADVICE_BASE)) {
    if (!on.has(ext)) advice[ext] = a;
  }
  const converted = Object.keys(CAD_CONVERSION_FORMATS).filter((ext) => on.has(ext));
  return { model: [...MODEL, ...converted], advice };
}

/** The converted formats switched on in this build. */
export const ENABLED_CAD_FORMATS: readonly string[] = enabledCadFormats();

const TABLES = formatTables(ENABLED_CAD_FORMATS);

/**
 * The formats the 3D viewer opens, undotted. ViewerContainer and the portal page derive
 * their checks from this rather than keeping their own copies — there used to be three.
 * A converted CAD format opens through its GLB; see opensAsModel in lib/cadConversion.ts.
 */
export const MODEL_FORMATS: readonly string[] = TABLES.model;

export const NATIVE_CAD_ADVICE: Readonly<Record<string, FormatAdvice>> = TABLES.advice;

export const SUPPORTED_EXTENSIONS: ReadonlySet<string> = new Set([
  ...IMAGE,
  ...VIDEO,
  ...DOCUMENT,
  ...TABLES.model,
  ...CAD,
]);

/** Creo saves each version as name.prt.<n> (also .asm.<n>, .drw.<n>): that is still a .prt. */
const CREO_VERSIONED = /.\.(prt|asm|drw)\.\d+$/i;

/**
 * The lowercased extension without its dot, or '' when there isn't one.
 *
 * Three cases the naive `split('.').pop()` gets wrong, and all actually occur:
 * a leading dot is a hidden file rather than an extension ('.DS_Store' lands in
 * every dropped macOS folder), the dropzone carries paths, so a dot in a
 * folder name ('Rev1.2/sheet') must not be read as one, and Creo's version
 * files ('bracket.prt.5') are .prt files.
 */
export function extensionOf(filename: string): string {
  const base = filename.slice(filename.lastIndexOf('/') + 1);
  const creo = CREO_VERSIONED.exec(base);
  if (creo) return creo[1].toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function isSupportedFilename(filename: string): boolean {
  return SUPPORTED_EXTENSIONS.has(extensionOf(filename));
}

/**
 * The largest 3D file Stiko accepts. 100 MiB, so a file Stiko lists as "100.0 MB" (sizes are shown
 * 1024-based) is the largest that gets in. It is what the viewer opens well, not a plan limit: the
 * same on every plan, with billing on or off. Checked by the dropzone, the presign and the complete
 * route; see docs/superpowers/specs/2026-11-24-3d-file-size-limit-design.md.
 */
export const MAX_MODEL_BYTES = 100 * 1024 * 1024;

/** The limit as copy says it. */
export const MAX_MODEL_LABEL = `${MAX_MODEL_BYTES / (1024 * 1024)} MB`;

/**
 * Whether a file is a 3D format over MAX_MODEL_BYTES. Only 3D files are limited: a 500 MB PDF or
 * video is not. `models` is for tests; it defaults to the formats this build opens, which includes
 * every converted CAD format switched on.
 */
export function isModelTooLarge(
  filename: string,
  bytes: number,
  models: readonly string[] = MODEL_FORMATS
): boolean {
  return bytes > MAX_MODEL_BYTES && models.includes(extensionOf(filename));
}

/** Split a list in two, preserving input order within each side. */
export function partitionBySupport<T>(
  files: T[],
  nameOf: (file: T) => string
): { accepted: T[]; rejected: T[] } {
  const accepted: T[] = [];
  const rejected: T[] = [];
  for (const file of files) {
    if (isSupportedFilename(nameOf(file))) accepted.push(file);
    else rejected.push(file);
  }
  return { accepted, rejected };
}

/**
 * For an <input type="file"> accept attribute, so the OS picker pre-filters.
 * Belt and braces only — drag-and-drop ignores `accept` entirely, which is why
 * partitionBySupport still has to run on every path.
 */
export const ACCEPT_ATTRIBUTE = Array.from(SUPPORTED_EXTENSIONS)
  .map((ext) => `.${ext}`)
  .join(',');

/** The export advice for a refused file, or null when there is none to give. */
export function adviceFor(filename: string): FormatAdvice | null {
  const ext = extensionOf(filename);
  // Own keys only: a filename like "x.constructor" must not resolve through Object.prototype.
  return Object.prototype.hasOwnProperty.call(NATIVE_CAD_ADVICE, ext) ? NATIVE_CAD_ADVICE[ext] : null;
}
