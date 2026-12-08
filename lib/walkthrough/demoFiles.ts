/**
 * The walkthrough's four demo files, in R2 under demo/walkthrough/ (spec §5). The model is first,
 * which makes it the first file of the package and the one the viewer opens.
 *
 * Swapping a file means uploading the new object (scripts/uploadDemoFiles.mjs) and updating its
 * entry here. Keep each file under about 3 MB: it is copied for every new owner.
 */

export type DemoKind = 'model' | 'pdf' | 'image' | 'video';

export interface DemoFile {
  id: DemoKind;
  /** The file name the package shows. */
  name: string;
  /** What the tray calls it. */
  label: string;
  contentType: string;
  sourceKey: string;
}

export const DEMO_PREFIX = 'demo/walkthrough/';

export const DEMO_FILES: readonly DemoFile[] = [
  { id: 'model', name: 'Desk lamp.glb', label: '3D model', contentType: 'model/gltf-binary', sourceKey: `${DEMO_PREFIX}desk-lamp.glb` },
  { id: 'pdf', name: 'Floor plan.pdf', label: 'PDF drawing', contentType: 'application/pdf', sourceKey: `${DEMO_PREFIX}floor-plan.pdf` },
  { id: 'image', name: 'Living room.png', label: 'Image', contentType: 'image/png', sourceKey: `${DEMO_PREFIX}living-room.png` },
  { id: 'video', name: 'Site walk.mp4', label: 'Video', contentType: 'video/mp4', sourceKey: `${DEMO_PREFIX}site-walk.mp4` },
];

export const DEMO_COUNT = DEMO_FILES.length;
