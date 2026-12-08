'use client';

import { useState, useEffect, useRef, useCallback, useImperativeHandle, type Ref } from 'react';
import { Stage, Layer, Rect, Image as KonvaImage, Text, Circle, Group } from 'react-konva';
import type Konva from 'konva';
import { pdfjs } from 'react-pdf';
import type { Comment } from '@/lib/types';
import { buildTagNumbers } from '@/lib/tagNumbers';
import { useMarqueeSelect } from '@/components/markup/useMarqueeSelect';
import { useAnnotationObjects, isMeasureTool, type AnnTool, type MarkupSelection, type ToolType } from '@/components/markup/useAnnotationObjects';
import AnnotationObjects from '@/components/markup/AnnotationObjects';
import { hitObjectId } from '@/components/markup/textNode';
import MeasureObjects from '@/components/markup/MeasureObjects';
import type { Measurement } from '@/components/markup/useMeasurements';
import type { PendingGesture } from '@/lib/measure/gesture';
import { DEFAULT_LENGTH_UNIT, type LengthUnit } from '@/lib/measure/units';
import { PDF_RENDER_SCALE, pointsPerStagePixel } from '@/lib/measure/space';
import { snapMeasurePoint } from '@/lib/measure/snap';
import CanvasTextEditor from '@/components/markup/CanvasTextEditor';
import TextStyleBar from '@/components/markup/TextStyleBar';
import { useMarkupText } from '@/components/markup/useMarkupText';
import { useNodesScreenRect } from '@/components/markup/useNodesScreenRect';
import { paletteForComment } from '@/lib/commentColors';
import { ERASER_CURSOR } from '@/lib/cursors';
import { walkthroughSignal } from '@/lib/walkthrough/signals';
import { matteRectForStage, PDF_MATTE } from '@/lib/markup/matte';
import { sweepPoints } from '@/lib/markup/eraseSweep';
import PageArrows from './pdf/PageArrows';
import PdfScrollView, { type PdfScrollViewHandle } from './pdf/PdfScrollView';
import PdfSidebar from './pdf/PdfSidebar';
import { usePageSizes } from './pdf/usePageSizes';
import {
  browserStorage,
  commentJumpTarget,
  effectiveMode,
  isPointHidden,
  PIN_MARGIN,
  readStoredMode,
  stagePosCentring,
  writeStoredMode,
} from '@/lib/pdf/viewMode';
import { intersectRect, needsDetail, snapOutward, type Rect as PageRect } from '@/lib/pdf/detailTile';
import { isRenderCancelled, releaseCanvas, renderPageRegion, type PageRenderJob } from '@/lib/pdf/pageRender';

pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

/** Redraw the visible part sharp this long after the last zoom/pan (matches PdfScrollView's SETTLE_MS). */
const DETAIL_SETTLE_MS = 150;

export interface PDFKonvaViewerHandle {
  captureSnapshot: () => string | null;
  getCurrentPage: () => number;
  clearDrawings: () => void;
  hasObjects: () => boolean;
  insertImage: (file: File) => void;
  applyStyleToSelection: (patch: { color?: string; strokeWidth?: number }) => void;
}

interface PDFKonvaViewerProps {
  url: string;
  fileId: string;
  activeTool: ToolType;
  color: string;
  strokeWidth: number;
  onCommentPlace: (x: number, y: number, pageNumber: number) => void;
  tagging?: boolean;
  annotating?: boolean;
  comments: Comment[];
  activeCommentId: string | null;
  onCommentPinClick: (comment: Comment) => void;
  // Imperative handle passed as a prop (next/dynamic drops `ref`, so we cannot use forwardRef here)
  handleRef?: Ref<PDFKonvaViewerHandle>;
  // Id of the not-yet-posted tag being placed, rendered as a distinct preview pin
  pendingCommentId?: string | null;
  onObjectCreated?: () => void;
  onSelectionChange?: (selection: MarkupSelection | null) => void;
  /**
   * Fired ONCE, when the first page has rendered or the document failed to
   * load. Deliberately not re-fired on page changes: the viewport's loading
   * indicator means "this file is not on screen yet", and paging through a
   * document that is already open is not that.
   */
  onReady?: () => void;
  /**
   * Fires whenever the visible page changes, and once for the page this viewer opens on, so
   * callers can resolve per-page calibration. `getCurrentPage()` on the handle is a pull, not
   * a subscription, so anything that must RENDER from the current page needs this instead.
   */
  onPageChange?: (page: number) => void;
  // Measurement props. The session store lives in the portal page, not here, because one
  // measure session spans every surface and the calibrate flow reads its committed span from
  // there. This viewer only collects points in its own page space and draws what it is given.
  //
  // Deliberately NOT part of the markup object model: a measurement has no colour and no stroke
  // width, so none of this ever reaches `onSelectionChange` or `applyStyleToSelection`. The
  // ERASER is the one crossing point, and it goes through `onEraseMeasurement` below rather than
  // through the markup store — see `eraseAt`.
  measurements?: Measurement[];
  pendingMeasurement?: PendingGesture | null;
  /**
   * A measure click, in PAGE pixels with a 3-pixel minimum separation. Same signature as the
   * 3D surface's, so the store never learns which surface called it.
   */
  onMeasurePoint?: (point: number[], minSeparation: number) => void;
  /**
   * The cursor, in PAGE pixels, while a gesture is pending — drawn as a provisional last point
   * so the leg and its running value follow the pointer between clicks.
   */
  measureHoverPoint?: number[] | null;
  /**
   * Reports the cursor in PAGE pixels on every mouse move while a gesture is pending, and null
   * when it resolves to nothing. The same `getPageCoords` the measure CLICK uses, so the
   * previewed point and the committed one can never land in different places.
   */
  onMeasureHover?: (point: number[] | null) => void;
  /**
   * Millimetres per PDF POINT for the visible page, or null while the page is uncalibrated.
   * Points, not rendered pixels — see PDF_RENDER_SCALE.
   */
  mmPerIntrinsicUnit?: number | null;
  measureUnit?: LengthUnit;
  selectedMeasurementId?: string | null;
  onSelectMeasurement?: (id: string | null) => void;
  /**
   * Erase one measurement, by id. The eraser's only route into the measure store: `eraseAt`
   * sends a `measure-` id here and an `obj-` id to this viewer's own markup store, so one sweep
   * clears both kinds.
   *
   * A host that renders `measurements` here MUST pass this. Without it a press with the eraser
   * armed leaves the dimension standing, and — because the measure layer now listens for the
   * eraser too — MeasureObjects' own onClick selects it on the following mouseup instead, which
   * is the opposite of what the gesture meant.
   */
  onEraseMeasurement?: (id: string) => void;
}

function PDFKonvaViewer(
    { url, activeTool, color, strokeWidth, onCommentPlace, tagging = false, annotating = false, comments, activeCommentId, onCommentPinClick, handleRef, pendingCommentId, onObjectCreated, onSelectionChange, onReady, onPageChange,
      measurements = [], pendingMeasurement = null, onMeasurePoint, measureHoverPoint = null,
      onMeasureHover, mmPerIntrinsicUnit = null,
      measureUnit = DEFAULT_LENGTH_UNIT, selectedMeasurementId = null, onSelectMeasurement,
      onEraseMeasurement }: PDFKonvaViewerProps
  ) {
    // PDF state
    const [pdfDoc, setPdfDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
    const [pageImage, setPageImage] = useState<HTMLImageElement | null>(null);
    // Which page `pageImage`/`pageSize` were rendered for. On a page turn `currentPage` moves at once
    // but those (and the zoom/pan) still describe the previous sheet until the new base loads; the
    // detail render must only run, and only be shown, once the two agree.
    const [pageImagePage, setPageImagePage] = useState(0);
    const [pageSize, setPageSize] = useState({ width: 0, height: 0 });
    const [numPages, setNumPages] = useState(0);
    const [currentPage, setCurrentPage] = useState(1);
    const [loading, setLoading] = useState(true);
    // Sidebar open = scroll mode, closed = single-page (lib/pdf/viewMode.ts). Seeded from the
    // remembered choice; this component is client-only (ssr:false in ViewerContainer), so storage
    // can be read in the initializer.
    const [sidebarOpen, setSidebarOpen] = useState(() => readStoredMode(browserStorage()) === 'scroll');
    // A markup or measure session always runs single-page — a markup snapshot is one page — and the
    // view returns to scroll mode on its own when the session ends.
    const mode = effectiveMode({ sidebarOpen, numPages, annotating });
    const pageSizes = usePageSizes(pdfDoc);
    const scrollViewRef = useRef<PdfScrollViewHandle>(null);
    const [scrollScale, setScrollScale] = useState(1);
    // onReady is a one-shot, and announceReady must be stable: the effects that
    // call it also load the document and render the page, so anything that
    // changed its identity would re-run those. Holding the callback in a ref
    // keeps the dependency list honest instead of silenced — a caller that
    // passes an inline arrow cannot make this refetch the PDF every render.
    const readyFired = useRef(false);
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;
    const announceReady = useCallback(() => {
      if (readyFired.current) return;
      readyFired.current = true;
      onReadyRef.current?.();
    }, []);

    // Report the visible page upward. Held in a ref and depended on by `currentPage` ALONE for
    // the same reason announceReady is: a caller passing an inline arrow must not be able to
    // make this fire on every one of its own re-renders. Fires on mount too, which is how the
    // page the document opens on gets reported without a second code path.
    const onPageChangeRef = useRef(onPageChange);
    onPageChangeRef.current = onPageChange;
    useEffect(() => {
      onPageChangeRef.current?.(currentPage);
    }, [currentPage]);

    // Container sizing
    const containerRef = useRef<HTMLDivElement>(null);
    const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });

    // Konva stage
    const stageRef = useRef<Konva.Stage>(null);
    // The measurement layer, so a pointer press can ask whether it landed on a dimension. Identity
    // rather than a name selector: `node.getLayer()` walks to the owning Layer (Stage.getLayer()
    // returns null, Layer.getLayer() returns itself), so one `!==` covers the stage, the markup
    // layer, the pins and anything added later, with no string to keep in sync.
    const measureLayerRef = useRef<Konva.Layer>(null);
    const [stageScale, setStageScale] = useState(1);
    const [stagePos, setStagePos] = useState({ x: 0, y: 0 });
    // The sizes the current `stageScale`/`stagePos` were last fitted to. The fit effect sets them from
    // an effect, so in the commit that brings a new page size, other effects still see the previous
    // values; the comment jump waits until this matches.
    const [fitted, setFitted] = useState<{ pageSize: { width: number; height: number }; containerSize: { width: number; height: number } } | null>(null);
    // The on-screen part of the page, redrawn at screen resolution once zoom/pan settles
    // (lib/pdf/detailTile.ts). `rect` is in PAGE pixels, so it stays aligned through later zooms
    // and pans and is only stretched until the next one lands. Tagged with its page so a page
    // turn never shows another sheet's pixels.
    const [detail, setDetail] = useState<{ canvas: HTMLCanvasElement; page: number; rect: PageRect } | null>(null);

    // Shared Konva annotation object model (select/move/scale/rotate/erase)
    const ann = useAnnotationObjects();
    const marquee = useMarqueeSelect(ann);
    const { begin: marqueeBegin, move: marqueeMove, cancel: marqueeCancel } = marquee;
    // Text creation, editing, the floating bar's target and its shortcuts — shared with
    // AnnotationCanvas. Shortcuts only inside a markup session.
    const markupText = useMarkupText(ann, { enabled: annotating, activeTool, onObjectCreated, containerRef });
    const { beginCreate: textBegin, moveCreate: textMove, endCreate: textEnd } = markupText;
    // Where the bar goes: the target texts' box, in this container's pixels (zoom and pan included).
    const barRect = useNodesScreenRect(stageRef, markupText.targetIds, markupText.gesture);

    // Eraser drag state. Refs, not state: this changes on every pointer move and nothing
    // renders from it.
    const erasingRef = useRef(false);
    const lastErasePointRef = useRef<{ x: number; y: number } | null>(null);

    /**
     * Delete whatever object is under `p`. NOTE: container coordinates, not page coordinates
     * — getIntersection walks the stage's hit graph, which already accounts for the zoom and
     * pan that getPageCoords otherwise divides out.
     *
     * Markup AND measurements: one sweep, two stores. See the routing note below.
     */
    const eraseAt = useCallback((stage: Konva.Stage, p: { x: number; y: number }) => {
      // The LEAF shape under the cursor, never the Group wrapping it — which is why every
      // erasable measurement shape carries its own id and not just its Group (see
      // MeasureObjects). A markup text is the one exception: its id is on its Group, and
      // hitObjectId borrows it.
      const id = hitObjectId(stage.getIntersection(p));
      // Konva returns the Transformer's own handles, a comment pin's circle and any other
      // unnamed node too; only our objects carry an id at all.
      if (!id) return;
      // The `obj-` / `measure-` id prefixes are LOAD-BEARING here. They used to be an accident
      // that merely kept the two stores from colliding; erasing now depends on telling them
      // apart, because one sweep feeds both. Both prefixes are single-sourced —
      // `useAnnotationObjects` mints every `obj-N`, `useMeasurements` every `measure-N` — and
      // must stay distinct. Anything else with an id would fall to `deleteObject`, which filters
      // `ann.objects` by id and so no-ops on an id it did not mint.
      if (id.startsWith('measure-')) onEraseMeasurement?.(id);
      else ann.deleteObject(id);
    }, [ann, onEraseMeasurement]);

    const stopErasing = useCallback(() => {
      erasingRef.current = false;
      lastErasePointRef.current = null;
    }, []);

    // Selection-vs-tool contract: clear the selection when the active tool changes to a
    // non-pointer tool, so Transformer handles don't linger over a previously selected object
    // while a draw/eraser tool is active.
    useEffect(() => {
      if (activeTool !== 'pointer') ann.setSelectedId(null);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTool]);

    // Delete/Backspace removes the selected annotation object during a session (not while typing).
    useEffect(() => {
      if (!annotating) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Delete' && e.key !== 'Backspace') return;
        const el = document.activeElement as HTMLElement | null;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
        // A text open in the editor is never deleted from under it — focus may have Tabbed to a
        // bar button, where Backspace is no longer typing.
        if (markupText.editingId) return;
        if (ann.selectedIds.length) { e.preventDefault(); ann.deleteSelected(); }
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [annotating, ann.selectedIds, ann.deleteSelected, markupText.editingId]);

    // Depend on the FIELDS, never on `sel` itself: `selectedObject` is derived with `find`, so it
    // is a fresh object every render. Depending on its identity would fire this effect on every
    // render, push state up to the portal page, and re-render forever.
    //
    // The same loop exists from the other end: `onSelectionChange` is in this dependency array,
    // so the caller MUST pass a `useCallback`-stable reference. An inline arrow function there
    // re-subscribes this effect on every render and reintroduces exactly the same cycle.
    // toolbarObject, not selectedObject: in a mixed selection the toolbar reflects a shape, so
    // the stroke picker (hidden for text) stays available for the shapes it would restyle.
    const sel = ann.toolbarObject;
    const selType = sel?.type ?? null;
    const selColor = sel?.color ?? null;
    const selStroke = sel?.strokeWidth ?? null;
    useEffect(() => {
      onSelectionChange?.(
        selType !== null && selColor !== null && selStroke !== null
          ? { type: selType, color: selColor, strokeWidth: selStroke }
          : null
      );
    }, [selType, selColor, selStroke, onSelectionChange]);

    // insertImage can arrive before the page it lands on has rendered (the portal starts the
    // session and inserts in one tick, and from scroll mode that tick is also the switch to
    // single-page): park the image until `pageSize` is known.
    const pageSizeRef = useRef(pageSize);
    pageSizeRef.current = pageSize;
    const pendingImageRef = useRef<{ src: string; im: HTMLImageElement } | null>(null);
    const placeImage = useCallback((src: string, im: HTMLImageElement) => {
      const { width: pw, height: ph } = pageSizeRef.current;
      const scale = Math.min((pw * 0.5) / im.width, (ph * 0.5) / im.height, 1);
      const w = im.width * scale;
      const h = im.height * scale;
      ann.addImage({ x: (pw - w) / 2, y: (ph - h) / 2 }, src, w, h);
    }, [ann]);
    useEffect(() => {
      const p = pendingImageRef.current;
      if (!p || !pageSize.width) return;
      pendingImageRef.current = null;
      placeImage(p.src, p.im);
    }, [pageSize, placeImage]);
    // A session that ends before the page rendered must not leave the image parked for the next one.
    useEffect(() => { if (!annotating) pendingImageRef.current = null; }, [annotating]);
    // Scroll mode: the pin's own page becomes the current page, so the portal's markup session opens there.
    const placeFromScroll = useCallback((x: number, y: number, page: number) => {
      setCurrentPage(page);
      onCommentPlace(x, y, page);
    }, [onCommentPlace]);

    // Ref handle (attached to the `handleRef` prop, not React `ref` — see note on props)
    useImperativeHandle(handleRef, () => ({
      captureSnapshot: () => {
        const stage = stageRef.current;
        if (!stage) return null;
        // See Task 10 Step 5: the edited object's node is hidden, and setEditingId is a state
        // update that will not have applied by the time toDataURL runs below.
        if (markupText.editingId) (stage.findOne(`#${markupText.editingId}`) as Konva.Node | undefined)?.visible(true);
        markupText.setEditingId(null);
        stage.find('Transformer').forEach((t) => (t as Konva.Transformer).nodes([]));
        stage.draw();
        const url = stage.toDataURL({ pixelRatio: 2, mimeType: 'image/jpeg', quality: 0.88 });
        ann.setSelectedId(null);
        return url;
      },
      getCurrentPage: () => currentPage,
      clearDrawings: () => { markupText.setEditingId(null); ann.clear(); },
      hasObjects: () => ann.hasObjects(),
      insertImage: (file: File) => {
        const reader = new FileReader();
        reader.onload = () => {
          const src = reader.result as string;
          const im = new window.Image();
          im.onload = () => {
            if (!pageSizeRef.current.width) {
              pendingImageRef.current = { src, im };
              return;
            }
            placeImage(src, im);
          };
          im.src = src;
        };
        reader.readAsDataURL(file);
      },
      applyStyleToSelection: (patch) => {
        ann.applyStyleToSelected(patch);
      },
    }));

    // Load PDF document
    useEffect(() => {
      let cancelled = false;
      setLoading(true);
      const loadDoc = async () => {
        try {
          const doc = await pdfjs.getDocument(url).promise;
          if (cancelled) return;
          setPdfDoc(doc);
          setNumPages(doc.numPages);
        } catch (err) {
          console.error('Failed to load PDF:', err);
          // Without this the document-level failure left `loading` true for
          // ever: the spinner spun on a PDF that was never going to arrive, and
          // nothing downstream could tell the difference between "still coming"
          // and "gave up".
          if (!cancelled) {
            setLoading(false);
            announceReady();
            // The walkthrough skips a step that has nothing to show on (a PDF is its last resort).
            walkthroughSignal({ name: 'viewer-load-failed', model: false });
          }
        }
      };
      loadDoc();
      return () => { cancelled = true; };
    }, [url, announceReady]);

    // Render current page to image
    useEffect(() => {
      // Scroll mode draws its own pages; rendering this one too would redo a 2× page on every
      // page the scroll passes.
      if (!pdfDoc || mode !== 'single') return;
      let cancelled = false;
      setLoading(true);

      const renderPage = async () => {
        try {
          const page = await pdfDoc.getPage(currentPage);
          // The shared constant, never a literal 2: a PDF's intrinsic unit is the POINT
          // (1/72") and this is the only thing standing between a page pixel and one. A
          // calibration stored against rendered pixels is wrong by exactly this factor, on
          // every reading, and nothing throws.
          const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });

          const offscreen = document.createElement('canvas');
          offscreen.width = viewport.width;
          offscreen.height = viewport.height;
          const ctx = offscreen.getContext('2d')!;

          await page.render({ canvasContext: ctx, viewport, canvas: offscreen } as never).promise;
          if (cancelled) return;

          const img = new window.Image();
          img.src = offscreen.toDataURL();
          img.onload = () => {
            if (cancelled) return;
            setPageImage(img);
            setPageImagePage(currentPage);
            setPageSize({ width: viewport.width, height: viewport.height });
            setLoading(false);
            announceReady();
          };
        } catch (err) {
          console.error('Failed to render page:', err);
          if (!cancelled) {
            setLoading(false);
            announceReady();
          }
        }
      };
      renderPage();
      return () => { cancelled = true; };
    }, [pdfDoc, currentPage, announceReady, mode]);

    // Detail render (single-page). Runs SETTLE_MS after the last zoom/pan/resize; a newer change
    // cancels it. Skipped when the base is already at screen density (fit zoom).
    useEffect(() => {
      if (!pdfDoc || mode !== 'single' || !pageImage || pageImagePage !== currentPage || !pageSize.width || !containerSize.width) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const displayWidth = pageSize.width * stageScale;
      // The base image is pageSize.width bitmap pixels wide (rendered at PDF_RENDER_SCALE).
      if (!needsDetail(pageSize.width, displayWidth, dpr)) {
        setDetail(null);
        return;
      }
      const visible = intersectRect(
        { x: 0, y: 0, width: containerSize.width, height: containerSize.height },
        { x: stagePos.x, y: stagePos.y, width: displayWidth, height: pageSize.height * stageScale },
      );
      if (!visible) return;
      // Snap in CONTAINER coordinates (screen pixels) so the tile's device-pixel grid lines up with the
      // screen's, then move to page-relative CSS px (fractional once the stage is panned off-grid).
      const snapped = snapOutward(visible, dpr);
      const region = { x: snapped.x - stagePos.x, y: snapped.y - stagePos.y, width: snapped.width, height: snapped.height };
      const page = pageImagePage;
      let cancelled = false;
      let job: PageRenderJob | null = null;
      const t = setTimeout(() => {
        pdfDoc
          .getPage(page)
          .then((pg) => {
            if (cancelled) return;
            const canvas = document.createElement('canvas');
            job = renderPageRegion(pg, canvas, region, displayWidth, dpr);
            return job.promise.then(() => {
              if (cancelled) {
                releaseCanvas(canvas);
                return;
              }
              setDetail({
                canvas,
                page,
                rect: { x: region.x / stageScale, y: region.y / stageScale, width: region.width / stageScale, height: region.height / stageScale },
              });
            });
          })
          .catch((err) => {
            if (cancelled || isRenderCancelled(err)) return;
            console.error('Failed to render PDF detail:', err);
          });
      }, DETAIL_SETTLE_MS);
      return () => {
        cancelled = true;
        clearTimeout(t);
        job?.cancel();
      };
    }, [pdfDoc, mode, pageImage, pageImagePage, pageSize, containerSize, stageScale, stagePos, currentPage]);

    // Free a replaced or dropped detail canvas once the stage no longer draws it.
    useEffect(() => {
      const c = detail?.canvas ?? null;
      return () => releaseCanvas(c);
    }, [detail]);

    // Leaving single-page mode drops the rendered page, so coming back never flashes a stale sheet
    // and nothing sized from `pageSize` (insertImage, the fit) can use another page's dimensions.
    useEffect(() => {
      if (mode !== 'scroll') return;
      setPageImage(null);
      setPageImagePage(0);
      setDetail(null);
      setPageSize({ width: 0, height: 0 });
    }, [mode]);

    // Fit page to container when page or container changes
    useEffect(() => {
      if (!pageSize.width || !pageSize.height || !containerSize.width || !containerSize.height) return;
      const scaleX = containerSize.width / pageSize.width;
      const scaleY = containerSize.height / pageSize.height;
      const fitScale = Math.min(scaleX, scaleY, 1);
      setStageScale(fitScale);
      setStagePos({
        x: (containerSize.width - pageSize.width * fitScale) / 2,
        y: (containerSize.height - pageSize.height * fitScale) / 2,
      });
      setFitted({ pageSize, containerSize });
    }, [pageSize, containerSize]);

    // Clicking a tagged comment (panel, pin or Brief citation) brings its page and pin into view.
    // Once per activeCommentId: paging away afterwards is never undone. Waits — without marking
    // the comment handled — for the document, the comments and the page layout to exist, which
    // is how a Brief citation that switched files still lands. A markup/measure session locks the
    // page, so a click during one is marked handled and ignored.
    const jumpedForRef = useRef<string | null>(null);
    useEffect(() => {
      if (!activeCommentId) {
        jumpedForRef.current = null;
        return;
      }
      if (jumpedForRef.current === activeCommentId) return;
      if (annotating) {
        jumpedForRef.current = activeCommentId;
        return;
      }
      const comment = comments.find((c) => c.id === activeCommentId);
      if (!comment || !numPages) return; // not loaded yet: try again when it is
      const target = commentJumpTarget(comment, numPages);
      if (!target) {
        jumpedForRef.current = activeCommentId;
        return;
      }
      if (mode === 'scroll') {
        if (!pageSizes) return; // the scroll view mounts once page sizes exist
        scrollViewRef.current?.revealPoint(target.page, target.xPct, target.yPct);
      } else if (target.page !== currentPage) {
        // A page turn re-fits the whole sheet (the fit effect above), so the pin is on screen.
        setCurrentPage(target.page);
      } else {
        // Page not laid out yet — or `pageSize` / the stage still describe another sheet, or were fitted
        // by an effect that has not committed (`fitted`): try again when they have.
        if (!pageSize.width || !containerSize.width) return;
        if (pageImagePage !== currentPage) return;
        if (fitted?.pageSize !== pageSize || fitted.containerSize !== containerSize) return;
        const sx = stagePos.x + (target.xPct / 100) * pageSize.width * stageScale;
        const sy = stagePos.y + (target.yPct / 100) * pageSize.height * stageScale;
        // The whole sheet already on screen (e.g. at fit): every pin is visible, even one inside
        // PIN_MARGIN of the edge — panning would only shove part of the page into the matte.
        // Half a pixel of slack: the fit puts the page edge exactly on the container's, give or take float noise.
        const pageFullyVisible =
          stagePos.x >= -0.5 &&
          stagePos.y >= -0.5 &&
          stagePos.x + pageSize.width * stageScale <= containerSize.width + 0.5 &&
          stagePos.y + pageSize.height * stageScale <= containerSize.height + 0.5;
        if (!pageFullyVisible && isPointHidden(sx, sy, containerSize.width, containerSize.height, PIN_MARGIN)) {
          setStagePos(stagePosCentring({
            xPct: target.xPct,
            yPct: target.yPct,
            pageWidth: pageSize.width,
            pageHeight: pageSize.height,
            scale: stageScale,
            containerWidth: containerSize.width,
            containerHeight: containerSize.height,
          }));
        }
      }
      jumpedForRef.current = activeCommentId;
    }, [activeCommentId, annotating, comments, numPages, mode, pageSizes, currentPage, pageImagePage, pageSize, containerSize, fitted, stagePos, stageScale]);

    // Container resize observer
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      const observer = new ResizeObserver(([entry]) => {
        setContainerSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      });
      observer.observe(container);
      return () => observer.disconnect();
    }, []);

    // Coordinate helpers
    const getPageCoords = useCallback((stage: Konva.Stage): { x: number; y: number } | null => {
      const pointer = stage.getPointerPosition();
      if (!pointer) return null;
      return {
        x: (pointer.x - stagePos.x) / stageScale,
        y: (pointer.y - stagePos.y) / stageScale,
      };
    }, [stagePos, stageScale]);

    const toPercent = useCallback((px: number, py: number) => ({
      x: (px / pageSize.width) * 100,
      y: (py / pageSize.height) * 100,
    }), [pageSize]);

    const fromPercent = useCallback((xPct: number, yPct: number) => ({
      x: (xPct / 100) * pageSize.width,
      y: (yPct / 100) * pageSize.height,
    }), [pageSize]);

    // End a Text-tool press (a no-op when none is in flight): on mouseup, on leaving the stage,
    // or on the first move after a release this stage never saw. The box stays on the page, and
    // the drag threshold is in screen pixels — page pixels times the zoom.
    const finishText = useCallback(() => {
      textEnd({ color, strokeWidth }, stageScale, { x: 0, y: 0, width: pageSize.width, height: pageSize.height });
    }, [textEnd, color, strokeWidth, stageScale, pageSize.width, pageSize.height]);

    const handleStageMouseDown = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
      const stage = e.target.getStage();
      if (!stage) return;
      const coords = getPageCoords(stage);
      if (!coords) return;

      if (tagging) { const pct = toPercent(coords.x, coords.y); onCommentPlace(pct.x, pct.y, currentPage); return; }

      // Deselecting a measurement. This is the ONLY place on this surface that can: MeasureObjects
      // never calls onSelect with null, and the portal's remaining clears fire when a measurement
      // is removed. A highlight with no way out turns the next Delete into a surprise — two window
      // keydown listeners answer that key, this viewer's (deletes the selected markup object) and
      // the portal's (deletes the selected measurement) — so one keypress removes two objects, one
      // of them unintentionally. It also rides in every snapshot from then on.
      //
      // The test is "this press did not land on the measure layer", not "it landed on the stage"
      // like the markup clear below. The stage test would leave exactly the failure above open:
      // a click on a rectangle has e.target === that Rect, so it would select the markup while the
      // dimension stayed selected behind it. Presses that DO land on a measurement are left alone
      // and MeasureObjects' own onClick selects it on the following mouseup.
      //
      // ABOVE the `!annotating` guard, unlike every branch below. endSession() now clears the
      // measure store for this surface, so a selection should not normally survive a session —
      // but `annotating` is a session flag this viewer does not own, and the cost of being wrong
      // about that is a highlight with no way out. Keeping the clear above the guard means it
      // works in every state rather than only inside a session. Nothing here reads coordinates,
      // so the guard's own reason (an attachment markup session collecting points in another
      // surface's space) does not apply.
      if (activeTool === 'pointer' && e.target.getLayer() !== measureLayerRef.current) {
        onSelectMeasurement?.(null);
      }

      if (!annotating) return; // live view: pointer pans (handled by Stage draggable)

      // A measure click. Ahead of every drawing branch because a measure tool is none of them,
      // and because the fall-through at the bottom of this handler would otherwise reach
      // `ann.startDraw` with a tool that is not an AnnTool at all.
      //
      // On MOUSEDOWN, unlike the 3D surface, where the equivalent branch had to live in
      // pointerup: camera-controls leaves the viewport orbitable with a measure tool armed, so
      // a left-drag orbit that begins and ends on the model would drop a point at each end, and
      // pointerup is where that drag guard sits. No such hazard here. The Stage is `draggable`
      // only for `activeTool === 'pointer' && !annotating && !tagging`, so with any measure tool
      // armed it cannot pan at all, and a press on this stage can only ever be a click. Placing
      // the point on mousedown also matches every drawing tool on this surface.
      //
      // Below the `!annotating` guard rather than above it. The portal opens a session for a
      // measure tool on every 2D file (see the needsSurface effect), so the guard never costs a
      // real click — but during an ATTACHMENT markup session this viewer is handed
      // `annotating={false}` while the user works on an AnnotationCanvas laid over it, and a
      // point collected here would be in the wrong surface's coordinate space entirely.
      if (isMeasureTool(activeTool)) {
        // 3 page pixels, the same floor `endDraw` applies to a drawn object. The signature
        // matches the 3D surface's so the store never learns which surface called it; the page
        // a measurement belongs to comes from the gesture, not from here.
        //
        // Shift snaps this point to 15 degrees about the gesture's last placed point — read
        // fresh off the event, matching moveDraw's contract for the drawing tools below. Must
        // snap identically to the hover preview in handleStageMouseMove, or the point jumps at
        // the click.
        const anchor = pendingMeasurement?.points[pendingMeasurement.points.length - 1];
        onMeasurePoint?.(snapMeasurePoint(anchor, [coords.x, coords.y], e.evt.shiftKey), 3);
        return;
      }

      if (activeTool === 'text') {
        // A press on an existing text never gets here: AnnotationObjects opens it for editing
        // and cancels the bubble. Anything else starts a create gesture; the mouseup decides
        // click (auto width) or drag (fixed width) — see finishText.
        textBegin(coords);
        return;
      }
      if (activeTool === 'pointer') {
        // A press on a dimension clears the markup selection: one Delete key answers to BOTH
        // selections (this viewer's listener deletes the markup objects, the portal's deletes the
        // measurement), so at most one may be live at a time. Without this, rectangle-then-
        // dimension would leave both selected and one key would delete two kinds of object.
        if (e.target.getLayer() === measureLayerRef.current) {
          ann.setSelectedId(null);
          return;
        }
        // Empty sheet: start a selection box. A plain press also clears the selection (a click
        // that never becomes a box is exactly the old "click empty space to deselect"); Shift
        // keeps it, so a Shift+box adds.
        if (e.target === stage) {
          if (!e.evt.shiftKey) ann.setSelectedId(null);
          marqueeBegin(coords, e.evt.shiftKey);
        }
        return;
      }
      if (activeTool === 'eraser') {
        const p = stage.getPointerPosition();
        if (!p) return;
        erasingRef.current = true;
        lastErasePointRef.current = p;
        eraseAt(stage, p);
        return;
      }
      ann.startDraw(activeTool as AnnTool, coords, color, strokeWidth);
    }, [tagging, annotating, activeTool, getPageCoords, toPercent, onCommentPlace, currentPage, color, strokeWidth, ann, eraseAt, onMeasurePoint, onSelectMeasurement, pendingMeasurement, marqueeBegin, textBegin]);

    const handleStageMouseMove = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
      if (!annotating) return;
      const stage = e.target.getStage();
      if (!stage) return;
      // A measure gesture is click-by-click: there is nothing to DRAG, and the fall-through
      // below would hand `ann.moveDraw` a tool that is not an AnnTool. What a move does mean
      // here is the live preview — the cursor as a provisional last point.
      if (isMeasureTool(activeTool)) {
        // Only once a gesture has a click in it. `beginGesture` starts one with an EMPTY points
        // array as soon as the tool is armed, so `pendingMeasurement` is non-null for the whole
        // armed session: gating on null alone would push a state update — and so re-render this
        // stage — on every idle mouse move, to preview a line with no first point to draw from.
        if (!pendingMeasurement || pendingMeasurement.points.length === 0) {
          onMeasureHover?.(null);
          return;
        }
        // The SAME getPageCoords the measure click in handleStageMouseDown uses, undoing the
        // same zoom and pan. A second conversion here is how the previewed point and the
        // committed one would end up in different places.
        const p = getPageCoords(stage);
        // Same anchor, same Shift-off-the-event read, same helper as the mousedown branch — the
        // preview must show exactly what a click right now would commit.
        const anchor = pendingMeasurement.points[pendingMeasurement.points.length - 1];
        onMeasureHover?.(p ? snapMeasurePoint(anchor, [p.x, p.y], e.evt.shiftKey) : null);
        return;
      }
      if (activeTool === 'eraser') {
        // A mouseup this stage never received — focus lost mid-press (Cmd-Tab, Mission
        // Control, an OS dialog) and the button released elsewhere — leaves erasingRef armed
        // forever, since onMouseUp/onMouseLeave are the only other places that clear it.
        // buttons === 0 means the press has already ended, so disarm before it turns
        // ordinary mouse movement into silent deletion.
        if (e.evt.buttons === 0) { stopErasing(); return; }
        if (!erasingRef.current) return;
        const p = stage.getPointerPosition();
        if (!p) return;
        for (const pt of sweepPoints(lastErasePointRef.current, p)) eraseAt(stage, pt);
        lastErasePointRef.current = p;
        return;
      }
      if (activeTool === 'text') {
        // A release this stage never received ends the press here, as the eraser's guard does.
        if (e.evt.buttons === 0) { finishText(); return; }
        const c = getPageCoords(stage);
        if (c) textMove(c);
        return;
      }
      if (activeTool === 'pointer') {
        // A mouseup this stage never received (focus lost mid-drag) would leave the box stuck
        // to the cursor — the same guard the eraser uses above.
        if (e.evt.buttons === 0) { marqueeCancel(); return; }
        const c = getPageCoords(stage);
        if (c) marqueeMove(c);
        return;
      }
      const coords = getPageCoords(stage);
      if (coords) ann.moveDraw(activeTool as AnnTool, coords, e.evt.shiftKey);
    }, [annotating, activeTool, getPageCoords, ann, eraseAt, stopErasing, pendingMeasurement, onMeasureHover, marqueeMove, marqueeCancel, textMove, finishText]);

    const editingObj = markupText.editingId ? ann.objects.find((o) => o.id === markupText.editingId) ?? null : null;

    // Wheel zoom
    const handleWheel = useCallback((e: Konva.KonvaEventObject<WheelEvent>) => {
      e.evt.preventDefault();
      const stage = e.target.getStage();
      if (!stage) return;
      const pointer = stage.getPointerPosition();
      if (!pointer) return;

      const oldScale = stageScale;
      const direction = e.evt.deltaY > 0 ? -1 : 1;
      const newScale = Math.max(0.25, Math.min(5, oldScale * (1 + direction * 0.1)));

      const mousePointTo = {
        x: (pointer.x - stagePos.x) / oldScale,
        y: (pointer.y - stagePos.y) / oldScale,
      };

      setStageScale(newScale);
      setStagePos({
        x: pointer.x - mousePointTo.x * newScale,
        y: pointer.y - mousePointTo.y * newScale,
      });
    }, [stageScale, stagePos]);

    // Zoom controls
    const adjustZoom = useCallback((delta: number) => {
      const newScale = Math.max(0.25, Math.min(5, stageScale + delta));
      const centerX = containerSize.width / 2;
      const centerY = containerSize.height / 2;
      const mousePointTo = {
        x: (centerX - stagePos.x) / stageScale,
        y: (centerY - stagePos.y) / stageScale,
      };
      setStageScale(newScale);
      setStagePos({
        x: centerX - mousePointTo.x * newScale,
        y: centerY - mousePointTo.y * newScale,
      });
    }, [stageScale, stagePos, containerSize]);

    const resetZoom = useCallback(() => {
      if (!pageSize.width || !pageSize.height || !containerSize.width || !containerSize.height) return;
      const scaleX = containerSize.width / pageSize.width;
      const scaleY = containerSize.height / pageSize.height;
      const fitScale = Math.min(scaleX, scaleY, 1);
      setStageScale(fitScale);
      setStagePos({
        x: (containerSize.width - pageSize.width * fitScale) / 2,
        y: (containerSize.height - pageSize.height * fitScale) / 2,
      });
    }, [pageSize, containerSize]);

    const toggleSidebar = useCallback(() => {
      const next = !sidebarOpen;
      setSidebarOpen(next);
      writeStoredMode(browserStorage(), next ? 'scroll' : 'single');
    }, [sidebarOpen]);
    const selectPage = useCallback((page: number) => scrollViewRef.current?.scrollToPage(page), []);
    const handleFirstScrollDraw = useCallback(() => {
      setLoading(false);
      announceReady();
    }, [announceReady]);
    const zoomOut = () => (mode === 'scroll' ? scrollViewRef.current?.zoomStep(-0.25) : adjustZoom(-0.25));
    const zoomIn = () => (mode === 'scroll' ? scrollViewRef.current?.zoomStep(0.25) : adjustZoom(0.25));
    const fitZoom = () => (mode === 'scroll' ? scrollViewRef.current?.fitWidth() : resetZoom());
    const zoomPercent = Math.round((mode === 'scroll' ? scrollScale : stageScale) * 100);

    // Comment pins for current page
    const pageComments = comments.filter(c =>
      c.pageNumber === currentPage && c.xPosition !== null && c.yPosition !== null
    );
    // File-wide tag numbers so a pin's number matches the comment list across all pages.
    const tagNumbers = buildTagNumbers(comments);

    const cursorStyle = tagging ? 'crosshair' : (annotating && activeTool !== 'pointer' && activeTool !== 'eraser') ? 'crosshair' : annotating && activeTool === 'eraser' ? ERASER_CURSOR : activeTool === 'pointer' && !annotating ? 'grab' : 'default';

    // The nav opens for exactly one case: a measure tool armed in a session that has nothing
    // drawn in it. Per-page calibration has to be able to turn the page — a calibration is
    // stored PER PAGE because a multi-sheet drawing set routinely mixes scales, so a nav locked
    // by the session would make sheet 2 uncalibratable without disarming, paging and re-arming.
    //
    // The hasObjects() half is not belt-and-braces; it is the reason the unlock is safe.
    // `annotating` is a SESSION flag, not a per-tool one, and nothing clears it on a tool
    // change: arming Rect, drawing a rectangle and then switching to Angle leaves both the
    // session and the rectangle standing, because startAnnotationSession early-returns while a
    // session is open. `ann.objects` is one flat list rendered unfiltered by page and Apply is a
    // flat stage.toDataURL(), so without this clause the user could page to sheet 2 still
    // carrying sheet 1's rectangle and attach that composite to the composer. Markup drawn on
    // one sheet must never be captured over another; a measure session has nothing drawn in it
    // by construction, which is exactly the case the unlock is for.
    const pageNavLocked = annotating && !(isMeasureTool(activeTool) && !ann.hasObjects());

    const goPrev = useCallback(() => setCurrentPage((p) => Math.max(1, p - 1)), []);
    const goNext = useCallback(() => setCurrentPage((p) => Math.min(numPages, p + 1)), [numPages]);

    // ←/→ turn pages, under the same lock as the arrows. Skipped while typing, with a modifier held,
    // and when a handler nearer the target already used the key (the colour picker uses arrows;
    // React's root listener runs before this window listener, so its preventDefault is visible).
    useEffect(() => {
      if (mode !== 'single' || numPages <= 1) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const el = document.activeElement as HTMLElement | null;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
        if (pageNavLocked) return;
        e.preventDefault();
        if (e.key === 'ArrowLeft') goPrev();
        else goNext();
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, [mode, numPages, pageNavLocked, goPrev, goNext]);

    // The zoom and pan live on the Stage, so every layer inherits them — the fill has to be
    // expressed in page space or it scrolls away from the viewport with the page.
    const matte = matteRectForStage({ stagePos, stageScale, containerSize });

    return (
      <div className="flex h-full w-full flex-col">
        {/* Toolbar */}
        <div className="flex items-center justify-between px-3 py-1.5 bg-white border-b border-gray-200 flex-shrink-0">
          {/* Sidebar toggle + page counter. Pages turn with the side arrows / ←→ (single-page) or by
              scrolling (scroll mode). */}
          <div className="flex items-center gap-2">
            {numPages > 1 && (
              <button
                type="button"
                onClick={toggleSidebar}
                disabled={annotating}
                aria-pressed={mode === 'scroll'}
                aria-label="Pages"
                title={annotating ? 'Finish markup to show pages' : sidebarOpen ? 'Hide pages' : 'Show pages'}
                className={`rounded p-1 hover:bg-gray-100 disabled:opacity-40 disabled:hover:bg-transparent ${mode === 'scroll' ? 'bg-gray-100 text-gray-900' : 'text-gray-700'}`}
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <path strokeLinecap="round" d="M9 4v16" />
                </svg>
              </button>
            )}
            <span className="text-sm text-gray-600 min-w-[60px] text-center">
              {currentPage} / {numPages || '...'}
            </span>
          </div>

          {/* Zoom controls */}
          <div className="flex items-center gap-1">
            <button
              onClick={zoomOut}
              className="rounded px-2 py-0.5 text-sm text-gray-700 hover:bg-gray-100"
            >
              −
            </button>
            <span className="text-sm text-gray-600 min-w-[50px] text-center">
              {zoomPercent}%
            </span>
            <button
              onClick={zoomIn}
              className="rounded px-2 py-0.5 text-sm text-gray-700 hover:bg-gray-100"
            >
              +
            </button>
            <button
              onClick={fitZoom}
              className="rounded px-1.5 py-0.5 text-xs text-gray-500 hover:bg-gray-100 ml-1"
            >
              Fit
            </button>
          </div>
        </div>

        <div className="relative flex min-h-0 flex-1">
          {mode === 'scroll' && pdfDoc && pageSizes && (
            <>
              <PdfSidebar
                pdfDoc={pdfDoc}
                pageSizes={pageSizes}
                currentPage={currentPage}
                onSelectPage={selectPage}
                onClose={toggleSidebar}
              />
              <PdfScrollView
                handleRef={scrollViewRef}
                pdfDoc={pdfDoc}
                pageSizes={pageSizes}
                initialPage={currentPage}
                comments={comments}
                activeCommentId={activeCommentId}
                pendingCommentId={pendingCommentId}
                onCommentPinClick={onCommentPinClick}
                tagging={tagging}
                onCommentPlace={placeFromScroll}
                onCurrentPageChange={setCurrentPage}
                onScaleChange={setScrollScale}
                onFirstPageDrawn={handleFirstScrollDraw}
              />
            </>
          )}
          {mode === 'scroll' && (!pdfDoc || !pageSizes) && loading && (
            <div className="flex flex-1 items-center justify-center bg-gray-100">
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" />
            </div>
          )}

        {/* Canvas container (single-page mode). Hidden — never unmounted — in scroll mode: its
            ResizeObserver is attached once on mount, and while hidden it measures 0×0, which is
            what unmounts the Konva stage inside it. */}
        <div
          ref={containerRef}
          className={`min-w-0 flex-1 overflow-hidden bg-gray-100 relative ${mode === 'scroll' ? 'hidden' : ''}`}
          style={{ cursor: cursorStyle }}
        >
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center z-10">
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" />
            </div>
          )}

          {containerSize.width > 0 && containerSize.height > 0 && (
            <Stage
              ref={stageRef}
              width={containerSize.width}
              height={containerSize.height}
              scaleX={stageScale}
              scaleY={stageScale}
              x={stagePos.x}
              y={stagePos.y}
              draggable={activeTool === 'pointer' && !annotating && !tagging}
              // A pan moves the Stage itself; write the result back, or `stagePos` (which the zoom
              // maths, the matte, the detail render and the pin centring all read) goes stale.
              // Markup objects are draggable too and their dragend bubbles here — only the Stage's own counts.
              onDragEnd={(e) => {
                const s = e.target;
                if (s !== s.getStage()) return;
                setStagePos({ x: s.x(), y: s.y() });
              }}
              onWheel={handleWheel}
              onMouseDown={handleStageMouseDown}
              onMouseMove={handleStageMouseMove}
              onMouseUp={() => { stopErasing(); finishText(); marquee.end(stageRef.current, 3 / stageScale); if (ann.endDraw()) onObjectCreated?.(); }}
              onMouseLeave={() => { stopErasing(); finishText(); marquee.end(stageRef.current, 3 / stageScale); if (ann.endDraw()) onObjectCreated?.(); onMeasureHover?.(null); }}
            >
              {/* PDF Background */}
              <Layer>
                <Rect x={matte.x} y={matte.y} width={matte.width} height={matte.height} fill={PDF_MATTE} listening={false} />
                {pageImage && (
                  <KonvaImage image={pageImage} width={pageSize.width} height={pageSize.height} listening={false} />
                )}
                {pageImage && detail && detail.page === pageImagePage && pageImagePage === currentPage && (
                  <KonvaImage image={detail.canvas} x={detail.rect.x} y={detail.rect.y} width={detail.rect.width} height={detail.rect.height} listening={false} />
                )}
              </Layer>

              {/* Annotations (shared Konva objects) */}
              <Layer>
                <AnnotationObjects
                  objects={ann.objects}
                  draft={ann.draft}
                  selectedIds={ann.selectedIds}
                  activeTool={activeTool as AnnTool}
                  // A press on an object never reaches the stage's mousedown (AnnotationObjects cancels the
                  // bubble), so the stage's measurement clear cannot cover it: clear it here instead.
                  onSelect={(id, additive) => { onSelectMeasurement?.(null); ann.pick(id, additive); }}
                  // The Text tool's live drag reuses the selection box's look.
                  marquee={marquee.box ?? markupText.createBox}
                  onErase={ann.deleteObject}
                  onChange={ann.updateObject}
                  editingId={markupText.editingId}
                  onEditText={markupText.startEditing}
                  onBakeText={ann.bakeTextTransform}
                  onSetTextWidth={ann.setTextWidth}
                  onGestureChange={markupText.setGesture}
                />
              </Layer>

              {/* Measurements. Their own layer, above the markup and below the pins, never
                  through AnnotationObjects: a measurement has no colour and no stroke width, so
                  it must not reach the style model, and it must not be selectable as markup.

                  On the STAGE, which is what puts it in captureSnapshot's flatten — measurements
                  are session-only, so snapshotting one into a comment is the only way to keep it.

                  `listening` is the pointer tool and the ERASER, and nothing else. The pointer
                  tool is the only state in which selecting a measurement is the gesture the user
                  means, and every drawing tool owns the click for its own purpose and would fire
                  twice: with a measure tool armed, handleStageMouseDown drops a gesture point on
                  the very same press, so a click that lands on an existing dimension would both
                  place a point AND select that dimension — the likeliest way to end up holding
                  a selection nobody asked for. Drawing over a dimension cannot select it either.

                  The eraser is on the list because a dimension is now erasable like any other
                  mark: eraseAt routes a `measure-` id to onEraseMeasurement instead of
                  ann.deleteObject. That also lets a dimension SHIELD the markup under it from
                  the same press — which is what every overlapping shape already does to the one
                  below it, the topmost hit winning, so the thing the user sees under the cursor
                  is the thing that goes. Selecting cannot misfire while erasing: MeasureObjects'
                  Group onClick needs mousedown and mouseup on the SAME Konva node
                  (Stage._pointerup compares clickStartShape by identity), and the press has
                  already destroyed that node — provided the host wired onEraseMeasurement, which
                  is why that prop's doc makes it mandatory alongside `measurements`.

                  Not listening is NOT not drawn, and not excluded from a snapshot: Konva's
                  Stage._toKonvaCanvas skips invisible layers only, never non-listening ones.

                  The eraser half is also gated on `annotating`. The eraser branch of
                  handleStageMouseDown sits BELOW the `!annotating` early return, so outside a
                  session it never calls eraseAt at all — but this layer would still be listening,
                  which leaves a measurement's own onClick (MeasureObjects.tsx) as the only handler
                  that fires, turning a press with the eraser armed into a SELECT on mouseup. Today
                  that state is latent, not reachable: 'eraser' is not in DRAW_TOOLS so arming it
                  never starts a session, and the two places that clear `annotating` also reset the
                  tool to pointer and clear this surface's measurements in the same commit. But that
                  is an invariant held ~1300 lines away in app/portal/[id]/page.tsx by two call sites
                  agreeing with each other, not by this component — so it is encoded here directly
                  rather than left to keep being true by coincidence. */}
              <Layer ref={measureLayerRef} listening={activeTool === 'pointer' || (annotating && activeTool === 'eraser')}>
                <MeasureObjects
                  measurements={measurements}
                  pending={pendingMeasurement}
                  hoverPoint={measureHoverPoint}
                  // The markup colour this viewer already draws in, which is the same value the
                  // portal stamps on the commit — so the preview does not change ink the instant
                  // it becomes a measurement.
                  previewColor={color}
                  mmPerIntrinsicUnit={mmPerIntrinsicUnit}
                  // Page pixels to PDF points. The one conversion this whole feature turns on.
                  intrinsicPerStagePixel={pointsPerStagePixel()}
                  unit={measureUnit}
                  selectedId={selectedMeasurementId}
                  onSelect={(id) => onSelectMeasurement?.(id)}
                  // The pointer tool is the only tool selection belongs to (see the Layer's own
                  // `listening`, above, and MeasureObjects' `selectable` doc): with the eraser
                  // armed the Layer still listens so eraseAt's getIntersection can find a
                  // measurement, but a touch tap must erase, not select. Konva's mouse-only
                  // clickStartShape trick already covers mouse; this is what covers touch.
                  selectable={activeTool === 'pointer'}
                  // Sheet 1's dimensions must not draw over sheet 2.
                  page={currentPage}
                  haloColor={PDF_MATTE}
                  screenScale={stageScale}
                />
              </Layer>

              {/* Comment Pins */}
              <Layer>
                {pageComments.map((comment, idx) => {
                  const pos = fromPercent(comment.xPosition!, comment.yPosition!);
                  const isActive = activeCommentId === comment.id;
                  const isPending = comment.id === pendingCommentId;
                  const pinRadius = 12 / stageScale;
                  const fontSize = 10 / stageScale;
                  const pal = paletteForComment(comment);
                  if (isPending) {
                    return (
                      <Group key={comment.id} x={pos.x} y={pos.y} listening={false}>
                        <Circle radius={pinRadius * 1.7} fill={pal.accent} opacity={0.25} />
                        <Circle
                          radius={pinRadius}
                          fill={pal.swatch}
                          stroke="#fff"
                          strokeWidth={2 / stageScale}
                          shadowColor="black"
                          shadowBlur={4 / stageScale}
                          shadowOpacity={0.3}
                        />
                      </Group>
                    );
                  }
                  return (
                    <Group
                      key={comment.id}
                      x={pos.x}
                      y={pos.y}
                      onClick={() => onCommentPinClick(comment)}
                      onTap={() => onCommentPinClick(comment)}
                    >
                      <Circle
                        radius={pinRadius}
                        fill={pal.swatch}
                        stroke={isActive ? pal.accent : '#fff'}
                        strokeWidth={2 / stageScale}
                        shadowColor="black"
                        shadowBlur={4 / stageScale}
                        shadowOpacity={0.3}
                      />
                      <Text
                        text={String(tagNumbers.get(comment.id) ?? idx + 1)}
                        fontSize={fontSize}
                        fill={pal.dark}
                        fontStyle="bold"
                        width={pinRadius * 2}
                        height={pinRadius * 2}
                        offsetX={pinRadius}
                        offsetY={pinRadius}
                        align="center"
                        verticalAlign="middle"
                        listening={false}
                      />
                    </Group>
                  );
                })}
              </Layer>
            </Stage>
          )}

          {numPages > 1 && (
            <PageArrows
              canPrev={currentPage > 1}
              canNext={currentPage < numPages}
              disabled={pageNavLocked}
              onPrev={goPrev}
              onNext={goNext}
            />
          )}

          {editingObj && (
            <CanvasTextEditor
              // Keyed by the object — see the note on the same line in AnnotationCanvas. The
              // exposed path is CREATE, not re-edit: React 18 batches the commit of the open
              // editor and the creation of the new object into one task, so `editingId` can
              // jump between ids with no null render in between.
              key={editingObj.id}
              // Page space -> screen space. The Stage carries the zoom and the pan, so the
              // overlay has to apply them by hand to sit on top of the node it stands in for.
              object={editingObj}
              x={editingObj.x * stageScale + stagePos.x}
              y={editingObj.y * stageScale + stagePos.y}
              scale={stageScale}
              onChange={(t) => ann.updateText(editingObj.id, t)}
              onCommit={markupText.commit}
              onStepFontSize={markupText.stepFont}
            />
          )}

          {/* The floating text bar: the edited text, or a text-only selection. Hidden while an
              object is dragged or transformed, and until the selection has been measured. */}
          {annotating && markupText.targetObject && barRect && !markupText.gesture && (
            <TextStyleBar
              anchor={barRect}
              view={containerSize}
              style={markupText.targetObject}
              editing={markupText.editingId !== null}
              // Bound to THIS render's targets: a size draft the bar commits as it unmounts (the
              // click that deselected it) must still reach the texts it was showing.
              onChange={(patch) => markupText.applyStyle(patch, markupText.targetIds)}
            />
          )}
        </div>
        </div>
      </div>
    );
}

export default PDFKonvaViewer;
