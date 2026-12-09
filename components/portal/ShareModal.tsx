'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';
import { walkthroughSignal } from '@/lib/walkthrough/signals';
import { submissionBadge, submissionTitle } from '@/lib/submissionName';
import InviteeInput from '@/components/portal/InviteeInput';
import { looksLikeEmail } from '@/lib/peopleSuggest';

type Role = 'viewer' | 'commenter' | 'uploader';
const ROLES: Role[] = ['viewer', 'commenter', 'uploader'];
const GRADIENT = 'linear-gradient(135deg, #8094F5, #5B60FF)';

export default function ShareModal({ isOpen, onClose, portalId }: { isOpen: boolean; onClose: () => void; portalId: string }) {
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('commenter');
  const [inviteCanDownload, setInviteCanDownload] = useState(false);
  const [linkRole, setLinkRole] = useState<Role>('viewer');
  const [busy, setBusy] = useState<'invite' | 'link' | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Who the last invite actually reached, and whether mail really went out.
  // The server sends the invitation itself; this modal used to throw that
  // answer away and tell people to copy a link the recipient had already been
  // emailed. `delivered` is false when no mail provider is configured, and the
  // copy-the-link fallback is the honest thing to show then.
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [delivered, setDelivered] = useState(false);
  const [allVersions, setAllVersions] = useState(true);
  const [scopeIds, setScopeIds] = useState<string[]>([]);
  // The link section gets its own scope state rather than sharing the email
  // invite's: the two controls are presented as independent, so narrowing an
  // email invite must not silently narrow a share link created afterwards
  // without ever showing a scope control in that section.
  const [linkAllVersions, setLinkAllVersions] = useState(true);
  const [linkScopeIds, setLinkScopeIds] = useState<string[]>([]);
  const [versions, setVersions] = useState<{ id: string; versionNumber: number; name?: string | null }[]>([]);

  // The walkthrough's practice package is deleted when the run ends, so nobody can be invited to
  // it. The server refuses (POST /api/participants answers 409); the disabled fieldset below only
  // explains why, even with the walkthrough hidden on a narrow window. tour.portalId is null
  // unless a run is active. On step 7, I understand moves on.
  const tour = useWalkthrough();
  const practice = tour.portalId !== null && tour.portalId === portalId;
  const understanding = practice && tour.onScreen && tour.step === 7;

  useEffect(() => {
    if (!isOpen) return;
    fetch(`/api/versions?portalId=${portalId}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((v) => setVersions(Array.isArray(v) ? v : []))
      .catch(() => setVersions([]));
  }, [isOpen, portalId]);

  // Reset the form each time the modal closes so a stale link/email doesn't reappear on reopen.
  useEffect(() => {
    if (!isOpen) {
      setEmail(''); setInviteCanDownload(false); setInviteLink(null); setShareLink(null);
      setError(null); setBusy(null); setCopied(null);
      setSentTo(null); setDelivered(false);
      setAllVersions(true); setScopeIds([]);
      setLinkAllVersions(true); setLinkScopeIds([]);
    }
  }, [isOpen]);

  const createInvite = async (
    emailValue: string,
    role: Role,
    canDownload = false,
    scopeAllVersions = true,
    scopeVersionIds: string[] = []
  ): Promise<{ link: string; emailDelivered: boolean } | null> => {
    // No recipient means a share link, and the route wants that said out loud
    // rather than inferred from the empty field.
    const shareLink = !emailValue;
    try {
      const res = await fetch('/api/participants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portalId,
          email: emailValue,
          role,
          shareLink,
          canDownload,
          allVersions: scopeAllVersions,
          versionIds: scopeVersionIds,
        }),
      });
      if (!res.ok) return null;
      const { token, emailDelivered } = await res.json();
      return {
        link: `${window.location.origin}/invite/${token}`,
        emailDelivered: Boolean(emailDelivered),
      };
    } catch {
      return null;
    }
  };

  const handleInvite = async () => {
    const recipient = email.trim();
    // The field now accepts a name to search by, so a non-empty value is no
    // longer proof of an address.
    if (!looksLikeEmail(recipient) || busy) return;
    setBusy('invite'); setError(null);
    try {
      const result = await createInvite(recipient, inviteRole, inviteCanDownload, allVersions, scopeIds);
      if (result) {
        setInviteLink(result.link);
        setDelivered(result.emailDelivered);
        setSentTo(recipient);
        setEmail('');
        // Otherwise this grant survives into the next address typed into the
        // same open modal, and a second person silently gets download rights
        // the owner never chose for them.
        setInviteCanDownload(false);
        setAllVersions(true);
        setScopeIds([]);
      } else {
        setError('Could not create the invite. Please try again.');
      }
    } finally { setBusy(null); }
  };

  const handleShareLink = async () => {
    if (busy) return;
    setBusy('link'); setError(null);
    try {
      // A share link may still carry a scope — unlike the download grant,
      // which is forced off for links, narrowing is safe on a forwardable
      // link because it only ever grants less than the sender chose. Its own
      // state, not the email invite's — see linkAllVersions above.
      const result = await createInvite('', linkRole, false, linkAllVersions, linkScopeIds);
      if (result) setShareLink(result.link);
      else setError('Could not create the link. Please try again.');
    } finally { setBusy(null); }
  };

  const inviteScopable = inviteRole === 'commenter' || inviteRole === 'viewer';
  // An empty scope admits nothing, silently — refused here rather than let
  // through to a route that now rejects it anyway.
  const inviteScopeEmpty = inviteScopable && !allVersions && scopeIds.length === 0;
  const linkScopable = linkRole === 'commenter' || linkRole === 'viewer';
  const linkScopeEmpty = linkScopable && !linkAllVersions && linkScopeIds.length === 0;

  const copy = (value: string, which: string) => {
    navigator.clipboard.writeText(value);
    setCopied(which);
    setTimeout(() => setCopied((c) => (c === which ? null : c)), 1500);
  };

  const selectCls = 'rounded-lg border border-stiko-border bg-white px-2.5 py-1.5 text-[12.5px] text-stiko-secondary capitalize focus:border-stiko-primary focus:ring-1 focus:ring-stiko-primary outline-none';
  const linkRow = (value: string, which: string) => (
    <div className="mt-2 flex items-center gap-2 rounded-lg bg-stiko-subtle p-2">
      <span className="flex-1 truncate text-[11.5px] text-stiko-secondary">{value}</span>
      <button onClick={() => copy(value, which)} className="text-[11px] font-bold text-stiko-primary hover:opacity-80">{copied === which ? 'Copied!' : 'Copy'}</button>
    </div>
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Share package">
      <div data-walkthrough="share-modal" className="flex flex-col gap-5">
        <fieldset disabled={practice} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
        {/* Invite by email */}
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-stiko-faint mb-2">Invite someone</p>
          <div className="flex items-center gap-2">
            <InviteeInput
              portalId={portalId}
              value={email}
              onChange={setEmail}
              className="w-full rounded-lg border border-stiko-border bg-white px-3 py-1.5 text-[12.5px] text-stiko-ink focus:border-stiko-primary focus:ring-1 focus:ring-stiko-primary outline-none"
            />
            <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)} className={selectCls}>
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button onClick={handleInvite} disabled={!looksLikeEmail(email) || busy === 'invite' || inviteScopeEmpty} className="text-white font-bold text-[12.5px] px-4 py-1.5 rounded-lg disabled:opacity-40 transition-[filter] hover:brightness-[0.97]" style={{ background: GRADIENT }}>
              {busy === 'invite' ? '…' : 'Send'}
            </button>
          </div>

          <label className="mt-2 flex items-center gap-2 text-[12.5px] font-semibold text-stiko-secondary">
            <input
              type="checkbox"
              checked={inviteCanDownload}
              onChange={(e) => setInviteCanDownload(e.target.checked)}
              className="h-[15px] w-[15px] accent-stiko-primary"
            />
            Can download files
          </label>

          {inviteScopable && versions.length > 0 && (
            <div className="mt-2">
              <span className="mb-[6px] block text-[12px] font-bold text-stiko-secondary">
                Submissions they can see
              </span>
              <label className="flex items-center gap-2 text-[12.5px] font-semibold text-stiko-secondary">
                <input
                  type="checkbox"
                  checked={allVersions}
                  onChange={(e) => setAllVersions(e.target.checked)}
                  className="h-[15px] w-[15px] accent-stiko-primary"
                />
                All submissions, including future ones
              </label>
              {!allVersions && (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {versions.map((v) => {
                    const on = scopeIds.includes(v.id);
                    return (
                      <button
                        key={v.id}
                        type="button"
                        title={submissionTitle(v)}
                        onClick={() =>
                          setScopeIds((prev) =>
                            prev.includes(v.id) ? prev.filter((x) => x !== v.id) : [...prev, v.id]
                          )
                        }
                        className={`rounded-full px-2.5 py-1 text-[11.5px] font-bold transition ${
                          on
                            ? 'bg-stiko-primary text-white'
                            : 'bg-stiko-app text-stiko-secondary hover:text-stiko-ink'
                        }`}
                      >
                        {submissionBadge(v.versionNumber)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {sentTo && delivered && (
            <div className="mt-2 rounded-lg px-2.5 py-2 text-[12px] font-semibold" style={{ background: '#EDFFDA', color: '#4B7A28' }}>
              Invite emailed to {sentTo}
            </div>
          )}
          {sentTo && !delivered && (
            <div className="mt-2 rounded-lg px-2.5 py-2 text-[12px] font-semibold" style={{ background: '#FFFCCE', color: '#7A5E00' }}>
              Invite created, but we couldn’t email it — send them this link instead.
            </div>
          )}

          {inviteLink && linkRow(inviteLink, 'invite')}

          <p className="mt-1.5 text-[11px] text-stiko-faint">
            {sentTo && delivered
              ? 'They can use the link above too — it’s the same invitation.'
              : 'We email them the invite link. It expires in 14 days.'}
          </p>
        </div>

        <div className="h-px bg-stiko-border" />

        {/* General share link */}
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-stiko-faint mb-2">Share a link</p>
          <div className="flex items-center gap-2">
            <select value={linkRole} onChange={(e) => setLinkRole(e.target.value as Role)} className={selectCls}>
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button onClick={handleShareLink} disabled={busy === 'link' || linkScopeEmpty} className="text-white font-bold text-[12.5px] px-4 py-1.5 rounded-lg disabled:opacity-40 transition-[filter] hover:brightness-[0.97]" style={{ background: GRADIENT }}>
              {busy === 'link' ? '…' : 'Create link'}
            </button>
          </div>

          {linkScopable && versions.length > 0 && (
            <div className="mt-2">
              <span className="mb-[6px] block text-[12px] font-bold text-stiko-secondary">
                Submissions they can see
              </span>
              <label className="flex items-center gap-2 text-[12.5px] font-semibold text-stiko-secondary">
                <input
                  type="checkbox"
                  checked={linkAllVersions}
                  onChange={(e) => setLinkAllVersions(e.target.checked)}
                  className="h-[15px] w-[15px] accent-stiko-primary"
                />
                All submissions, including future ones
              </label>
              {!linkAllVersions && (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {versions.map((v) => {
                    const on = linkScopeIds.includes(v.id);
                    return (
                      <button
                        key={v.id}
                        type="button"
                        title={submissionTitle(v)}
                        onClick={() =>
                          setLinkScopeIds((prev) =>
                            prev.includes(v.id) ? prev.filter((x) => x !== v.id) : [...prev, v.id]
                          )
                        }
                        className={`rounded-full px-2.5 py-1 text-[11.5px] font-bold transition ${
                          on
                            ? 'bg-stiko-primary text-white'
                            : 'bg-stiko-app text-stiko-secondary hover:text-stiko-ink'
                        }`}
                      >
                        {submissionBadge(v.versionNumber)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {shareLink && linkRow(shareLink, 'link')}
          <p className="mt-1.5 text-[11px] text-stiko-faint">
            Anyone with the link can sign in and join as {linkRole}. It stays
            usable by more than one person, expires in 14 days, and can be
            revoked from{' '}
            {practice ? (
              <span className="font-bold text-stiko-primary">Settings</span>
            ) : (
              <Link
                href={`/portal/${portalId}/settings`}
                onClick={onClose}
                className="font-bold text-stiko-primary hover:text-stiko-primary-hover"
              >
                Settings
              </Link>
            )}
            .
          </p>
        </div>

        {error && <p className="text-[12px] font-semibold text-[#B23A52]">{error}</p>}
        </fieldset>
        {practice && !understanding && (
          <p className="text-[12px] font-semibold text-stiko-secondary">
            Sharing is off for the walkthrough’s practice package.
          </p>
        )}
        {understanding && (
          <div className="flex justify-end">
            <Button
              onClick={() => {
                walkthroughSignal({ name: 'share-understood' });
                onClose();
              }}
            >
              I understand
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
