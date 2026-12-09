import type { ObjectTransform } from '@/lib/objectTransform';
import type { LengthUnit } from './measure/units.ts';
import type { Mention } from './mentions.ts';

export interface Project {
  id: string;
  name: string;
  createdAt: string;
}

export interface Portal {
  id: string;
  projectId: string;
  name: string;
  createdAt: string;
}

export interface Participant {
  id: string;
  portalId: string;
  email: string;
  role: 'viewer' | 'commenter' | 'uploader';
  createdAt: string;
}

export interface Version {
  id: string;
  portalId: string;
  versionNumber: number;
  createdAt: string;
  /** Null until the version is published. Drafts are visible only to uploaders. */
  publishedAt: string | null;
  /** Verbatim what the uploader wrote when submitting. Set at publish, so null
   *  on drafts and on rows that predate the field. */
  changelog: string | null;
  /** Display name of whoever created the version. Null when that user row was
   *  deleted — the created_by FK is ON DELETE SET NULL. */
  createdByName: string | null;
  /** What someone named it. Null means unnamed: render submissionTitle(),
   *  which falls back to "Submission N". Never compare this to a default. */
  name: string | null;
  /** Server's verdict on whether this caller may rename it. Never re-derived
   *  client-side. */
  canRename?: boolean;
  /** Server's verdict on whether this caller may delete it. Never re-derived
   *  client-side. */
  canDelete?: boolean;
  fileCount?: number;
  commentCount?: number;
}

export interface FileRecord {
  id: string;
  versionId: string;
  filename: string;
  storageKey: string;
  fileSize: number;
  fileType: string;
  createdAt: string;
  conversionStatus: 'pending' | 'processing' | 'completed' | 'failed' | null;
  convertedStorageKey: string | null;
  conversionJobId: string | null;
  folderPath: string | null;
  /** Where the object has been placed in the 3D viewer. Identity for non-3D files. */
  transform: ObjectTransform;
  uploadedBy: string | null;
  /** Display name for `uploadedBy`. Null for two legitimate reasons: the
   *  uploader's user row was deleted (uploaded_by is ON DELETE SET NULL), or a
   *  row predating migration 005 was backfilled from a null versions.created_by.
   *  The UI must say so rather than guess. */
  uploadedByName: string | null;
  /** Server's verdict on whether this caller may delete it. Never re-derived client-side. */
  canDelete?: boolean;
  /** Server's verdict on whether this caller may download it. Never re-derived client-side. */
  canDownload?: boolean;
  /**
   * Server's verdict on whether this caller's viewer should store its tessellation of this
   * STEP / IGES / BREP file as the copy everyone opens (lib/model/viewerCopy.ts). Never re-derived
   * client-side.
   */
  canSaveViewerCopy?: boolean;
  commentCount?: number;
  /** Explicit per-part colour overrides, keyed by part key. Empty for files with no overrides. */
  partColors?: Record<string, string>;
  /**
   * Calibration for the measure tool: millimetres per intrinsic unit, keyed by page number
   * (0 for files without pages). Absent or empty means uncalibrated — which for a 2D file
   * means linear measurement is blocked, and for a 3D file means the format's own unit
   * convention applies instead.
   */
  calibrations?: Record<number, number>;
  /** Which unit measurements are read in on this file. Null until someone chooses. */
  measureUnit?: LengthUnit | null;
}

export interface CommentAttachment {
  storageKey: string;
  filename: string;
  contentType: string;
  size: number;
  url?: string; // resolved presigned URL (populated on fetch)
}

export interface Comment {
  id: string;
  fileId: string;
  userId?: string | null;
  parentCommentId: string | null;
  content: string;
  xPosition: number | null;
  yPosition: number | null;
  /**
   * 3D pin position, in the MODEL's own frame, not the world's — so a pin travels with its
   * object when someone moves or rotates it. Rows written before object placement existed are
   * already correct: they were placed at the identity transform, where the frames coincide.
   */
  worldX: number | null;
  worldY: number | null;
  worldZ: number | null;
  pageNumber: number | null;
  timestamp: number | null;
  author: string;
  createdAt: string;
  snapshotUrl?: string | null;
  attachments?: CommentAttachment[];
  /** Who the comment mentions. Absent on rows fetched before migration 016. */
  mentions?: Mention[];
}

// Legacy per-object markup persistence, matching the CHECK constraint on the `markups` table
// in lib/schema.sql. Nothing reads or writes this today — markup is flattened into a snapshot
// image instead — so this union has drifted behind the live one and is missing newer object
// types (e.g. 'ellipse', 'cloud'). The live list is AnnotationObjectType in
// components/markup/useAnnotationObjects.ts; update both there and in schema.sql together if
// per-object persistence is ever revived.
export interface Markup {
  id: string;
  fileId: string;
  type: 'freehand' | 'line' | 'arrow' | 'rect' | 'text';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
  style: { color: string; strokeWidth: number };
  pageNumber: number | null;
  createdAt: string;
}
