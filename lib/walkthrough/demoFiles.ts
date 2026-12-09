/**
 * The walkthrough's demo files, in R2 under demo/walkthrough/ (spec §5), in the order the package
 * lists them. The package holds the ones the user added, and the viewer opens on the first: a GLB
 * when the microscope or the chair is in, so it opens at once, with no conversion. The PDF is last,
 * so the viewer always opens on a 3D model, and it is the fallback when one fails (machine.ts, select-pdf).
 *
 * The chosen files are copied for each new owner, so they stay small: about 13 MB for all nine.
 * scripts/uploadDemoFiles.mjs puts them; each id has a thumbnail in components/walkthrough/demo-thumbs/.
 */
export interface DemoFile {
  /** Stable: the tray tracks added files by it, and the thumbnail file is named after it. */
  id: string;
  /** The filename the package shows. */
  name: string;
  /** The tray card's title. */
  label: string;
  contentType: string;
  sourceKey: string;
  /**
   * A native CAD part's ready-made GLB, copied to cadGlbKey(the file's own key) so the part opens
   * at once. Without it the viewer would send the part to the CAD worker for every new owner.
   */
  convertedSourceKey?: string;
}

export const DEMO_PREFIX = 'demo/walkthrough/';

const key = (file: string) => `${DEMO_PREFIX}${file}`;

export const DEMO_FILES: readonly DemoFile[] = [
  { id: 'microscope', name: 'Microscope.glb', label: 'Microscope', contentType: 'model/gltf-binary', sourceKey: key('microscope.glb') },
  { id: 'lounge-chair', name: 'Lounge chair.glb', label: 'Lounge chair', contentType: 'model/gltf-binary', sourceKey: key('lounge-chair.glb') },
  { id: 'cycloidal-drive', name: 'Cycloidal drive.stp', label: 'Cycloidal drive', contentType: 'model/step', sourceKey: key('cycloidal-drive.stp') },
  { id: 'machined-housing', name: 'Machined housing.stp', label: 'Machined housing', contentType: 'model/step', sourceKey: key('machined-housing.stp') },
  {
    id: 'die-cast-enclosure',
    name: 'Die-cast enclosure.sldprt',
    label: 'Die-cast enclosure',
    contentType: 'application/octet-stream',
    sourceKey: key('die-cast-enclosure.sldprt'),
    convertedSourceKey: key('die-cast-enclosure.sldprt.glb'),
  },
  { id: 'webb-telescope', name: 'Webb telescope.stl', label: 'Webb telescope', contentType: 'model/stl', sourceKey: key('webb-telescope.stl') },
  { id: 'castle-door', name: 'Castle door.obj', label: 'Castle door', contentType: 'model/obj', sourceKey: key('castle-door.obj') },
  { id: 'bevel-gear', name: 'Bevel gear.3dm', label: 'Bevel gear', contentType: 'application/octet-stream', sourceKey: key('bevel-gear.3dm') },
  { id: 'housing-drawing', name: 'Housing drawing.pdf', label: 'Housing drawing', contentType: 'application/pdf', sourceKey: key('housing-drawing.pdf') },
];

export const DEMO_COUNT = DEMO_FILES.length;

/** The fewest demo files step 3 accepts: step 6 switches from one file to another. */
export const DEMO_MIN = 2;

/**
 * The demo files a step-3 request asked for, in library order, or null when it did not ask for at
 * least DEMO_MIN of them. Ids that name no demo file, and repeats, are dropped.
 */
export function pickDemoFiles(ids: unknown): DemoFile[] | null {
  if (!Array.isArray(ids)) return null;
  const wanted = new Set(ids.filter((id): id is string => typeof id === 'string'));
  const picked = DEMO_FILES.filter((f) => wanted.has(f.id));
  return picked.length >= DEMO_MIN ? picked : null;
}

/**
 * Who made the demo files, shown under the tray. The cycloidal drive's MIT licence asks for its
 * copyright notice to go with every copy; the others are public domain or CC0, credited as a courtesy.
 */
export const DEMO_CREDITS: readonly { text: string; href: string }[] = [
  { text: 'Microscope, Lounge chair and Castle door: Poly Haven, CC0.', href: 'https://polyhaven.com/license' },
  {
    text: 'Cycloidal drive: Copyright (c) 2021 James Bruton (XRobots), MIT License.',
    href: 'https://github.com/XRobots/CycloidalDrive',
  },
  {
    text: 'Machined housing, Housing drawing and Die-cast enclosure: courtesy of NIST, U.S. Government work, public domain.',
    href: 'https://www.nist.gov/ctl/smart-connected-systems-division/smart-connected-manufacturing-systems-group/mbe-pmi-0',
  },
  { text: 'Webb telescope: courtesy of NASA. Not endorsed by NASA.', href: 'https://science.nasa.gov/3d-resources/' },
  { text: 'Bevel gear: openNURBS sample file, Robert McNeel & Associates.', href: 'https://github.com/mcneel/opennurbs' },
];
