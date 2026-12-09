/**
 * Onboarding walkthrough: what each step says and lights (spec: The sequence). Pure (node --test).
 * Copy rules: "package", "submission", "review" only as a verb; never portal, version or participant.
 */

/** Every `data-walkthrough` value a screen carries. */
export const TARGET_IDS = [
  'new-project',
  'add-package',
  'demo-drop',
  'package-name',
  'create-package',
  'comment-pin',
  'viewport',
  'composer',
  'draw-tools',
  'shapes-menu',
  'arrow-tool',
  'markup-apply',
  'file-list',
  'share',
  'share-modal',
  'home',
  'help',
] as const;

export type TargetId = (typeof TARGET_IDS)[number];
export type HintExtra = 'demo-counter' | 'help-items';

export interface Hint {
  title: string;
  body: string | null;
  /** Lit with the ring: the thing being taught. Every element carrying one of these ids counts. */
  ring: TargetId[];
  /** Also left clickable under the dim, besides the ring (for example the viewport to draw on). */
  hole?: TargetId[];
  extra?: HintExtra;
  skippable: boolean;
}

export interface HintContext {
  /** The 3D model failed and steps 4–5 run on the PDF. */
  fallbackPdf: boolean;
  /** Step 9: the account still has projects (a replay), so the dashboard is not empty. */
  hasProjects: boolean;
}

/** How many sub-hints each step has. */
export const SUB_HINTS: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 1, 7: 2, 8: 1, 9: 1 };

/** The card a pause shows (machine.ts, Pause): nothing is lit, the viewer is all theirs. */
export function pauseCopy(kind: 'explore' | 'look', ctx: HintContext): { title: string; body: string } {
  if (kind === 'look') return { title: 'Have a look', body: 'Take your time with this file, or open another. Sharing comes next.' };
  return ctx.fallbackPdf
    ? { title: 'Take a look around', body: 'Scroll through the drawing and zoom in. Pinning a comment comes next.' }
    : { title: 'Take a look around', body: 'Drag to turn the model and scroll to zoom. Pinning a comment comes next.' };
}

export function hintFor(step: number, sub: number, ctx: HintContext): Hint | null {
  const subject = ctx.fallbackPdf ? 'the drawing' : 'the model';
  switch (step) {
    case 1:
      return {
        title: 'Start with a project',
        body: 'A project holds the files you send out for review. We’ll make a practice one together. It takes about two minutes.',
        ring: ['new-project'],
        skippable: true,
      };
    case 2:
      return {
        title: 'Add a package',
        body: 'A package is a set of files you send for review.',
        ring: ['add-package'],
        skippable: true,
      };
    case 3:
      return sub === 0
        ? {
            title: 'Drag the demo files in',
            body: 'These are practice files, so you can try everything safely. Drag at least two onto the box, or click one to add it.',
            ring: ['demo-drop'],
            extra: 'demo-counter',
            skippable: false,
          }
        : {
            title: 'Send it for review',
            body: 'This creates the package and opens it. You can still add more files first.',
            ring: ['create-package'],
            // The library stays lit: two files are enough, but more can still go in.
            hole: ['demo-drop', 'package-name'],
            skippable: false,
          };
    case 4:
      if (sub === 0) {
        return { title: 'Pin a comment', body: `Click the pin, then click anywhere on ${subject}.`, ring: ['comment-pin'], skippable: true };
      }
      if (sub === 1) return { title: `Click anywhere on ${subject}`, body: null, ring: ['viewport'], skippable: true };
      return { title: 'Write a comment and send it', body: null, ring: ['composer'], skippable: true };
    case 5:
      if (sub === 0) {
        return {
          title: 'Mark it up',
          body: `Draw on ${subject}, freehand or with a shape.`,
          ring: ['draw-tools', 'shapes-menu'],
          hole: ['viewport'],
          skippable: true,
        };
      }
      if (sub === 1) {
        return { title: 'Add an arrow', body: 'Point it at the part you mean.', ring: ['arrow-tool'], hole: ['viewport'], skippable: true };
      }
      if (sub === 2) {
        return { title: 'Press the green tick', body: 'It attaches your markup to a comment.', ring: ['markup-apply'], skippable: true };
      }
      return { title: 'Send it', body: null, ring: ['composer'], skippable: true };
    case 6:
      return {
        title: 'Switch files',
        body: 'Every file in the package is here. Open another one.',
        ring: ['file-list'],
        skippable: true,
      };
    case 7:
      return sub === 0
        ? { title: 'Share with your team', body: 'See how to invite people or share a link.', ring: ['share'], skippable: true }
        : { title: 'Share with your team', body: 'You don’t have to invite anyone now.', ring: ['share-modal'], skippable: true };
    case 8:
      return { title: 'Head back to your dashboard', body: 'This button is on every page.', ring: ['home'], skippable: true };
    case 9:
      return {
        title: 'Help is always here',
        body: ctx.hasProjects
          ? 'We’ve cleared away the practice project. Come back here whenever you want a refresher.'
          : 'We’ve cleared away the practice project, so this space is all yours. Come back here whenever you want a refresher.',
        ring: ['help'],
        extra: 'help-items',
        skippable: false,
      };
    default:
      return null;
  }
}
