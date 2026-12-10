'use client';

import { Suspense, useEffect, useMemo, useState, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Button from '@/components/ui/Button';
import { Column, Shell, TopBar } from '@/components/ui/Shell';
import FileDropzone, {
  type FileWithPath,
} from '@/components/ui/FileDropzone';
import { UploadProgressRow } from '@/components/ui/UploadProgress';
import {
  ErrorBanner,
  Field,
  Input,
  inputClass,
  Note,
} from '@/components/ui/Primitives';
import { useToast } from '@/components/ui/Toast';
import { useUpload } from '@/lib/useUpload';
import { notUploadedMessage, publishWithoutLabel, skippedMessage } from '@/lib/uploadMessages';
import { openUpgradeDialog, readPlanLimit } from '@/lib/planLimitClient';
import { derivePackageName } from '@/lib/design';
import { companyProfilePath, isCompanyProfileRequired } from '@/lib/kyc/companyGateClient';
import { useResetOnPageShow } from '@/components/billing/checkout';
import WalkthroughUpload from '@/components/walkthrough/WalkthroughUpload';
import InviteeInput from '@/components/portal/InviteeInput';
import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';

type Role = 'viewer' | 'commenter' | 'uploader';

/**
 * 2c — New package.
 *
 * Replaces the old three-step "create project → create portal → go to submit"
 * (gap #4: three consecutive empty rooms before any value). One screen creates
 * project, package, version and invitations.
 */
function NewPackage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const upload = useUpload();

  // When arriving from a project, that project is preselected.
  const presetProjectId = searchParams.get('project');

  const [files, setFiles] = useState<FileWithPath[]>([]);
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectNameTouched, setProjectNameTouched] = useState(false);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectId, setProjectId] = useState<string | null>(presetProjectId);
  const [emails, setEmails] = useState('');
  const [role, setRole] = useState<Role>('commenter');
  const [changelog, setChangelog] = useState('First submission');
  const [phase, setPhase] = useState<'compose' | 'uploading'>('compose');
  const [error, setError] = useState<string | null>(null);
  // Held so a retry that succeeds can still publish the draft it belongs to.
  // Mirrors `draft` so the catch in create() can see a draft created earlier in
  // its own run — the closure's copy of the state is frozen at the render that
  // created it and would still read null.
  const draftRef = useRef<{ portalId: string; versionId: string } | null>(null);
  const [draft, setDraft] = useState<{
    portalId: string;
    versionId: string;
  } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const finishingRef = useRef(false);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    fetch('/api/projects')
      .then((r) => (r.ok ? r.json() : []))
      .then(setProjects)
      .catch(() => setProjects([]));
  }, []);

  // Read by the load-time check below, whose effect runs once and so would
  // otherwise see only the first render's phase.
  const phaseRef = useRef(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // Send a reviewer to the company questions before they fill anything in.
  // Only while the page is still composing: a slow answer must not navigate
  // away mid-upload (create() handles the 409 itself on that path).
  useEffect(() => {
    let cancelled = false;
    fetch('/api/welcome')
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => {
        if (cancelled || !s?.companyRequired) return;
        if (phaseRef.current !== 'compose' || draftRef.current) return;
        window.location.assign(companyProfilePath(`/new${window.location.search}`));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Back from the company form restores this page frozen on the uploading
  // screen. The 409 comes before anything is created, so no draft exists then;
  // once one does, the uploading screen is the recovery screen and must stay.
  useResetOnPageShow(() => {
    if (!draftRef.current) setPhase('compose');
  });

  // "Named automatically from your files — or type your own." Stops guessing as
  // soon as the user types.
  const derived = useMemo(
    () => derivePackageName(files.map((f) => f.path)),
    [files]
  );
  const effectiveName = nameTouched ? name : derived;

  // A new project defaults to the package's name, so the fast path is still
  // one field for anyone who doesn't care what the project is called. But it
  // is a DEFAULT, not a rule: the moment this is typed in it stops tracking,
  // and clearing it is allowed — create() asks for a name rather than
  // quietly resurrecting the one the user just deleted.
  const effectiveProjectName = projectNameTouched ? projectName : effectiveName;

  const parsedEmails = emails
    .split(/[,\s]+/)
    .map((e) => e.trim())
    .filter((e) => e.includes('@'));

  const create = async () => {
    setError(null);
    if (files.length === 0) {
      setError('Add at least one file.');
      return;
    }
    if (!effectiveName.trim()) {
      setError('Give the package a name.');
      return;
    }
    // Only when one is about to be created — picking an existing project
    // never reads this field, and it is hidden in that case.
    if (!projectId && !effectiveProjectName.trim()) {
      setError('Give the project a name.');
      return;
    }

    setPhase('uploading');

    try {
      // 1. Project — a new one unless an existing was picked. Its name is
      //    the user's if they typed one, and the package's if they did not,
      //    so the project layer still never blocks the fast path.
      let targetProject = projectId;
      if (!targetProject) {
        const res = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: effectiveProjectName.trim() }),
        });
        if (await isCompanyProfileRequired(res)) {
          window.location.assign(companyProfilePath(`/new${window.location.search}`));
          return;
        }
        const limit = await readPlanLimit(res);
        if (limit) {
          // Nothing was created yet, so compose is the right place to land.
          openUpgradeDialog(limit);
          setPhase('compose');
          return;
        }
        if (!res.ok) throw new Error('Could not create the project');
        targetProject = (await res.json()).id;
      }

      // 2. Package.
      const pkgRes = await fetch('/api/portals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: effectiveName.trim(),
          projectId: targetProject,
        }),
      });
      const pkgLimit = await readPlanLimit(pkgRes);
      if (pkgLimit) {
        // Only an existing project can be at its package limit, so no project
        // was created above and nothing exists yet: compose is right again.
        openUpgradeDialog(pkgLimit);
        setPhase('compose');
        return;
      }
      if (!pkgRes.ok) throw new Error('Could not create the package');
      const pkg = await pkgRes.json();

      // 3. Draft version.
      const versionRes = await fetch('/api/versions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portalId: pkg.id }),
      });
      if (!versionRes.ok) throw new Error('Could not start the submission');
      const version = await versionRes.json();
      setDraft({ portalId: pkg.id, versionId: version.id });
      draftRef.current = { portalId: pkg.id, versionId: version.id };

      // 4. Upload every file in parallel.
      const ok = await upload.start(files, {
        versionId: version.id,
        projectId: targetProject!,
        portalId: pkg.id,
      });

      if (!ok) {
        // Stay on the uploading screen so the failed rows can be retried. The
        // version is still a draft, so reviewers have seen nothing. Skipped
        // files alone are not an error: the person chose them, and is asked
        // below before anything is published without them.
        setError(upload.hasFailedOrBlocked() ? notUploadedMessage(upload.wasBlocked()) : null);
        return;
      }

      await finish(pkg.id, version.id);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Something went wrong');

      // Only fall back to compose when there is nothing to recover. Once a draft
      // exists, every byte may already be in R2 and every row in Postgres — and
      // the "Publish and open" recovery button lives inside the `uploading`
      // branch, so dropping to compose UNMOUNTED the one control that could
      // finish the job. The only remaining action then rebuilt a second project,
      // package and version and re-uploaded everything, stranding the first as an
      // unpublished phantom. Staying put keeps the recovery button on screen.
      if (!draftRef.current) setPhase('compose');
    }
  };

  /** Publish atomically, then invite, then open the package. */
  const finish = async (portalId: string, versionId: string) => {
    // create() and the buttons below can both get here: every file can have
    // landed while create() is still waiting on the lighter copies.
    if (finishingRef.current) return;
    finishingRef.current = true;
    setPublishing(true);
    const publishRes = await fetch('/api/versions/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        versionId,
        changelog: changelog.trim() || 'First submission',
        notify: false, // nobody is on the package yet
      }),
      // A dropped connection reads as a failed publish, so the button comes back.
    }).catch(() => null);
    if (!publishRes?.ok) {
      const data = (await publishRes?.json().catch(() => null)) ?? {};
      setError(data.error ?? 'Could not publish the submission');
      finishingRef.current = false;
      setPublishing(false);
      return;
    }

    let undelivered = 0;
    for (const email of parsedEmails) {
      const res = await fetch('/api/participants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portalId, email, role }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && !data.emailDelivered) undelivered++;
    }

    if (parsedEmails.length > 0 && undelivered === parsedEmails.length) {
      toast('Package created — copy the invite links to share it');
    } else if (parsedEmails.length > 0) {
      toast('Package created and invitations sent');
    } else {
      toast('Package created');
    }

    router.push(`/portal/${portalId}`);
  };

  const retryFailed = async (path: string) => {
    const ok = await upload.retry(path);
    // One row landing says nothing about the rest: a storage-full banner has to
    // outlive it while any other row is still failed or blocked.
    if (ok && !upload.hasFailedOrBlocked()) setError(null);
  };

  /**
   * Re-run every file that did not land (failed or blocked), then publish the
   * draft exactly as the first attempt would have. Only the unlanded files are
   * re-sent, so the ones already registered are not registered a second time.
   */
  const retryRemaining = async (portalId: string, versionId: string) => {
    setRetrying(true);
    try {
      const ok = await upload.retryFailed();
      // `ok` only speaks for the files this call re-ran. Publishing counts rows
      // (COUNT > 0), not completeness, so before it every file in the batch must
      // actually be done — allLanded() reads the hook's ref, which is already
      // current here, where `upload.allDone` would still be last render's value.
      if (!ok || !upload.allLanded()) {
        setError(upload.hasFailedOrBlocked() ? notUploadedMessage(upload.wasBlocked()) : null);
        return;
      }
      setError(null);
      await finish(portalId, versionId);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Something went wrong');
      finishingRef.current = false;
      setPublishing(false);
    } finally {
      setRetrying(false);
    }
  };

  /** Publish what is in and leave the rest out. Only ever by this click. */
  const publishWithout = async (portalId: string, versionId: string) => {
    if (!upload.canPublishWithout()) return;
    upload.releaseUnlanded();
    setError(null);
    try {
      await finish(portalId, versionId);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Something went wrong');
      finishingRef.current = false;
      setPublishing(false);
    }
  };

  return (
    <Shell>
      <TopBar
        home
        right={
          <Button variant="ghost" onClick={() => router.back()}>
            Cancel
          </Button>
        }
      />

      <Column width={740}>
        <h1 className="text-[28px] font-extrabold tracking-title text-stiko-ink">
          {phase === 'uploading' && effectiveName
            ? effectiveName
            : 'New package'}
        </h1>
        <p className="mt-1 text-[13px] text-stiko-muted">
          {phase === 'uploading'
            ? `Uploading ${upload.items.length} file${upload.items.length === 1 ? '' : 's'} · ${upload.doneCount} done · this stays open, you can keep working`
            : 'Drop your drawings and we’ll set everything else up.'}
        </p>

        <div className="mt-5 rounded-sheet bg-white p-[22px] shadow-stiko-panel">
          {error && (
            <div className="mb-4">
              <ErrorBanner>{error}</ErrorBanner>
            </div>
          )}

          {phase === 'uploading' ? (
            <div className="flex flex-col gap-4">
              {upload.items.map((item) => (
                <UploadProgressRow
                  key={item.path}
                  item={item}
                  // A row cannot be re-run while the batch is still being sent.
                  onRetry={upload.running ? undefined : retryFailed}
                  onSkip={publishing ? undefined : upload.skip}
                />
              ))}

              <Note>
                {!upload.busy && upload.skippedCount > 0
                  ? skippedMessage(upload.skippedCount, upload.doneCount)
                  : 'Nothing is published until every file lands, or until you choose to publish without the rest. Skip a file that is stuck and the others carry on.'}
              </Note>

              {/* Files left behind (a failure, or storage full): re-run just
                  those and publish. Only once the batch is idle — a row can
                  fail while its neighbours are still uploading, and publishing
                  then would leave them out. `retrying` keeps it mounted while
                  its own rows flip to uploading; allDone hands over to
                  "Publish and open" below so the two never stack. */}
              {draft &&
                !upload.allDone &&
                (retrying || (!upload.busy && upload.leftCount > 0)) && (
                <div className="flex flex-wrap justify-end gap-3">
                  {!retrying && upload.doneCount > 0 && (
                    <Button
                      variant={upload.anyFailed || upload.anyBlocked ? 'secondary' : 'primary'}
                      disabled={publishing}
                      onClick={() => publishWithout(draft.portalId, draft.versionId)}
                    >
                      {publishing ? 'Publishing…' : publishWithoutLabel(upload.leftCount)}
                    </Button>
                  )}
                  {(retrying || upload.anyFailed || upload.anyBlocked) && (
                    <Button
                      disabled={retrying || publishing}
                      onClick={() => retryRemaining(draft.portalId, draft.versionId)}
                    >
                      {retrying ? 'Retrying…' : 'Retry remaining files'}
                    </Button>
                  )}
                </div>
              )}

              {/* Once every retry has landed, the draft still needs
                  publishing — the automatic path already returned. */}
              {upload.allDone && draft && (
                <div className="flex justify-end">
                  <Button
                    disabled={publishing}
                    onClick={() => finish(draft.portalId, draft.versionId)}
                  >
                    {publishing ? 'Publishing…' : 'Publish and open'}
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-[18px]">
              <FileDropzone files={files} onFilesChange={setFiles} />

              <Field label="Package name">
                <Input
                  value={effectiveName}
                  onChange={(e) => {
                    setNameTouched(true);
                    setName(e.target.value);
                  }}
                  placeholder="Named automatically from your files — or type your own"
                />
              </Field>

              <div>
                <span className="mb-[6px] block text-[12px] font-bold text-stiko-secondary">
                  Add to
                </span>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-stiko-app px-3 py-[10px]">
                  <div className="flex min-w-0 items-center gap-2">
                    {projectId ? (
                      <span className="truncate text-[13px] font-semibold text-stiko-ink">
                        {projects.find((p) => p.id === projectId)?.name ??
                          'Existing project'}
                      </span>
                    ) : (
                      <span
                        className="rounded-chip px-[6px] py-[3px] text-[10px] font-extrabold uppercase"
                        style={{ background: '#F1F3FF', color: '#5B60FF' }}
                      >
                        New project
                      </span>
                    )}
                  </div>

                  {projects.length > 0 && (
                    <select
                      value={projectId ?? ''}
                      onChange={(e) => setProjectId(e.target.value || null)}
                      className="shrink-0 rounded-[8px] border-[1.5px] border-stiko-divider bg-white px-2 py-1 text-[12px] font-semibold text-stiko-ink outline-none focus:border-stiko-primary"
                    >
                      <option value="">New project</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {/* A new project used to be named after the package with no
                    way to say otherwise — the row just read "Same name as the
                    package". And a first-time user has no existing projects,
                    so the select above does not even render for them: that
                    was the ONLY path they had, and it named their project
                    for them. The field below is pre-filled, never
                    read-only. */}
                {!projectId && (
                  <Input
                    value={effectiveProjectName}
                    onChange={(e) => {
                      setProjectNameTouched(true);
                      setProjectName(e.target.value);
                    }}
                    aria-label="Project name"
                    placeholder="Name the project"
                    className="mt-2"
                  />
                )}
              </div>

              <div>
                <Field
                  label="Invite reviewers"
                  hint="(optional — they get an email)"
                >
                  {/* No portalId: the package does not exist yet. */}
                  <InviteeInput
                    multiple
                    value={emails}
                    onChange={setEmails}
                    placeholder="name@company.com, another@company.com"
                    className={`${inputClass} w-full`}
                  />
                </Field>
                {parsedEmails.length > 0 && (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[12px] text-stiko-muted">
                      {parsedEmails.length} invitee
                      {parsedEmails.length === 1 ? '' : 's'} as
                    </span>
                    <select
                      value={role}
                      onChange={(e) => setRole(e.target.value as Role)}
                      className="rounded-[8px] border-[1.5px] border-stiko-divider bg-white px-2 py-1 text-[12px] font-semibold capitalize text-stiko-ink outline-none focus:border-stiko-primary"
                    >
                      <option value="viewer">Viewer</option>
                      <option value="commenter">Commenter</option>
                      <option value="uploader">Uploader</option>
                    </select>
                  </div>
                )}
              </div>

              <Field label="What changed" hint="shown on the submission">
                <Input
                  value={changelog}
                  onChange={(e) => setChangelog(e.target.value)}
                  placeholder="First submission"
                />
              </Field>
            </div>
          )}
        </div>

        {phase === 'compose' && (
          <div className="mt-4 flex items-center justify-between">
            <span className="text-[12.5px] text-stiko-faint">
              You can add files and people at any time.
            </span>
            <Button onClick={create} disabled={files.length === 0}>
              Create &amp; send for review
            </Button>
          </div>
        )}
      </Column>
    </Shell>
  );
}

/**
 * The practice project only ever gets the demo upload (walkthrough step 3). The normal form is no
 * use there: the server refuses every other package in it. Not keyed on step 3, so the normal form
 * does not flash in while the viewer loads after Create (the step is 4 by then), and Back from
 * the viewer lands here again, where Create returns the same package. tour.projectId is the
 * practice project only while a run is active. It waits for the walkthrough state first, so the
 * normal form never flashes before the swap.
 */
function NewPackageRoute() {
  const searchParams = useSearchParams();
  const project = searchParams.get('project');
  const tour = useWalkthrough();
  if (project && !tour.ready) return null;
  if (project && tour.projectId === project) return <WalkthroughUpload />;
  return <NewPackage />;
}

export default function NewPackagePage() {
  return (
    <Suspense>
      <NewPackageRoute />
    </Suspense>
  );
}
