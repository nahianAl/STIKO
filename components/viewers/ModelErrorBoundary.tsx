'use client';

import { Component, type ReactNode } from 'react';
import { ModelDisplayError } from '@/lib/model/modelDisplayError';
import { walkthroughSignal } from '@/lib/walkthrough/signals';

/**
 * The viewer had no error boundary. A throw from useLoader inside <Suspense> had nothing to
 * catch it, so it propagated past the viewer and onReady never fired — leaving the
 * viewport's loading indicator up over a file that had already definitively failed.
 *
 * A class component because React has no hook equivalent of componentDidCatch.
 */
interface Props {
  /**
   * Must be called on the failure path. The page holds ONE loading indicator until a file
   * is on screen OR definitively cannot be; a branch that forgets this leaves the indicator
   * covering the very message explaining why there is nothing to see.
   */
  onReady?: () => void;
  /**
   * Called once the failure is on screen and nothing renders the model any more: the moment it is
   * safe to drop the failed load from useLoader's cache (forgetFailedModel), so a reopen retries.
   */
  onFailed?: () => void;
  children: ReactNode;
}

interface State {
  failed: boolean;
  message: string | null;
}

export default class ModelErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, message: null };

  static getDerivedStateFromError(error: unknown): State {
    return {
      failed: true,
      message: error instanceof ModelDisplayError ? error.userMessage : null,
    };
  }

  componentDidCatch(error: unknown) {
    console.warn('3D model could not be displayed.', error);
    // Walkthrough steps 4 and 5 move to the PDF instead of teaching on a broken model.
    walkthroughSignal({ name: 'viewer-load-failed', model: true });
    this.props.onReady?.();
    this.props.onFailed?.();
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return (
      <div className="flex h-full w-full items-center justify-center p-8">
        <div className="max-w-sm text-center">
          <p className="text-sm font-medium text-gray-700">
            This 3D file could not be displayed.
          </p>
          <p className="mt-1 text-sm text-gray-500">
            {this.state.message ??
              'It may be too complex for the browser to prepare, or the file may not have uploaded correctly.'}
          </p>
        </div>
      </div>
    );
  }
}
