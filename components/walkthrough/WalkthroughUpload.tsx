'use client';

import { useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import { Column, Shell, TopBar } from '@/components/ui/Shell';
import { ErrorBanner, Field, Input } from '@/components/ui/Primitives';
import { DEMO_COUNT, type DemoKind } from '@/lib/walkthrough/demoFiles';
import { PACKAGE_NAME_MAX, WALKTHROUGH_PACKAGE_NAME, WALKTHROUGH_PROJECT_NAME } from '@/lib/walkthrough/rules';
import { walkthroughSignal } from '@/lib/walkthrough/signals';
import DemoUpload from './DemoUpload';
import { useWalkthrough } from './WalkthroughProvider';

/**
 * /new for the practice project, at any step of an active run (spec §5; the run is normally on
 * step 3 here, but Back from the viewer lands here too): the real New package layout, with the
 * demo tray in place of the file picker. The package name can be changed (it is a default, never
 * a rule). Invites are off: nobody gets an email about a package that is about to be deleted.
 */
export default function WalkthroughUpload() {
  const tour = useWalkthrough();
  const [added, setAdded] = useState<DemoKind[]>([]);
  const [name, setName] = useState(WALKTHROUGH_PACKAGE_NAME);
  const ready = added.length === DEMO_COUNT;

  useEffect(() => {
    walkthroughSignal({ name: 'demo-files-changed', count: added.length });
  }, [added.length]);

  return (
    <Shell>
      <TopBar home />
      <Column width={740}>
        <h1 className="text-[28px] font-extrabold tracking-title text-stiko-ink">New package</h1>
        <p className="mt-1 text-[13px] text-stiko-muted">
          Add the four demo files. They’re removed when the walkthrough ends.
        </p>

        <div className="mt-5 rounded-sheet bg-white p-[22px] shadow-stiko-panel">
          {tour.error && (
            <div className="mb-4">
              <ErrorBanner>{tour.error}</ErrorBanner>
            </div>
          )}
          <div className="flex flex-col gap-[18px]">
            <DemoUpload added={added} onChange={setAdded} />

            <div data-walkthrough="package-name">
              <Field label="Package name">
                <Input value={name} maxLength={PACKAGE_NAME_MAX} placeholder={WALKTHROUGH_PACKAGE_NAME} onChange={(e) => setName(e.target.value)} />
              </Field>
            </div>

            <div>
              <span className="mb-[6px] block text-[12px] font-bold text-stiko-secondary">Add to</span>
              <div className="rounded-[10px] bg-stiko-app px-3 py-[10px]">
                <span className="truncate text-[13px] font-semibold text-stiko-ink">{WALKTHROUGH_PROJECT_NAME}</span>
              </div>
            </div>

            <Field label="Invite reviewers" hint="(not in the walkthrough)">
              <Input disabled placeholder="Invites are off for the practice package" />
            </Field>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between">
          <span className="text-[12.5px] text-stiko-faint">The practice package is removed when the walkthrough ends.</span>
          <span data-walkthrough="create-package" className="flex">
            <Button disabled={!ready || tour.busy} onClick={() => void tour.createDemoPackage(name)}>
              {tour.busy ? 'Setting up…' : 'Create & send for review'}
            </Button>
          </span>
        </div>
      </Column>
    </Shell>
  );
}
