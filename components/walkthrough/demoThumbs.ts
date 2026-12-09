import type { StaticImageData } from 'next/image';
import bevelGear from './demo-thumbs/bevel-gear.jpg';
import castleDoor from './demo-thumbs/castle-door.jpg';
import cycloidalDrive from './demo-thumbs/cycloidal-drive.jpg';
import dieCastEnclosure from './demo-thumbs/die-cast-enclosure.jpg';
import housingDrawing from './demo-thumbs/housing-drawing.jpg';
import loungeChair from './demo-thumbs/lounge-chair.jpg';
import machinedHousing from './demo-thumbs/machined-housing.jpg';
import microscope from './demo-thumbs/microscope.jpg';
import webbTelescope from './demo-thumbs/webb-telescope.jpg';

/**
 * Each demo file's thumbnail, keyed by its id in lib/walkthrough/demoFiles.ts: a crop of the file
 * in Stiko's own viewer, 240 x 180. Imported, not put in public/, so they are served from
 * /_next/static (outside the middleware) and a renamed file fails the build instead of the page.
 * Kept out of demoFiles.ts because node --test cannot import an image.
 */
export const DEMO_THUMBS: Readonly<Record<string, StaticImageData>> = {
  microscope,
  'lounge-chair': loungeChair,
  'cycloidal-drive': cycloidalDrive,
  'machined-housing': machinedHousing,
  'die-cast-enclosure': dieCastEnclosure,
  'webb-telescope': webbTelescope,
  'castle-door': castleDoor,
  'bevel-gear': bevelGear,
  'housing-drawing': housingDrawing,
};
