'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Shell, TopBar } from '@/components/ui/Shell';
import { ProjectGrid } from '@/components/home/ProjectGrid';
import EmptyDashboard from '@/components/home/EmptyDashboard';
import PackagesPanel from '@/components/home/PackagesPanel';
import NewProjectModal from '@/components/home/NewProjectModal';
import ProjectPanel from '@/components/home/ProjectPanel';
import TrashPanel from '@/components/home/TrashPanel';
import { HomeError, HomeSkeleton } from '@/components/home/HomeStates';
import type { NotificationRow } from '@/components/shell/NotificationTray';
import ActivityRail from '@/components/home/ActivityRail';
import ProjectSummaryPanel from '@/components/home/ProjectSummaryPanel';
import PlanBanner from '@/components/home/PlanBanner';
import RailToggle from '@/components/shell/RailToggle';
import AvatarMenu from '@/components/shell/AvatarMenu';
import HelpMenu from '@/components/shell/HelpMenu';
import CommandPalette from '@/components/shell/CommandPalette';
import { DISCLOSURE, type DisclosureState } from '@/lib/disclosure';
import {
  activityForProject,
  filterGroups,
  focusGroups,
  groupProjects,
  homeStats,
  needsYou,
  showFilterRow,
  type HomeFilter,
  type StatFocus,
} from '@/lib/home';
import type { PackageCard, ProjectSummary } from '@/lib/queries';
import { useToast } from '@/components/ui/Toast';
import type { BillingStatusPayload } from '@/lib/billing';
import { checkoutReturnToast } from '@/lib/upgradeCopy';
import { useWalkthrough } from '@/components/walkthrough/WalkthroughProvider';

/**
 * Owner home. Two states: first run, and the project cards.
 *
 * The cards cover every populated case — one package or fifty, owned or
 * invited. A project's packages never appear in the grid: selecting a card
 * opens them in the Packages panel docked on the right, which is what keeps a
 * card the same size at five packages as at one.
 */
export default function Home() {
  const router = useRouter();
  const { toast } = useToast();

  const [packages, setPackages] = useState<PackageCard[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [disclosure, setDisclosure] = useState<DisclosureState | null>(null);
  const [isGuestOnly, setIsGuestOnly] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  // The selected project's own activity, straight from the server — see activityForProject.
  // Tagged with its project so a late response for a project no longer selected is ignored.
  const [projectActivity, setProjectActivity] = useState<{
    projectId: string;
    rows: NotificationRow[];
  } | null>(null);
  // Bumped after anything marks activity read, so the project list refetches with the rest.
  const [activityVersion, setActivityVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [filter, setFilter] = useState<HomeFilter>('all');
  // A rail tile narrowing the grid to the packages it counts. Layered on top of `filter`.
  const [focus, setFocus] = useState<StatFocus | null>(null);
  const [peoplePanelProjectId, setPeoplePanelProjectId] = useState<string | null>(
    null
  );
  // The ⤢ control on each card opens the same panel, landing on the
  // cross-package view instead of the avatar stack's people view. Separate
  // state rather than a shared id + view pair: only one of the two is ever
  // non-null at a time (nothing opens both at once), and closing the panel
  // clears both together below.
  const [managePanelProjectId, setManagePanelProjectId] = useState<
    string | null
  >(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [hasTrash, setHasTrash] = useState(false);

  const [selected, setSelected] = useState<string | null>(null);
  // The last non-null selection, so the summary and Packages panels keep
  // their content for the whole close animation instead of emptying on the
  // way out.
  const [lastId, setLastId] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(true);

  // Read from localStorage in an effect, never as the initial state: this
  // component is still server-rendered, and a value the server cannot see
  // would make the first client render disagree with the HTML.
  useEffect(() => {
    const stored = window.localStorage.getItem('stiko.railOpen');
    if (stored !== null) setRailOpen(stored === 'true');
  }, []);

  const toggleRail = useCallback(() => {
    setRailOpen((v) => {
      window.localStorage.setItem('stiko.railOpen', String(!v));
      return !v;
    });
  }, []);

  const toggleProject = useCallback((id: string) => {
    setSelected((current) => (current === id ? null : id));
    setLastId(id);
    // Forced open, never forced closed: otherwise the summary panel would
    // animate open behind a hidden rail. The user's own choice to hide the
    // rail is never overridden in the other direction.
    setRailOpen(true);
    window.localStorage.setItem('stiko.railOpen', 'true');
  }, []);

  // Changing the filter clears the selection: the selected card may be about
  // to leave the grid, and a Packages panel for a card nobody can see has no
  // visible owner.
  const changeFilter = (key: HomeFilter) => {
    if (key === filter) return;
    setFilter(key);
    setSelected(null);
  };

  // Same reason as changeFilter: the selected card may be about to leave the grid.
  const changeFocus = useCallback((next: StatFocus | null) => {
    setFocus(next);
    setSelected(null);
  }, []);

  // Two entry points share one ProjectPanel instance (see panelProjectId /
  // panelView below). Each clears the other's id on open, not just on close —
  // without that, opening one while the other is still set from a previous
  // open (never closed, just superseded) would leave both non-null and the
  // people-takes-precedence merge below would show the wrong view.
  const openPeoplePanel = useCallback((id: string) => {
    setManagePanelProjectId(null);
    setPeoplePanelProjectId(id);
  }, []);
  const openManagePanel = useCallback((id: string) => {
    setPeoplePanelProjectId(null);
    setManagePanelProjectId(id);
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [homeRes, notifRes] = await Promise.all([
        fetch('/api/home'),
        fetch('/api/notifications'),
      ]);

      if (!homeRes.ok) {
        // A failure must never render as "still loading". Without this the
        // skeleton stays on screen forever and the real cause is invisible.
        const body = await homeRes.json().catch(() => ({}));
        setError(
          homeRes.status === 401
            ? 'Your session has expired.'
            : (body.error ?? `Couldn’t load your packages (${homeRes.status}).`)
        );
        return;
      }

      const data = await homeRes.json();
      setPackages(data.packages);
      setProjects(data.projects ?? []);
      setDisclosure(data.disclosure);
      setIsGuestOnly(data.isGuestOnly);

      // Notifications are supporting detail; losing them must not take the
      // whole screen down.
      if (notifRes.ok) setNotifications(await notifRes.json());
    } catch (err) {
      console.error('Failed to load home', err);
      setError('Couldn’t reach the server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Stripe Checkout lands here as /?billing=success (via /api/billing/return)
  // or /?billing=cancelled. The return route redirects to ?billing=success on
  // some failure paths too, so the param is not proof: the plan is read back
  // from /api/billing/status and "You're on Standard" is said only if the
  // server agrees (checkoutReturnToast). This page reads no other query param,
  // so the whole query is dropped once handled and a refresh does not repeat
  // the toast. The ref makes the toast fire once under StrictMode's
  // double-invoked dev effects, which would otherwise run it twice before the
  // replace takes effect.
  const billingHandled = useRef(false);
  useEffect(() => {
    if (billingHandled.current) return;
    const result = new URLSearchParams(window.location.search).get('billing');
    if (!result) return;
    billingHandled.current = true;
    if (result === 'success') {
      fetch('/api/billing/status')
        .then((r) => (r.ok ? (r.json() as Promise<BillingStatusPayload>) : null))
        .catch(() => null)
        .then((status) => toast(checkoutReturnToast(status?.plan)));
    }
    router.replace('/');
  }, [router, toast]);

  const reloadActivity = useCallback(() => {
    load();
    setActivityVersion((v) => v + 1);
  }, [load]);

  useEffect(() => {
    if (selected === null) return;
    let cancelled = false;
    fetch(`/api/notifications?projectId=${encodeURIComponent(selected)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((rows: NotificationRow[] | null) => {
        if (!cancelled && rows) setProjectActivity({ projectId: selected, rows });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selected, activityVersion]);

  // The first-run screen is also where you land after deleting your only
  // project, so the trash cannot simply be absent from it — that would strand
  // 28 days of recoverable content behind no door at all. But a real
  // first-run user's trash is empty and the button there is pure noise, so
  // the screen asks before offering it. Scoped to the branch that renders
  // that screen: the populated dashboard never pays for this call.
  const dashboardIsEmpty =
    !loading && packages.length === 0 && projects.length === 0;

  useEffect(() => {
    if (!dashboardIsEmpty) return;
    let cancelled = false;
    fetch('/api/trash')
      .then((res) => (res.ok ? res.json() : []))
      .then((body) => {
        if (!cancelled) setHasTrash(Array.isArray(body) && body.length > 0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dashboardIsEmpty]);

  const groups = useMemo(
    () => groupProjects(packages, projects),
    [packages, projects]
  );

  // A reload can remove the selected project (deleted, or access revoked).
  // Clear the selection with it; otherwise `selected` keeps pointing at the
  // gone id and both panels spring back open, unprompted, if it is restored.
  useEffect(() => {
    if (selected !== null && !groups.some((g) => g.project.id === selected)) {
      setSelected(null);
    }
  }, [groups, selected]);

  // Owned/Shared only — what the rail's tiles count over, so focusing one tile never changes
  // the other two numbers.
  const filtered = useMemo(() => {
    // The pills unmount when there is nothing to filter; without this the last
    // selection would keep filtering a grid the user can no longer unfilter.
    const active = showFilterRow(groups) ? filter : 'all';
    return filterGroups(groups, active);
  }, [groups, filter]);
  const filteredPackages = useMemo(() => filtered.flatMap((g) => g.packages), [filtered]);

  // A focus whose tile has dropped to zero (a reload after reading everything, say) would leave
  // an empty grid with the reason hidden in the rail, so it lapses on its own. Derived, so there
  // is no effect to race.
  const stats = homeStats(filteredPackages);
  const activeFocus: StatFocus | null =
    focus === null
      ? null
      : (focus === 'needsYou' ? stats.needsYou : focus === 'comments' ? stats.openComments : stats.inReview) > 0
        ? focus
        : null;

  const visible = useMemo(() => focusGroups(filtered, activeFocus), [filtered, activeFocus]);

  const newPackage = () => router.push('/new');

  const tour = useWalkthrough();

  // Step 1: New project makes the practice project instead of opening the dialog.
  const startNewProject = () => {
    if (tour.onScreen && tour.step === 1) {
      void tour.createProject(false);
      return;
    }
    setNewProjectOpen(true);
  };

  // The walkthrough made or removed its project (step 1, Skip step, Skip walkthrough): show it.
  const seenTourProject = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!tour.ready) return;
    if (seenTourProject.current === undefined) {
      seenTourProject.current = tour.projectId;
      return;
    }
    if (seenTourProject.current === tour.projectId) return;
    seenTourProject.current = tour.projectId;
    void load();
  }, [tour.ready, tour.projectId, load]);

  // Step 2: open the practice project's Packages panel, where Add a package lives, and keep it
  // open: closing it (the dim swallows clicks, but Tab and Enter reach its close button) or picking
  // another project brings it back, because the lit button lives inside it. A rail-tile filter is
  // dropped too: it hides the empty practice project, so the panel could never open. Each setter
  // runs only when its value differs, so this settles after one pass.
  useEffect(() => {
    if (!tour.onScreen || tour.step !== 2 || !tour.projectId) return;
    if (!groups.some((g) => g.project.id === tour.projectId)) return;
    if (focus !== null) setFocus(null);
    if (selected !== tour.projectId) setSelected(tour.projectId);
    if (lastId !== tour.projectId) setLastId(tour.projectId);
    setRailOpen(true);
  }, [tour.onScreen, tour.step, tour.projectId, groups, selected, lastId, focus]);

  if (loading) return <HomeSkeleton />;

  // Anything that isn't "still loading" gets a real answer, never the skeleton.
  if (error || !disclosure) return <HomeError message={error} onRetry={load} />;

  // 03: everything on the right of the top bar is earned.
  const showSearch = DISCLOSURE.showSearch(disclosure);
  const showBell = DISCLOSURE.showNotifications(disclosure);

  const topBarRight = (
    <>
      {showSearch && (
        <button
          onClick={() => {
            // The palette owns search; the field is its affordance.
            document.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'k', metaKey: true })
            );
          }}
          className="hidden items-center gap-2 whitespace-nowrap rounded-[10px] bg-stiko-app px-3 py-[7px] text-[12.5px] text-stiko-faint transition duration-150 hover:text-stiko-muted md:flex"
        >
          <svg
            className="h-[15px] w-[15px]"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
          >
            <path d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
          </svg>
          Search packages, files, comments
        </button>
      )}
      {showBell && (
        <RailToggle
          open={railOpen}
          hasUnread={notifications.some((n) => !n.readAt)}
          onToggle={toggleRail}
        />
      )}
      <HelpMenu hasProjects />
      <AvatarMenu />
    </>
  );

  // First run, and the aftermath of deleting everything: the real dashboard, empty.
  if (packages.length === 0 && projects.length === 0) {
    return (
      <Shell>
        <TopBar
          right={
            <>
              <HelpMenu hasProjects={false} />
              <AvatarMenu />
            </>
          }
        />
        <PlanBanner />
        <EmptyDashboard onNewProject={startNewProject} glowAllowed={tour.glowAllowed} />

        {/* Absent for a real first run — see the dashboardIsEmpty effect
            above. It reappears only if this screen is the aftermath of
            deleting everything, which is the one case where the trash has
            something in it and no other door. */}
        {hasTrash && <TrashButton onClick={() => setTrashOpen(true)} />}
        <TrashPanel
          isOpen={trashOpen}
          onClose={() => setTrashOpen(false)}
          onRestored={load}
        />
        <NewProjectModal
          isOpen={newProjectOpen}
          onClose={() => setNewProjectOpen(false)}
          onCreated={load}
        />
        <CommandPalette packages={packages} onNewPackage={newPackage} />
      </Shell>
    );
  }

  const visiblePackages = visible.flatMap((g) => g.packages);
  const needsYouCount = visiblePackages.filter(needsYou).length;
  const subline = [
    `${visible.length} ${visible.length === 1 ? 'project' : 'projects'}`,
    `${visiblePackages.length} ${visiblePackages.length === 1 ? 'package' : 'packages'}`,
    needsYouCount > 0 ? `${needsYouCount} new for you` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  // The last selection, not the current one — both panels keep rendering it
  // while they animate shut.
  // From the focused groups when a tile is active, so the Packages panel lists the same subset
  // the card now describes.
  const panelGroup =
    (activeFocus ? visible : groups).find((g) => g.project.id === lastId) ?? null;
  const panelOpen = selected !== null && panelGroup !== null;

  // Whichever entry point was used last — the avatar stack (people) or the
  // card's ⤢ control (manage) — wins; the other is always null at that point,
  // since opening either sets the other back to null via the shared onClose.
  const panelProjectId = peoplePanelProjectId ?? managePanelProjectId;
  const panelView: 'everyone' | 'packages' =
    peoplePanelProjectId !== null ? 'everyone' : 'packages';

  return (
    <Shell>
      <TopBar right={topBarRight} />

      {/* A sibling between the top bar and the content row, shrink-0, so the
          row below (flex-1, min-h-0) simply gives up the banner's height and
          12px gap: the fixed-size cards scroll inside it and the docked
          Packages panel and rail (h-full of the row) stay inside the viewport.
          Renders nothing unless a Free owner is near a limit. */}
      <PlanBanner />

      {/* Clicking the page background deselects. Everything that would be
          closing the thing you just clicked inside of — a card, the panels,
          the rail, the header's own controls — stops the event itself.

          From lg up this is a row: rail (left, via its own lg:order-first),
          card grid, Packages panel. Below lg it is a scrolling column of grid
          then rail, and the Packages panel is a fixed overlay.

          The Packages panel comes before the rail in the DOM on purpose: tab
          and screen-reader order reach the selected project's packages right
          after the grid, not after the whole activity feed. The rail's own
          lg:order-first is what still puts it on the left visually. */}
      <div
        onClick={() => setSelected(null)}
        className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-1 lg:flex-row lg:gap-3 lg:overflow-visible"
      >
        {/* flex-none (not flex-1) below lg: this is a flex column here, and
            the rail is shrink-0 with a content-driven height — once the rail's
            content is taller than this row (a handful of notifications is
            enough on a phone), flex-1's flex-basis:0% has nothing to grow into
            and the column collapses to 0px, rendering the grid UNDER the rail
            instead of above it. flex-none makes this column size to its own
            content. lg:flex-1 restores fill-remaining-space once the layout is
            a row. Every child is shrink-0: this is a scrolling flex column
            from lg up, and a shrinkable child would be squashed instead of
            scrolled. */}
        {/* [overflow-anchor:none] is load-bearing for the card glide. With
            scroll anchoring on (the default), once this column is scrolled a
            column-count change makes the browser shift scrollTop to keep the
            first visible card in place — in the same layout pass, before
            useGridGlide's ResizeObserver runs — so every glide would start a
            row away from where the card was painted: a snap, then a slide.
            `relative` makes this column the grid's offsetParent, so the
            grid's offsetTop — which useGridGlide reads to catch the header
            re-wrapping — does not change as the column scrolls. */}
        <div className="relative flex min-h-0 flex-none flex-col [overflow-anchor:none] lg:min-w-[240px] lg:flex-1 lg:overflow-y-auto lg:px-2">
          <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 px-[2px] pb-4 pt-5">
            <div>
              {/* Title and count share a baseline rather than stacking: the
                  count is an attribute of the title, not a second heading, and
                  side by side it reads as one line instead of two. */}
              <div className="flex flex-wrap items-baseline gap-3">
                <h1 className="text-[20px] font-extrabold tracking-title text-stiko-ink">
                  Your projects
                </h1>
                <p className="text-[12.5px] text-stiko-muted">{subline}</p>
                {activeFocus && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      changeFocus(null);
                    }}
                    title="Show everything"
                    className="flex items-center gap-[6px] self-center rounded-pill bg-stiko-tint py-[3px] pl-[10px] pr-[7px] text-[11.5px] font-bold text-stiko-primary transition duration-150 hover:brightness-95"
                  >
                    Only: {FOCUS_LABEL[activeFocus]}
                    <svg className="h-[10px] w-[10px]" fill="none" viewBox="0 0 12 12" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                      <path d="M2 2l8 8M10 2l-8 8" />
                    </svg>
                  </button>
                )}
              </div>
              {/* The only place in the product that states this contract to an
                  invited-only user: they never publish, so the sole signal
                  that a new version exists is the email that goes out when
                  one is pushed. */}
              {isGuestOnly && (
                <p className="mt-[3px] text-[12.5px] text-stiko-muted">
                  You&apos;ll get an email whenever a new submission lands.
                </p>
              )}
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-[6px]"
            >
              {showFilterRow(groups) && (
                <>
                  {(
                    [
                      ['all', 'All'],
                      ['owned', 'Owned by me'],
                      ['shared', 'Shared with me'],
                    ] as [HomeFilter, string][]
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => changeFilter(key)}
                      className={`rounded-[9px] border-[1.5px] px-[11px] py-[6px] text-[12px] font-bold transition duration-150 ${
                        filter === key
                          ? 'border-stiko-border-strong bg-white text-stiko-ink'
                          : 'border-transparent bg-transparent text-stiko-muted hover:text-stiko-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  <span
                    className="bg-stiko-divider"
                    style={{ width: 1, height: 20, margin: '0 4px' }}
                  />
                </>
              )}

              <button
                data-walkthrough="new-project"
                onClick={startNewProject}
                className="flex items-center gap-[6px] rounded-[10px] bg-gradient-to-br from-[#8094F5] to-[#5B60FF] px-[14px] py-2 text-[12.5px] font-bold text-white shadow-stiko-primary transition duration-150 hover:brightness-[1.04]"
              >
                <svg
                  className="h-[13px] w-[13px]"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2.8}
                  strokeLinecap="round"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
                New project
              </button>
            </div>
          </div>

          <ProjectGrid
            groups={visible}
            selectedId={selected}
            onToggle={toggleProject}
            onOpenPeople={openPeoplePanel}
            onOpenPanel={openManagePanel}
          />

          {/* Trash's row. From lg up it is the column's last child: mt-auto
              drops it to the column's bottom when the grid is short, and
              sticky bottom-0 pins it there while a long grid scrolls under
              it. Being inside the scroll container's content box is what
              lines it up with the cards' right edge and keeps it off the
              scrollbar — and as the Packages panel opens and this column
              narrows, it travels left with the column's edge. It also takes
              space at the end of the content, so the last row of cards always
              scrolls clear of it. Below lg the button is fixed instead (see
              TrashButton) and this row collapses to nothing.
              pointer-events-none so the strip never blocks the cards behind
              it; the button re-enables its own. */}
          <div className="pointer-events-none shrink-0 lg:sticky lg:bottom-0 lg:z-10 lg:mt-auto lg:flex lg:justify-end lg:px-1 lg:pt-4">
            <TrashButton docked onClick={() => setTrashOpen(true)} />
          </div>
        </div>

        <PackagesPanel
          group={panelGroup}
          open={panelOpen}
          onClose={() => setSelected(null)}
          onOpenPeople={openPeoplePanel}
        />

        {notifications.length > 0 && (
          <ActivityRail
            notifications={
              selected === null
                ? notifications
                : projectActivity?.projectId === selected
                  ? projectActivity.rows
                  : activityForProject(notifications, selected)
            }
            scope={
              selected === null
                ? null
                : {
                    projectId: selected,
                    name: groups.find((g) => g.project.id === selected)?.project.name ?? 'This project',
                    loaded: projectActivity?.projectId === selected,
                  }
            }
            packages={filteredPackages}
            focus={activeFocus}
            onFocusChange={changeFocus}
            railOpen={railOpen}
            onChanged={reloadActivity}
            onCollapse={toggleRail}
            summary={
              <ProjectSummaryPanel
                group={panelGroup}
                open={panelOpen}
                onClose={() => setSelected(null)}
              />
            }
          />
        )}

        {/* Below lg Trash is fixed to the window corner, so the end of this
            scroll needs room for it — without this the last card's ⤢ (or the
            rail's last row, when there is one) sits permanently under the
            button. From lg up the sticky Trash row inside the grid column
            takes its own space, so this is hidden there. */}
        <div className="h-10 shrink-0 lg:hidden" />
      </div>

      <NewProjectModal
        isOpen={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        onCreated={load}
      />
      <ProjectPanel
        group={groups.find((g) => g.project.id === panelProjectId) ?? null}
        isOpen={panelProjectId !== null}
        onClose={() => {
          setPeoplePanelProjectId(null);
          setManagePanelProjectId(null);
        }}
        onChanged={load}
        initialView={panelView}
      />
      <TrashPanel
        isOpen={trashOpen}
        onClose={() => setTrashOpen(false)}
        onRestored={load}
      />
      <CommandPalette packages={packages} onNewPackage={newPackage} />
    </Shell>
  );
}

/** The header chip's wording for each rail tile, matching the tile's own label. */
const FOCUS_LABEL: Record<StatFocus, string> = {
  needsYou: 'new for you',
  comments: 'packages with comments',
  inReview: 'waiting on reviewers',
};

/**
 * The trash door — bottom-right.
 *
 * `docked` is the populated dashboard. From lg up the button sits static in
 * the sticky row at the foot of the card-grid column (see the note at that
 * row), so it is pinned to that column's bottom-right rather than to the
 * window and glides left, never over the Packages panel, as the panel opens.
 *
 * Everywhere else — the welcome screen, and the dashboard below lg where the
 * column is not a fixed-height scroller — it is fixed to the window's corner,
 * on the shell's own 12px gutter. `fixed` resolves against the viewport
 * because no ancestor carries a transform, filter or will-change: the card
 * glides animate transforms on the CARDS, which are siblings, not ancestors.
 * Putting one on an ancestor later would silently re-anchor this button.
 *
 * z-30 is chosen, not inherited: above everything the dashboard paints, below
 * the Packages overlay (z-40) that covers it below lg, and below Drawer
 * (z-58/59) so the trash panel's own scrim covers this button once it opens.
 *
 * Rendered by this file and nowhere else — the trash belongs to the projects
 * dashboard, so it never follows the user into a portal, a settings page or
 * the review viewport.
 */
function TrashButton({
  onClick,
  docked = false,
}: {
  onClick: () => void;
  docked?: boolean;
}) {
  return (
    <button
      type="button"
      // The page root deselects on background click. Without this the click
      // opens the panel and then bubbles up and clears the selection in the
      // same React batch. Harmless on the first-run branch, which has no such
      // handler.
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title="Deleted projects and packages"
      className={`pointer-events-auto fixed bottom-3 right-3 z-30 flex items-center gap-2 rounded-[10px] border border-stiko-sheet bg-white px-[13px] py-2 text-[12.5px] font-bold text-stiko-secondary shadow-stiko-lift transition duration-150 hover:text-stiko-ink hover:shadow-stiko-sheet focus:outline-none focus-visible:shadow-stiko-focus ${
        docked ? 'lg:static' : ''
      }`}
    >
      <svg
        className="h-[13px] w-[13px]"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
      </svg>
      Trash
    </button>
  );
}
