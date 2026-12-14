'use client';

import type { ServerCopyView } from './useServerCopy';

type Shown = Exclude<ServerCopyView, 'idle'>;

const LINES: Record<Shown, [string, string]> = {
  waiting: ['Preparing model…', 'Large or complex files can take a few minutes.'],
  failed: [
    'This 3D file could not be displayed.',
    'It may be too complex to prepare, or the file may not have uploaded correctly.',
  ],
  slow: ['Still preparing this model.', 'Check back in a few minutes.'],
};

/**
 * Shown instead of "This 3D file could not be displayed." when the browser could not open a STEP,
 * IGES or BREP file but the server is making its copy (lib/serverCopy.ts). ViewerContainer opens the
 * copy the moment it exists; this covers the wait and its two other endings.
 */
export default function ServerCopyWaiter({ view }: { view: Shown }) {
  const [title, detail] = LINES[view];
  return (
    <div role="status" aria-live="polite" className="flex h-full w-full items-center justify-center p-8">
      <div className="max-w-sm text-center">
        <p className={view === 'waiting' ? 'text-sm text-gray-500' : 'text-sm font-medium text-gray-700'}>
          {view === 'waiting' && (
            <span
              aria-hidden="true"
              className="mr-2 inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-gray-300 border-t-gray-500 align-[-2px]"
            />
          )}
          {title}
        </p>
        <p className="mt-1 text-sm text-gray-500">{detail}</p>
      </div>
    </div>
  );
}
