/**
 * How the existing screens tell the walkthrough what just happened (signals), and how it asks them
 * to act (commands). Window events, the same pattern as openUpgradeDialog. With no walkthrough
 * running nothing listens, so every call site is safe to leave in place.
 */

export const SIGNAL_EVENT = 'stiko:walkthrough';
export const COMMAND_EVENT = 'stiko:walkthrough-command';

export type WalkthroughSignal =
  | { name: 'add-package-clicked' }
  | { name: 'demo-files-changed'; count: number }
  | { name: 'pin-mode'; on: boolean }
  | { name: 'pin-placed' }
  | { name: 'pin-cleared' }
  | { name: 'comment-sent'; pinned: boolean; hasAttachment: boolean }
  | { name: 'markup-session'; open: boolean }
  | { name: 'markup-object-added'; type: string }
  | { name: 'markup-applied' }
  | { name: 'file-switched'; fileId: string }
  /** The viewer finished with a file: it is on screen, or it failed to be. */
  | { name: 'file-shown'; fileId: string }
  /** A pause ended: its clock ran out, or Next was pressed. */
  | { name: 'pause-over' }
  | { name: 'share-opened' }
  | { name: 'share-closed' }
  | { name: 'share-understood' }
  /** A file could not be shown. `model` is true when the 3D viewer failed, false for any other file. */
  | { name: 'viewer-load-failed'; model: boolean };

/** reset-tools: end a markup session and pin mode. select-pdf: open the package's PDF. close-share. */
export type WalkthroughCommand = 'reset-tools' | 'select-pdf' | 'close-share';

export function walkthroughSignal(signal: WalkthroughSignal): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<WalkthroughSignal>(SIGNAL_EVENT, { detail: signal }));
}

export function walkthroughCommand(command: WalkthroughCommand): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<WalkthroughCommand>(COMMAND_EVENT, { detail: command }));
}

/** Subscribe to commands. Returns the unsubscribe, so it can be an effect's return value. */
export function onWalkthroughCommand(handler: (command: WalkthroughCommand) => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<WalkthroughCommand>).detail);
  window.addEventListener(COMMAND_EVENT, listener);
  return () => window.removeEventListener(COMMAND_EVENT, listener);
}
