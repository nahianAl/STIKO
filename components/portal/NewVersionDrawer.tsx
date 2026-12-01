'use client';

import React, { useMemo, useState } from 'react';
import Drawer from '@/components/ui/Drawer';
import Button from '@/components/ui/Button';
import FileDropzone, { type FileWithPath } from '@/components/ui/FileDropzone';
import { UploadProgressRow } from '@/components/ui/UploadProgress';
import {
  Avatar,
  ErrorBanner,
  Field,
  Note,
  Textarea,
  Toggle,
} from '@/components/ui/Primitives';
import { useToast } from '@/components/ui/Toast';
import { useUpload } from '@/lib/useUpload';
import { notUploadedMessage, publishWithoutLabel, skippedMessage } from '@/lib/uploadMessages';
import { submissionBadge } from '@/lib/submissionName';

/**
 * 2e — the new-version drawer.
 *
 * Replaces the /portal/[id]/submit route (gap #7: submitting exited the review
 * view). The package stays mounted behind the scrim — no navigation, no reload,
 * no lost zoom or scroll.
 */
export function NewVersionDrawer({
  isOpen,
  onClose,
  portalId,
  projectId,
  packageName,
  nextVersionNumber,
  currentVersionNumber,
  existingFilenames,
  participants,
  openComments,
  latestVersionId,
  onPublished,
}: {
  isOpen: boolean;
  onClose: () => void;
  portalId: string;
  projectId: string;
  packageName: string;
  nextVersionNumber: number;
  currentVersionNumber: number | null;
  /** Used to mark files that supersede one already in the package. */
  existingFilenames: string[];
  participants: { id: string; name: string }[];
  openComments: number;
  /** The package's newest version, drafted from when "Suggest" is clicked. */
  latestVersionId: string | null;
  onPublished: () => void;
}) {
  const { toast } = useToast();
  const upload = useUpload();

  const [files, setFiles] = useState<FileWithPath[]>([]);
  const [changelog, setChangelog] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftVersionId, setDraftVersionId] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  const existing = useMemo(
    () => new Set(existingFilenames.map((f) => f.toLowerCase())),
    [existingFilenames]
  );

  const itemsWithReplaces = upload.items.map((item) => ({
    ...item,
    replacesVersion: existing.has(item.filename.toLowerCase())
      ? currentVersionNumber
      : null,
  }));

  const reset = () => {
    setFiles([]);
    setChangelog('');
    setError(null);
    setDraftVersionId(null);
    upload.reset();
  };

  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };

  async function suggestChangelog() {
    if (!latestVersionId) return;
    setDrafting(true);
    setDraftError(null);
    try {
      const res = await fetch(`/api/versions/${latestVersionId}/changelog-draft`, {
        method: 'POST',
      });
      const body = await res.json();
      if (!res.ok) setDraftError(body.error ?? 'Could not draft a changelog');
      else setChangelog(body.changelog);
    } finally {
      setDrafting(false);
    }
  }

  const publish = async () => {
    setError(null);

    // The note is optional: a self-evident change, or a publish under time
    // pressure, should not be blocked on prose. Files are still required —
    // an empty version is the half-version reviewers must never receive.
    if (files.length === 0) {
      setError('Add at least one file.');
      return;
    }

    setBusy(true);
    try {
      let versionId = draftVersionId;

      if (!versionId) {
        const res = await fetch('/api/versions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ portalId }),
        });
        if (!res.ok) throw new Error('Could not start the submission');
        versionId = (await res.json()).id as string;
        setDraftVersionId(versionId);
      }

      // start() resets EVERY item to 'pending' and re-uploads the whole array, and
      // each upload mints a fresh fileId server-side — so calling it a second time
      // after a partial failure registered all the already-successful files AGAIN,
      // showing reviewers every file twice and orphaning the first copies. Once a
      // batch exists, only the failed members may be re-run.
      const started = upload.items.length > 0;
      const ok = started
        ? await upload.retryFailed()
        : await upload.start(files, { versionId, projectId, portalId });
      // `ok` only speaks for the pool this call ran. A per-row retry is not a pool
      // and does not set `busy`, so one can still be in flight here — publishing
      // then would leave its file out (publish counts rows, not completeness). So
      // also require every file to be done; allLanded() reads the hook's ref,
      // which is current on the line after the await.
      if (!ok || !upload.allLanded()) {
        // Skipped files alone are not an error: the person chose them, and the
        // footer asks before anything is published without them.
        setError(upload.hasFailedOrBlocked() ? notUploadedMessage(upload.wasBlocked()) : null);
        setBusy(false);
        return;
      }

      await finishPublish(versionId);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Something went wrong');
      setBusy(false);
    }
  };

  /** Publish what is in and leave the rest out. Only ever by this click. */
  const publishWithout = async () => {
    if (!draftVersionId || !upload.canPublishWithout()) return;
    upload.releaseUnlanded();
    setError(null);
    setBusy(true);
    try {
      await finishPublish(draftVersionId);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Something went wrong');
      setBusy(false);
    }
  };

  // Some files are in, some are not, and nothing is moving.
  const canLeaveRest = !upload.busy && upload.doneCount > 0 && upload.leftCount > 0;
  const onlySkipped = upload.leftCount > 0 && !upload.anyFailed && !upload.anyBlocked;

  const finishPublish = async (versionId: string) => {
    const res = await fetch('/api/versions/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        versionId,
        changelog: changelog.trim() || null,
        notify,
      }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Could not publish the submission');
      setBusy(false);
      return;
    }

    toast(`Submission ${nextVersionNumber} published`);
    setBusy(false);
    reset();
    onPublished();
    onClose();
  };

  return (
    <Drawer
      isOpen={isOpen}
      onClose={close}
      title={`Add submission ${nextVersionNumber}`}
      subtitle={packageName}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Save as draft
          </Button>
          {canLeaveRest && !onlySkipped && (
            <Button variant="secondary" onClick={publishWithout} disabled={busy}>
              {publishWithoutLabel(upload.leftCount)}
            </Button>
          )}
          {onlySkipped && !upload.busy ? (
            <Button onClick={publishWithout} disabled={busy || !canLeaveRest}>
              {busy ? 'Publishing…' : publishWithoutLabel(upload.leftCount)}
            </Button>
          ) : (
            <Button onClick={publish} disabled={busy}>
              {busy
                ? 'Publishing…'
                : upload.anyFailed || upload.anyBlocked
                  ? 'Retry failed files'
                  : `Publish submission ${nextVersionNumber}`}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-[18px]">
        {error && <ErrorBanner>{error}</ErrorBanner>}

        {upload.items.length > 0 ? (
          <div className="flex flex-col gap-4">
            {itemsWithReplaces.map((item) => (
              <UploadProgressRow
                key={item.path}
                item={item}
                onSkip={upload.skip}
                // A row cannot be re-run while the batch is still being sent.
                onRetry={upload.running ? undefined : async (path) => {
                  // Deliberately does NOT auto-publish here. `upload` is a fresh
                  // object literal per render, so the old `upload.allDone` check
                  // read a boolean frozen at a render where this row was 'failed'
                  // — necessarily false, so the branch was dead. Clearing the
                  // banner and letting the footer button re-render live is what
                  // actually works; the footer reads current state every render.
                  const ok = await upload.retry(path);
                  // Not while other rows are still failed or blocked: this row
                  // landing must not wipe a storage-full banner that still applies.
                  if (ok && !upload.hasFailedOrBlocked()) setError(null);
                }}
              />
            ))}
            {!upload.busy && upload.skippedCount > 0 && (
              <Note>{skippedMessage(upload.skippedCount, upload.doneCount)}</Note>
            )}
          </div>
        ) : (
          <FileDropzone
            files={files}
            onFilesChange={setFiles}
            compact
            title="Drop replacement files"
            hint="Files with a matching name replace the earlier copy; new ones are added · PDF, DWG, DXF, GLB, STEP, IGES, FBX, 3MF, Rhino, OBJ, STL, images, video"
          />
        )}

        {latestVersionId && (
          <div className="mb-1 flex items-center justify-end gap-2">
            {draftError && <span className="text-xs text-red-600">{draftError}</span>}
            <button
              type="button"
              onClick={suggestChangelog}
              disabled={drafting}
              className="text-xs font-medium text-gray-600 underline hover:text-gray-900 disabled:opacity-50"
            >
              {drafting ? 'Drafting…' : 'Suggest from open comments'}
            </button>
          </div>
        )}
        <Field label="What changed" hint="optional">
          <Textarea
            value={changelog}
            onChange={(e) => setChangelog(e.target.value)}
            rows={3}
            autoFocus
            className="min-h-[78px]"
            placeholder="Shear tabs added at grid line 4"
          />
        </Field>
        <p className="-mt-3 text-[11.5px] text-stiko-faint">
          Shown on the submission and in the notification your reviewers receive.
        </p>

        {participants.length > 0 && (
          <div className="rounded-panel bg-stiko-app p-4">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-bold text-stiko-ink">
                Notify {participants.length}{' '}
                {participants.length === 1 ? 'person' : 'people'}
              </span>
              <Toggle
                checked={notify}
                onChange={setNotify}
                label="Notify people on this package"
              />
            </div>
            <div className="mt-3 flex items-center gap-2">
              <div className="flex items-center">
                {participants.slice(0, 6).map((p, i) => (
                  <span key={p.id} style={{ marginLeft: i === 0 ? 0 : -8 }}>
                    <Avatar id={p.id} name={p.name} size={26} ring="#F6F8FE" />
                  </span>
                ))}
              </div>
              <span className="text-[11.5px] text-stiko-muted">
                get an email with your note
              </span>
            </div>
          </div>
        )}

        {openComments > 0 && (
          <Note>
            {openComments} open comment{openComments === 1 ? '' : 's'} on{' '}
            {currentVersionNumber != null
              ? submissionBadge(currentVersionNumber)
              : 'the current submission'}{' '}
            will carry over and stay pinned to their
            positions.
          </Note>
        )}
      </div>
    </Drawer>
  );
}
