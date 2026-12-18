'use client';

import { useState, useEffect, useCallback } from 'react';
import { FileRecord } from '@/lib/types';
import type { Comment } from '@/lib/types';
import type { ObjectTransform } from '@/lib/objectTransform';
import type { PlaneId, SectionSlots } from '@/lib/crossSection';
import type { PartNode } from '@/lib/model/partTree';
import type { MarkupSelection, ToolType } from '@/components/markup/useAnnotationObjects';
import type { Measurement } from '@/components/markup/useMeasurements';
import type { PendingGesture } from '@/lib/measure/gesture';
import type { LengthUnit } from '@/lib/measure/units';
import { viewerKindFor } from '@/lib/drawingConversion';
import { isPendingCad, opensAsModel } from '@/lib/cadConversion';
import { saveViewerCopy, wantViewerCopy } from '@/lib/model/viewerCopy';
import { walkthroughSignal } from '@/lib/walkthrough/signals';
import ImageViewer, { type ContentTransform } from './ImageViewer';
import VideoViewer from './VideoViewer';
import CadPreparer from './CadPreparer';
import ServerCopyWaiter from './ServerCopyWaiter';
import { useServerCopy } from './useServerCopy';
import { skipsBrowser } from '@/lib/serverCopy';
import dynamic from 'next/dynamic';

const PDFKonvaViewer = dynamic(() => import('./PDFKonvaViewer'), { ssr: false });
const DrawingPreparer = dynamic(() => import('./DrawingPreparer'), { ssr: false });
import type { PDFKonvaViewerHandle } from './PDFKonvaViewer';
import ModelViewer from './ModelViewer';
import type { WorldPin, PinScreenPosition, ModelViewerHandle } from './ModelViewer';
import ModelErrorBoundary from './ModelErrorBoundary';

export type { WorldPin, PinScreenPosition };
export type { ContentTransform };
export type { PDFKonvaViewerHandle };
export type { ModelViewerHandle };

interface ViewerContainerProps {
  file: FileRecord;
  frozen?: boolean;
  commentToolActive?: boolean;
  onSceneClick?: (worldPoint: { x: number; y: number; z: number }, screenPercent: { x: number; y: number }) => void;
  worldPins?: WorldPin[];
  onPinPositionsUpdate?: (positions: Map<string, PinScreenPosition>) => void;
  onTransformChange?: (transform: ContentTransform) => void;
  transform?: ObjectTransform;
  transformMode?: 'translate' | 'rotate' | null;
  onTransformCommit?: (transform: ObjectTransform) => void;
  focalLength?: number;
  sectionSlots?: SectionSlots;
  selectedPlane?: PlaneId | null;
  onSelectPlane?: (id: PlaneId | null) => void;
  // Per-part colour props. Required, matching ModelViewerInner: a caller that forgets one of
  // these should fail to build rather than silently ship a viewer with no colouring opinion.
  partColors: Record<string, string>;
  hiddenParts: string[];
  highlightedPart: string | null;
  onPartsLoaded: (parts: PartNode[], authored: boolean, baseColors: Map<string, string>, partsDropped: boolean) => void;
  onPartPick: (key: string) => void;
  // Measurement props. `measureActive` is 3D-only — PDFKonvaViewer reads the armed tool out of
  // `activeTool` itself. The rest go to whichever surface is on screen; each collects points in
  // its OWN space, which is why `mmPerUnit` reaches the PDF as `mmPerIntrinsicUnit`: for a PDF
  // the file's intrinsic unit is the point, and the viewer converts its page pixels to points.
  measureActive?: boolean;
  onMeasurePoint?: (point: number[], minSeparation: number) => void;
  measurements?: Measurement[];
  pendingMeasurement?: PendingGesture | null;
  /**
   * The live preview's provisional last point, in whichever surface's own space the file is
   * measured in — page pixels for the PDF, the model's frame for 3D. Forwarded to both for the
   * same reason the rest of this group is: one store, two surfaces, and only one of them mounted.
   */
  measureHoverPoint?: number[] | null;
  onMeasureHover?: (point: number[] | null) => void;
  mmPerUnit?: number | null;
  measureUnit?: LengthUnit;
  selectedMeasurementId?: string | null;
  onSelectMeasurement?: (id: string | null) => void;
  /**
   * Erase one measurement, by id — the eraser's route into the measure store. Forwarded to the
   * PDF surface and to the 3D viewer; whichever of them is mounted is the surface this file is
   * measured on, so only one can ever receive it.
   */
  onEraseMeasurement?: (id: string) => void;
  /**
   * True while the eraser is armed. 3D-ONLY, exactly like `measureActive` above and for the
   * same reason: PDFKonvaViewer reads the armed tool out of `activeTool`, which it already
   * receives, while the 3D viewer has no `activeTool` at all.
   *
   * It means something stronger in the 3D branch than on a Konva stage. There the eraser is one
   * more tool on a surface that already owns every press; in the live scene it is a viewport
   * mode that takes the left-drag away from the camera for as long as it is armed. See
   * ModelViewerInner's `eraserOwnsPointer`.
   */
  eraserActive?: boolean;
  // PDF annotation props
  activeTool?: ToolType;
  tagging?: boolean;
  annotating?: boolean;
  /**
   * The markup toolbar's live colour. Required, not defaulted: the portal is this component's
   * only caller and always has one (`drawingColor`), so a `?? fallback` here would be
   * unreachable dead code — and the PDF branch below also hands this to the measure preview
   * (`measurePreviewColor`), where an unreachable fallback disagreeing with the toolbar's real
   * default would be worse than merely dead: it would break the one property that prop exists
   * to guarantee, that the preview ink matches the committed ink.
   */
  color: string;
  strokeWidth?: number;
  fileId?: string;
  onCommentPlace?: (x: number, y: number, pageNumber: number) => void;
  comments?: Comment[];
  activeCommentId?: string | null;
  onCommentPinClick?: (comment: Comment) => void;
  pdfViewerRef?: React.Ref<PDFKonvaViewerHandle>;
  modelViewerRef?: React.Ref<ModelViewerHandle>;
  pendingCommentId?: string | null;
  /**
   * Fired once this file is actually on screen — decoded, rendered, measured —
   * or once it definitively cannot be. The page holds ONE loading indicator up
   * until then. Every branch below must report it; a branch that forgets leaves
   * the indicator covering content that has already arrived.
   */
  onReady?: () => void;
  onObjectCreated?: () => void;
  onSelectionChange?: (selection: MarkupSelection | null) => void;
  /** PDF only: the visible page, reported as it changes. Ignored by every other viewer. */
  onPageChange?: (page: number) => void;
  /**
   * DWG/DXF drawings and CAD parts: the converted PDF or GLB now exists; the parent records it on
   * the file. Required: without it the viewer would keep showing the preparing state.
   */
  onDrawingConverted: (fileId: string, convertedStorageKey: string) => void;
  /**
   * A big mesh-format, GLB or glTF file (OBJ, FBX, …, GLB over 100 MB) whose copy is not coming opens in
   * the browser after all (noCopyOutcome in lib/serverCopy.ts): up to BROWSER_FALLBACK_MAX_BYTES (the
   * "200 MB" rule), or at any size when its format's copies are switched off. Above that it shows the
   * failure view instead, as does a mesh-format file whose copy failed for good. The page keeps the
   * answer per file for this visit and passes it back here, so the original loads.
   */
  browserFallback?: boolean;
  onBrowserFallback?: (fileId: string) => void;
}

// Exported: the portal page reuses this as the canonical, positive test for "is this file
// measured on the AnnotationCanvas/Konva surface" — see measuresOnCanvas and measureAvailable
// in app/portal/[id]/page.tsx. Do not fork a second copy of this list there.
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'];
const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.avi', '.mkv'];

/**
 * Files whose converted copy this tab has already stored. The file record on the page still says
 * it has none until the list is fetched again, so without this a second conversion of the same
 * file (the model evicted from the cache, then reopened) would ask to store it again and be
 * refused.
 */
const keptCopies = new Set<string>();

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx === -1) return '';
  return filename.slice(idx).toLowerCase();
}

export default function ViewerContainer({
  file, frozen, commentToolActive, onSceneClick, worldPins, onPinPositionsUpdate, onTransformChange,
  activeTool, tagging, annotating, color, strokeWidth, fileId, onCommentPlace, comments, activeCommentId, onCommentPinClick, pdfViewerRef, modelViewerRef, pendingCommentId, onObjectCreated, onSelectionChange, transform, transformMode, onTransformCommit, focalLength, sectionSlots, selectedPlane, onSelectPlane, onReady,
  partColors, hiddenParts, highlightedPart, onPartsLoaded, onPartPick, onPageChange, onDrawingConverted,
  browserFallback = false, onBrowserFallback,
  measureActive, onMeasurePoint, measurements, pendingMeasurement, measureHoverPoint,
  onMeasureHover, mmPerUnit, measureUnit,
  selectedMeasurementId, onSelectMeasurement, onEraseMeasurement, eraserActive,
}: ViewerContainerProps) {
  const ext = getExtension(file.filename);
  const [url, setUrl] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  // The optimized copy is what the viewer wants whenever one exists; downloads elsewhere
  // still serve file.storageKey, so an uploader always gets their own file back untouched.
  //
  // This branches on convertedStorageKey alone and never on conversionStatus: a
  // client-optimized GLB leaves conversion_status NULL, because that column means "a
  // CloudConvert job reached this state" and nothing else.
  const viewerKey = file.convertedStorageKey ?? file.storageKey;
  // Kept per viewerKey, like shownKey and failedKey below: this component is not remounted per file, so a
  // plain flag would carry one file's failure into the next file's first render.
  const error = errorKey === viewerKey;
  // A DWG/DXF is shown through its converted PDF; until that exists it is 'drawing'.
  const kind = viewerKindFor(file.filename, file.convertedStorageKey);
  // A CAD file (SolidWorks, Inventor, …) is shown through its GLB; until that exists it is pending.
  const pendingCad = isPendingCad(file.filename, file.convertedStorageKey);
  // No `kind` value means 3D (images and video are 'other' too): the render below asks the same question.
  const isModel = opensAsModel(file.filename, file.convertedStorageKey);
  // A file over 100 MB with no copy yet that this tab never fetches or converts: STEP / IGES / BREP, or
  // a mesh-format, GLB or glTF file (lib/serverCopy.ts, skipsBrowser). The viewer waits for the server
  // copy instead. A mesh-format, GLB or glTF file with no copy coming opens in the browser after all
  // (browserFallback), when noCopyOutcome allows it: up to BROWSER_FALLBACK_MAX_BYTES, or copies switched
  // off.
  const skipBrowser = skipsBrowser(file.filename, file.fileSize, file.convertedStorageKey) && !browserFallback;

  // Fetch presigned URL
  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setErrorKey(null);
    if (kind === 'drawing' || pendingCad || skipBrowser) return;

    fetch(`/api/files/url?key=${encodeURIComponent(viewerKey)}`)
      .then(res => {
        if (!res.ok) throw new Error('Failed to get file URL');
        return res.json();
      })
      .then(data => {
        if (!cancelled) setUrl(data.url);
      })
      .catch(() => {
        if (cancelled) return;
        setErrorKey(viewerKey);
        // The walkthrough moves a 3D model that cannot load to the PDF, and skips a step whose PDF
        // cannot load either. Once per failure: here, never from render.
        walkthroughSignal({ name: 'viewer-load-failed', model: isModel });
      });
    return () => {
      cancelled = true;
    };
  }, [viewerKey, kind, pendingCad, isModel, skipBrowser]);

  // A STEP / IGES / BREP file with no stored copy is tessellated in this tab. If this person is the
  // one allowed to store it (the server's verdict), keep the first success, so no later open by
  // anyone has to convert it again. See lib/model/viewerCopy.ts.
  //
  // Deliberately NO withdrawal on cleanup: useLoader keeps converting after the viewer moves on to
  // another file, and that result is just as worth keeping. A registration is one closure, removed
  // the moment it is used.
  const canSaveViewerCopy = !!file.canSaveViewerCopy;
  const copyFileId = file.id;
  const copyFilename = file.filename;
  useEffect(() => {
    if (!url || skipBrowser || !canSaveViewerCopy || keptCopies.has(copyFileId)) return;
    wantViewerCopy(url, (glb) => {
      void saveViewerCopy(copyFileId, glb).then((outcome) => {
        if (outcome === 'saved') {
          keptCopies.add(copyFileId);
          console.info(`Kept the converted copy of ${copyFilename}; it opens without converting from now on.`);
        } else {
          console.warn(`Could not keep the converted copy of ${copyFilename} (${outcome}); it will convert again next time.`);
        }
      });
    });
  }, [url, skipBrowser, canSaveViewerCopy, copyFileId, copyFilename]);

  // A file that wants a server copy and has none yet (wantsServerCopy: a STEP / IGES / BREP file, or a
  // mesh-format, GLB or glTF file over 100 MiB): ask the server to make one (lib/serverCopy.ts) and, if
  // the browser's own conversion fails while a copy is coming, wait for the copy instead of showing the
  // error. A mesh-format, GLB or glTF file with no copy coming goes back to the browser (onNoCopy) when
  // noCopyOutcome allows it (up to BROWSER_FALLBACK_MAX_BYTES, or copies switched off). What reached the
  // screen, or failed, is kept per viewerKey, so the copy's own load starts clean in the very render its
  // key appears.
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const copyView = useServerCopy({
    fileId: file.id,
    filename: file.filename,
    fileSize: file.fileSize,
    convertedStorageKey: file.convertedStorageKey,
    modelShown: shownKey === viewerKey,
    browserFailed: failedKey === viewerKey,
    skipBrowser,
    onNoCopy: onBrowserFallback ? () => onBrowserFallback(file.id) : undefined,
    onCopy: (convertedKey) => onDrawingConverted(file.id, convertedKey),
  });
  const handleModelReady = useCallback(() => {
    setShownKey(viewerKey);
    onReady?.();
  }, [viewerKey, onReady]);

  // Two dead ends that no viewer will ever report on: we could not get a URL,
  // or nothing here can open this format. Both are finished states, so release
  // the indicator — otherwise it covers the very message explaining why there
  // is nothing to see.
  const isViewable =
    IMAGE_EXTENSIONS.includes(ext) ||
    VIDEO_EXTENSIONS.includes(ext) ||
    kind !== 'other' ||
    opensAsModel(file.filename, file.convertedStorageKey) ||
    pendingCad;
  // Reported one tick late: the page resets its indicator for a newly selected file in an effect of
  // its own, which React runs after this child's effect in the same commit and which would undo an
  // immediate report. viewerKey re-reports when one such file follows another, since this component
  // is not remounted per file.
  useEffect(() => {
    if (!(error || !isViewable || skipBrowser)) return;
    const timer = setTimeout(() => onReady?.(), 0);
    return () => clearTimeout(timer);
  }, [error, isViewable, skipBrowser, viewerKey, onReady]);

  if (kind === 'drawing') {
    return (
      <DrawingPreparer
        key={file.id}
        fileId={file.id}
        onConverted={(convertedKey) => onDrawingConverted(file.id, convertedKey)}
        onReady={onReady}
      />
    );
  }

  if (pendingCad) {
    return (
      <CadPreparer
        key={file.id}
        fileId={file.id}
        filename={file.filename}
        onConverted={(convertedKey) => onDrawingConverted(file.id, convertedKey)}
        onReady={onReady}
      />
    );
  }

  // Too large for the browser to try: wait for the server's copy. When it lands, onCopy records it on
  // the file, skipBrowser turns false, and the model opens from the copy like any other. A mesh-format,
  // GLB or glTF file with no copy coming turns skipBrowser false through browserFallback instead, and its
  // original loads, unless it is over BROWSER_FALLBACK_MAX_BYTES with its copies switched on, or is a
  // mesh-format file whose copy failed for good: then it stays here and shows the failure.
  if (skipBrowser) {
    return <ServerCopyWaiter view={copyView === 'idle' ? 'waiting' : copyView} large />;
  }

  if (error) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <p className="text-red-500">Failed to load file</p>
      </div>
    );
  }

  // Nothing is rendered while the presigned URL is in flight. This used to be a
  // second, smaller cube: the page's indicator ended, this one started, and the
  // handover read as the animation stopping short. The page's one covers it.
  if (!url) return null;

  if (IMAGE_EXTENSIONS.includes(ext)) return <ImageViewer url={url} onTransformChange={onTransformChange} onReady={onReady} />;
  if (VIDEO_EXTENSIONS.includes(ext)) return <VideoViewer url={url} frozen={frozen} onReady={onReady} />;
  if (kind === 'pdf') {
    return (
      <PDFKonvaViewer
        handleRef={pdfViewerRef}
        url={url}
        fileId={fileId || file.id}
        activeTool={activeTool ?? 'pointer'}
        tagging={tagging}
        annotating={annotating}
        color={color}
        strokeWidth={strokeWidth ?? 4}
        onCommentPlace={onCommentPlace ?? (() => {})}
        comments={comments ?? []}
        activeCommentId={activeCommentId ?? null}
        onCommentPinClick={onCommentPinClick ?? (() => {})}
        pendingCommentId={pendingCommentId}
        onObjectCreated={onObjectCreated}
        onSelectionChange={onSelectionChange}
        onReady={onReady}
        onPageChange={onPageChange}
        measurements={measurements}
        pendingMeasurement={pendingMeasurement}
        onMeasurePoint={onMeasurePoint}
        measureHoverPoint={measureHoverPoint}
        onMeasureHover={onMeasureHover}
        mmPerIntrinsicUnit={mmPerUnit}
        measureUnit={measureUnit}
        selectedMeasurementId={selectedMeasurementId}
        onSelectMeasurement={onSelectMeasurement}
        onEraseMeasurement={onEraseMeasurement}
      />
    );
  }
  if (failedKey === viewerKey && copyView !== 'idle') {
    return <ServerCopyWaiter view={copyView} />;
  }

  if (opensAsModel(file.filename, file.convertedStorageKey)) {
    return (
      // key={viewerKey}: forces a remount on file switch instead of relying on
      // the `!url` gate above to unmount the failed boundary first — a future
      // refactor (e.g. keeping the last frame visible while loading) could drop
      // that gate silently. It also closes the single-frame window where stale
      // fallback content could otherwise show before the url-fetch effect fires.
      <ModelErrorBoundary
        key={viewerKey}
        onReady={onReady}
        // Without this a failed load stays cached under this url for the rest of the hour, and the
        // file fails instantly on every reopen without trying. ModelViewerInner is already loaded
        // by the time anything inside it has failed, so this import resolves from cache.
        onFailed={() => {
          setFailedKey(viewerKey);
          void import('./ModelViewerInner')
            .then((viewer) => viewer.forgetFailedModel(url))
            .catch(() => {});
        }}
      >
        <ModelViewer
          url={url}
          bytes={file.fileSize}
          commentToolActive={commentToolActive}
          onSceneClick={onSceneClick}
          worldPins={worldPins}
          onPinPositionsUpdate={onPinPositionsUpdate}
          handleRef={modelViewerRef}
          transform={transform}
          transformMode={transformMode}
          onTransformCommit={onTransformCommit}
          focalLength={focalLength}
          sectionSlots={sectionSlots}
          selectedPlane={selectedPlane}
          onSelectPlane={onSelectPlane}
          onReady={handleModelReady}
          partColors={partColors}
          hiddenParts={hiddenParts}
          highlightedPart={highlightedPart}
          onPartsLoaded={onPartsLoaded}
          onPartPick={onPartPick}
          measureActive={measureActive}
          onMeasurePoint={onMeasurePoint}
          measurements={measurements}
          pendingMeasurement={pendingMeasurement}
          measureHoverPoint={measureHoverPoint}
          onMeasureHover={onMeasureHover}
          // The same markup colour PDFKonvaViewer is handed above, and the same value the
          // portal stamps on a committed measurement.
          measurePreviewColor={color}
          mmPerUnit={mmPerUnit}
          measureUnit={measureUnit}
          selectedMeasurementId={selectedMeasurementId}
          onSelectMeasurement={onSelectMeasurement}
          // The eraser, as a viewport mode. Both halves go over together on purpose: the viewer
          // folds them into one condition (`eraserOwnsPointer`) and arms nothing without a
          // handler to send a deletion to, so a caller cannot take the camera away and then
          // erase nothing.
          eraserActive={eraserActive}
          onEraseMeasurement={onEraseMeasurement}
        />
      </ModelErrorBoundary>
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center">
      <p className="text-gray-500">
        Unsupported file type: <span className="font-mono">{ext || 'unknown'}</span>
      </p>
    </div>
  );
}
