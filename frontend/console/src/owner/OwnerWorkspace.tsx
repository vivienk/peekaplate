import {
  canonicalJson,
  type OwnerVenue,
  type RestaurantProfile,
  type RestaurantSetup,
} from '@peekaplate/contracts';
import {
  OWNER_REPORT_QUESTION_MAX_LENGTH,
  type OwnerReportQuestionResult,
} from '@peekaplate/contracts/owner-analysis';
import { resolveOwnerQuestionPeriod } from '@peekaplate/contracts/owner-question-period';
import {
  isOwnerPacificDisplayVersion,
  isOwnerProductionCalendarVersion,
  isOwnerRangeVersion,
  OWNER_PRODUCTION_DAY_VERSION,
  OWNER_PRODUCTION_TODAY_VERSION,
  OWNER_REPORT_LIFETIME_VERSION,
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
  type OwnerDishReport,
  type OwnerReportRangeRequest,
  ownerPacificTodayRange,
  ownerReportCalendarDay,
  ownerReportMidnight,
  visibleOwnerReportCount,
} from '@peekaplate/contracts/owner-report';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { OwnerAuthRuntime, SignedInOwner } from '../auth/supabase-auth';
import type { RestaurantDetails as Details } from '../onboarding/details';
import { OnboardingLayout, OwnerAccountMenu } from '../onboarding/OnboardingLayout';
import { RestaurantDetails } from '../onboarding/RestaurantDetails';
import { focusScreenHeading } from '../onboarding/useHeadingFocus';
import {
  OwnerAnalysisAccessError,
  OwnerAnalysisReferenceError,
} from '../owner-dashboard/ai-preview/analysis-client';
import { mergeCategories } from '../owner-dashboard/category-field';
import {
  handleComposerKeyDown,
  isNearBottom,
  syncTextareaHeight,
} from '../owner-dashboard/chat-state';
import { Btn } from '../owner-dashboard/controls';
import { type DateRange, toReportRange, type UtcWindow } from '../owner-dashboard/date-range';
import { DateRangeFilter } from '../owner-dashboard/date-range-filter';
import { Actions, type LiveMenuRow, Overview, type Page, Report } from '../owner-dashboard/pages';
import {
  fetchOwnerReport,
  fetchOwnerReportCsv,
  type ReportState,
} from '../owner-dashboard/report-api';
import {
  formatOwnerReportTime,
  OWNER_REPORT_STATE_TEXT,
  ReportView,
  useOwnerReport,
} from '../owner-dashboard/report-data';
import { formatOwnerReportCell, formatOwnerReportValue } from '../owner-dashboard/report-format';
import { reportSummary } from '../owner-dashboard/report-summary';
import { LineChart } from '../owner-dashboard/ui';
import { createOwnerMenuClient, newCommandId, OwnerMenuApiError } from '../owner-menu/api';
import { Button, Input } from '../ui';
import { FirstDashboardAside, FirstDashboardTopbar } from './FirstDashboard';
import { Icon } from './icons';
import type { MenuSnapshot } from './menu-snapshot';
import { OwnerChatAnswer, OwnerChatQuestion, OwnerChatSuggestions } from './OwnerChat';
import { OwnerMenuWorkspace } from './OwnerMenuWorkspace';
import { type OwnerPage, OwnerShell } from './OwnerShell';
import { fetchOwnerActions, type OwnerActionsState } from './owner-actions-api';
import {
  deriveReportReviewSuggestion,
  ReportReviewSuggestion,
  useReportReviewSuggestion,
} from './ReportReviewSuggestion';
import { createOwnerReportQuestionClient } from './report-question-client';
import { OWNER_PAGE_LABELS } from './routes';
import { useOwnerPage } from './useOwnerPage';
import {
  createRestaurant,
  fetchOwnerWorkspace,
  readWorkspaceApiBase,
  restaurantDetailsSaver,
  type WorkspaceState,
} from './workspace-api';
import './owner.css';
import '../owner-dashboard/owner-dashboard.css';
import './workspace.css';

export function ownerDashboardPages(
  permission: string | undefined,
  verified: boolean,
  published: boolean | null,
): ReadonlySet<OwnerPage> {
  return new Set<OwnerPage>(
    permission === 'owner' && (verified || published === true)
      ? ['setup', 'overview', 'report', 'performance', 'menu', 'actions']
      : ['setup', 'menu'],
  );
}

export function OwnerWorkspace({
  auth,
  owner,
  apiBase,
  production = false,
  aiEnabled = false,
  dishAssistanceEnabled = false,
  onSessionExpired,
  onSignOut,
  signingOut,
}: {
  auth: OwnerAuthRuntime;
  owner: SignedInOwner;
  apiBase: string | null;
  production?: boolean;
  /** Enables questions about the live report. Off unless the build turns it on. */
  aiEnabled?: boolean;
  dishAssistanceEnabled?: boolean;
  onSessionExpired: () => void;
  onSignOut: () => void;
  signingOut: boolean;
}) {
  const [state, setState] = useState<WorkspaceState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [createdCategories, setCreatedCategories] = useState<Record<string, string[]>>({});
  const [navigation, setNavigation] = useState(0);
  const [firstProfile, setFirstProfile] = useState<{
    venueId: string;
    status: RestaurantProfile['status'];
    navigation: number;
  } | null>(null);
  const [deniedReportScope, setDeniedReportScope] = useState<string | null>(null);
  const [reportRanges, setReportRanges] = useState<
    Record<string, { value: DateRange; window: UtcWindow; maxDays: number } | null>
  >({});
  const [detailsRequested, setDetailsRequested] = useState(false);
  const [dirty, setDirty] = useState(false);
  const canLeave = useCallback(
    () =>
      !dirty || window.confirm('Leave these unsaved changes? Your saved draft stays available.'),
    [dirty],
  );
  const resetView = useCallback(() => {
    setDetailsRequested(false);
    setNavigation((value) => value + 1);
  }, []);
  const [page, setPage] = useOwnerPage(production, canLeave, resetView);
  const [menuRead, setMenuRead] = useState<{ actor: string; value: MenuSnapshot | null } | null>(
    null,
  );
  const updateMenu = useCallback(
    (value: MenuSnapshot | null) => setMenuRead({ actor: owner.id, value }),
    [owner.id],
  );
  const [setupRead, setSetupRead] = useState<{ actor: string; value: RestaurantSetup } | null>(
    null,
  );
  const updateSetup = useCallback(
    (value: RestaurantSetup | null) => setSetupRead(value ? { actor: owner.id, value } : null),
    [owner.id],
  );
  const pickerId = useId();
  const getAccessToken = useCallback(() => auth.accessTokenFor(owner.id), [auth, owner.id]);

  useEffect(() => {
    if (!apiBase) return;
    void attempt;
    const controller = new AbortController();
    void fetchOwnerWorkspace({
      apiBase,
      actorId: owner.id,
      getAccessToken,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setState(result);
      if (result.kind === 'signed_out') onSessionExpired();
    });
    return () => controller.abort();
  }, [apiBase, owner.id, getAccessToken, attempt, onSessionExpired]);

  const refresh = useCallback(() => {
    setDetailsRequested(false);
    setFirstProfile(null);
    setState({ kind: 'loading' });
    setMenuRead(null);
    setSetupRead(null);
    setPage('setup', 'replace');
    setAttempt((value) => value + 1);
  }, [setPage]);
  const accessFailure = useCallback(
    (kind: 'signed_out' | 'denied') => {
      if (kind === 'signed_out') onSessionExpired();
      else refresh();
    },
    [onSessionExpired, refresh],
  );
  const venues = state.kind === 'ready' ? state.venues : [];
  const selected =
    venues.find((venue) => venue.venueId === selectedId) ??
    (production || (!selectedId && venues.length === 1) ? venues[0] : undefined);
  const workspaceSetup =
    setupRead?.actor === owner.id && setupRead.value.venueId === selected?.venueId
      ? setupRead.value
      : {
          venueId: selected?.venueId ?? '',
          restaurantName: selected?.name ?? '',
          detailsStatus: 'unknown' as const,
          menuAdded: null,
          menuVerified: null,
          published: null,
        };
  const menu =
    menuRead?.actor === owner.id && menuRead.value?.venueId === selected?.venueId
      ? menuRead.value
      : null;
  const pages = ownerDashboardPages(
    selected?.permission,
    menu?.verified === true && menu.dishes.length > 0,
    workspaceSetup.published,
  );
  const activePage = pages.has(page) ? page : 'setup';
  const checkingPage = selected?.permission === 'owner' && !menuRead && !pages.has(page);
  const workspaceReady = state.kind === 'ready' && !checkingPage;
  const readyPage = workspaceReady ? (selected ? activePage : 'setup') : null;
  const workspaceError = state.kind !== 'ready' && state.kind !== 'loading';
  useEffect(() => {
    if (production && workspaceReady)
      setPage(selected && page === activePage ? page : 'setup', 'replace');
  }, [activePage, page, production, selected, setPage, workspaceReady]);
  useEffect(() => {
    if (!production) return;
    const previousTitle = document.title;
    document.title = readyPage
      ? `PeekaPlate · ${OWNER_PAGE_LABELS[readyPage]}`
      : workspaceError
        ? 'PeekaPlate · Restaurant workspace unavailable'
        : 'PeekaPlate · Loading';
    if (!readyPage)
      return () => {
        document.title = previousTitle;
      };
    const frame = window.requestAnimationFrame(() => {
      const main = document.getElementById('owner-content');
      if (!main) return;
      main.closest('.owner-main')?.scrollTo(0, 0);
      window.scrollTo(0, 0);
      main.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      document.title = previousTitle;
    };
  }, [production, readyPage, workspaceError]);
  useEffect(() => {
    if (!production || selected || state.kind !== 'ready' || !dirty) return;
    function onUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty, production, selected, state.kind]);
  const scope = selected ? `${owner.id}:${selected.venueId}` : '';
  const reportScope = JSON.stringify([scope, apiBase]);
  const reportRange = reportRanges[reportScope];
  const reportPage =
    activePage === 'overview' || activePage === 'report' || activePage === 'performance';
  const showAi =
    aiEnabled &&
    selected?.permission === 'owner' &&
    (reportPage || workspaceSetup.published === true);
  // Dashboard selection is separate from the default chat question scope.
  // After a report denial, rechecking membership must not restart the background read in a loop.
  const {
    state: reportState,
    rangeMaxDays,
    retry,
    reload,
    refreshing,
    refreshFailed,
  } = useOwnerReport(
    apiBase &&
      selected?.permission === 'owner' &&
      (reportPage || (showAi && deniedReportScope !== reportScope))
      ? {
          mode: 'live',
          apiBase,
          venueId: selected.venueId,
          getAccessToken,
          range: reportRange?.window,
        }
      : null,
  );
  const reportRangeLimit =
    rangeMaxDays ??
    (reportState.kind === 'loading' ||
    reportState.kind === 'unavailable' ||
    reportState.kind === 'invalid' ||
    reportState.kind === 'error'
      ? reportRange?.maxDays
      : undefined);
  const aiScope =
    selected?.permission === 'owner' &&
    deniedReportScope !== reportScope &&
    reportState.kind !== 'signed_out' &&
    reportState.kind !== 'denied'
      ? reportScope
      : '';
  const readyReportState = aiScope && reportState.kind === 'ready' ? reportState : null;
  const aiReportState = showAi ? readyReportState : null;
  const aiRefreshing = refreshing || reportState.kind === 'loading';
  const reportSnapshotScope = useMemo(
    () =>
      readyReportState
        ? `${aiScope}:${canonicalJson({
            ...readyReportState.report,
            dishes: [...readyReportState.report.dishes].sort((a, b) =>
              a.dish_id.localeCompare(b.dish_id),
            ),
          })}`
        : aiScope,
    [aiScope, readyReportState],
  );
  const reviewSuggestion = useMemo(
    () => (readyReportState ? deriveReportReviewSuggestion(readyReportState.report) : null),
    [readyReportState],
  );
  const reportReview = useReportReviewSuggestion({
    suggestion: reviewSuggestion,
    reportScope: reportSnapshotScope,
    apiBase: apiBase ?? '',
    venueId: selected?.venueId ?? '',
    getAccessToken,
    canApprove: Boolean(readyReportState?.reference && workspaceSetup.published === true),
    onAccessFailure: accessFailure,
  });
  const reportQuestion = useOwnerReportQuestion({
    scope: aiScope,
    replyKey: aiReportState?.reference ? reportSnapshotScope : aiScope,
    apiBase: apiBase ?? '',
    venueId: selected?.venueId ?? '',
    getAccessToken,
    report: aiReportState?.report ?? null,
    reportReference: aiReportState?.reference,
    reviewSuggestion,
    refreshing: aiRefreshing,
    rangeMaxDays: reportRangeLimit,
    onReloadReport: reload,
    onAccessFailure: accessFailure,
  });
  useEffect(() => {
    if (reportState.kind === 'denied') {
      setDeniedReportScope(reportScope);
      // A former owner may still have editor access. Recheck before discarding an active draft.
      if (!reportPage && dirty) setAttempt((value) => value + 1);
      else accessFailure('denied');
    } else if (reportState.kind === 'signed_out') {
      accessFailure('signed_out');
    } else if (reportState.kind === 'ready') {
      setDeniedReportScope((current) => (current === reportScope ? null : current));
    }
  }, [reportState.kind, reportScope, reportPage, dirty, accessFailure]);
  const signOut = (
    <Button
      variant="text"
      disabled={signingOut}
      onClick={() => {
        if (canLeave()) onSignOut();
      }}
    >
      Sign out
    </Button>
  );
  const testRestaurant =
    !production && apiBase && readWorkspaceApiBase(apiBase) ? (
      <CreateTestRestaurant
        key={`${owner.id}:${apiBase}`}
        apiBase={apiBase}
        getAccessToken={getAccessToken}
        canLeave={canLeave}
        onAccessFailure={accessFailure}
        onCreated={(venueId) => {
          refresh();
          setSelectedId(venueId);
          setDetailsRequested(true);
          setNavigation((value) => value + 1);
        }}
      />
    ) : null;

  if (!apiBase)
    return (
      <main className="owner-workspace-state">
        <h1>You’re signed in</h1>
        <p>
          The restaurant workspace is unavailable here. Signing in alone grants no restaurant
          access.
        </p>
        {signOut}
      </main>
    );
  if (state.kind !== 'ready')
    return (
      <main className="owner-workspace-state">
        <h1>
          {state.kind === 'loading' ? 'Opening your workspace' : 'Restaurant workspace unavailable'}
        </h1>
        <p role={state.kind === 'loading' ? 'status' : 'alert'}>
          {state.kind === 'loading'
            ? 'Checking restaurant access…'
            : 'We could not confirm your restaurant access. Please try again.'}
        </p>
        {state.kind !== 'loading' && (
          <Button variant="outline" onClick={refresh}>
            Try again
          </Button>
        )}
        {signOut}
      </main>
    );
  if (venues.length === 0 && production)
    return (
      <FirstRestaurant
        apiBase={apiBase}
        actorId={owner.id}
        getAccessToken={getAccessToken}
        onAccessFailure={accessFailure}
        onDiscovered={(venues) => setState({ kind: 'ready', venues })}
        onSaved={(venue, profile) => {
          setFirstProfile({ venueId: venue.venueId, status: profile.status, navigation });
          setSelectedId(venue.venueId);
          setState({ kind: 'ready', venues: [venue] });
        }}
        onDirtyChange={setDirty}
        accountActions={signOut}
      />
    );
  if (venues.length === 0)
    return (
      <main className="owner-workspace-state">
        <h1>No restaurant access yet</h1>
        <p>
          {testRestaurant
            ? 'Your account is ready. Create a test restaurant to start, or check access to an existing restaurant.'
            : 'Your account is ready. Contact PeekaPlate to connect your restaurant.'}
        </p>
        {testRestaurant}
        <Button variant="outline" onClick={refresh}>
          Check access again
        </Button>
        {signOut}
      </main>
    );

  const picker =
    production && venues.length === 1 ? null : (
      <div className="owner-workspace-picker">
        <label htmlFor={pickerId}>Restaurant</label>
        <select
          id={pickerId}
          value={selected?.venueId ?? ''}
          onChange={(event) => {
            if (!canLeave()) return;
            setSelectedId(event.target.value);
            setMenuRead(null);
            setSetupRead(null);
            setDetailsRequested(false);
            setPage('setup');
          }}
        >
          {!selected && <option value="">Choose a restaurant</option>}
          {venues.map((venue) => (
            <option key={venue.venueId} value={venue.venueId}>
              {venue.name}
            </option>
          ))}
        </select>
        {testRestaurant}
      </div>
    );
  if (!selected)
    return (
      <main className="owner-workspace-state">
        <h1>Choose a restaurant</h1>
        {picker}
        {signOut}
      </main>
    );

  const canRetryReport =
    reportState.kind === 'error' ||
    reportState.kind === 'unavailable' ||
    reportState.kind === 'invalid';
  let aside = <FirstDashboardAside setup={workspaceSetup} ariaLabel="Analysis availability" />;
  if (showAi && aiScope) {
    aside = (
      <LiveAiPanel
        restaurantName={selected.name}
        report={aiReportState?.report ?? null}
        reportStatus={
          reportState.kind !== 'ready'
            ? reportPage
              ? 'Questions are unavailable until the report loads.'
              : OWNER_REPORT_STATE_TEXT[reportState.kind]
            : undefined
        }
        refreshing={aiRefreshing}
        onRetryReport={canRetryReport && !reportPage ? retry : undefined}
        showOverviewPeriod={activePage !== 'performance'}
        reportReference={aiReportState?.reference}
        questionState={reportQuestion}
      />
    );
  }

  const accountActions = (
    <>
      {picker}
      <Button
        variant="text"
        onClick={() => {
          if (!canLeave()) return;
          setDetailsRequested(true);
          setPage('setup');
          setNavigation((value) => value + 1);
        }}
      >
        Restaurant details
      </Button>
      <Button
        variant="text"
        onClick={() => {
          if (!canLeave()) return;
          setDeniedReportScope(null);
          refresh();
        }}
      >
        Refresh access
      </Button>
      {signOut}
      {!production && (
        <small className="owner-workspace-design-note">
          (Account placement awaiting design review)
        </small>
      )}
    </>
  );
  const openPage = (next: OwnerPage) => {
    if (!pages.has(next) || !canLeave()) return;
    setPage(next);
    resetView();
  };
  const renderShell = (content: ReactNode) => (
    <div className="owner-root owner-workspace">
      <OwnerShell
        venueId={selected.venueId}
        restaurantName={workspaceSetup.restaurantName}
        current={activePage}
        available={pages}
        lockedHint="Verify every saved dish to open the dashboard. Publication remains a separate step."
        visible={
          new Set<OwnerPage>(['overview', 'report', 'performance', 'menu', 'actions', 'setup'])
        }
        onNavigate={openPage}
        aside={aside}
        mobileAiDrawer={Boolean(showAi && aiScope)}
        topbar={
          <div className="owner-workspace-toolbar">
            <FirstDashboardTopbar setup={workspaceSetup} />
            <OwnerAccountMenu>{accountActions}</OwnerAccountMenu>
          </div>
        }
      >
        {content}
      </OwnerShell>
    </div>
  );
  const navigate = (next: Page) => {
    const target: OwnerPage =
      next === 'perf' || next === 'data' || next === 'dish'
        ? 'performance'
        : next === 'welcome'
          ? 'setup'
          : next;
    openPage(target);
  };
  const showMenu = activePage === 'menu' || activePage === 'setup';
  return (
    <>
      {(showMenu || production) && (
        <OwnerMenuWorkspace
          key={scope}
          active={showMenu}
          apiBase={apiBase}
          actorId={owner.id}
          venueId={selected.venueId}
          addedCategories={createdCategories[scope] ?? []}
          onAddCategory={(category) =>
            setCreatedCategories((previous) => ({
              ...previous,
              [scope]: mergeCategories(previous[scope] ?? [], [category]),
            }))
          }
          restaurantName={selected.name}
          canPublish={selected.permission === 'owner'}
          dishAssistanceEnabled={dishAssistanceEnabled}
          section={activePage === 'menu' ? 'menu' : 'overview'}
          navigation={navigation}
          detailsRequested={detailsRequested}
          offerInitialDetails={
            production && selected.permission === 'owner' && activePage === 'setup'
          }
          firstProfileStatus={
            firstProfile?.venueId === selected.venueId && firstProfile.navigation === navigation
              ? firstProfile.status
              : undefined
          }
          getAccessToken={getAccessToken}
          onAccessFailure={accessFailure}
          onDirtyChange={setDirty}
          onSetupChange={updateSetup}
          onMenuChange={updateMenu}
          renderShell={renderShell}
          accountActions={accountActions}
        />
      )}
      {activePage === 'actions' &&
        renderShell(
          <LiveActions
            key={scope}
            apiBase={apiBase}
            venueId={selected.venueId}
            restaurantName={workspaceSetup.restaurantName}
            getAccessToken={getAccessToken}
            onAccessFailure={accessFailure}
          />,
        )}
      {reportPage &&
        renderShell(
          <LiveDashboardReport
            key={scope}
            apiBase={apiBase}
            venueId={selected.venueId}
            getAccessToken={getAccessToken}
            onAccessFailure={accessFailure}
            refreshFailed={refreshFailed}
            page={activePage}
            restaurantName={workspaceSetup.restaurantName}
            menu={menu?.dishes ?? []}
            published={workspaceSetup.published === true}
            state={reportState}
            suggestedAction={reportReview && <ReportReviewSuggestion review={reportReview} />}
            retry={retry}
            refreshing={refreshing}
            range={reportRange?.value ?? null}
            rangeMaxDays={reportRangeLimit}
            onDateRangeChange={(window, value) => {
              if (!reportRangeLimit) return;
              setReportRanges((previous) => ({
                ...previous,
                [reportScope]: { value, window, maxDays: reportRangeLimit },
              }));
            }}
            onDateRangeReset={() =>
              setReportRanges((previous) => ({ ...previous, [reportScope]: null }))
            }
            go={navigate}
          />,
        )}
    </>
  );
}

function FirstRestaurant({
  apiBase,
  actorId,
  getAccessToken,
  onAccessFailure,
  onDiscovered,
  onSaved,
  onDirtyChange,
  accountActions,
}: {
  apiBase: string;
  actorId: string;
  getAccessToken: () => Promise<string | null>;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
  onDiscovered: (venues: OwnerVenue[]) => void;
  onSaved: (venue: OwnerVenue, profile: RestaurantProfile) => void;
  onDirtyChange: (dirty: boolean) => void;
  accountActions: ReactNode;
}) {
  const pending = useRef<AbortController | null>(null);
  const creation = useRef<{ name: string; commandId: string; venue?: OwnerVenue } | null>(null);
  const [saveDetails] = useState(restaurantDetailsSaver);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    focusScreenHeading();
    return () => pending.current?.abort();
  }, []);

  async function save(details: Details, photo: File | null) {
    if (pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    const attempt = (creation.current ??= { name: details.name, commandId: newCommandId() });
    async function checkMembership() {
      const result = await fetchOwnerWorkspace({ apiBase, actorId, getAccessToken, signal });
      if (signal.aborted) return;
      if (result.kind === 'ready' && result.venues.length) onDiscovered(result.venues);
      else if (result.kind === 'signed_out') onAccessFailure('signed_out');
      else setFailed(true);
    }
    try {
      if (!attempt.venue) {
        const result = await createRestaurant({ apiBase, getAccessToken, signal, ...attempt });
        if (signal.aborted) return;
        if (result.kind === 'conflict') return await checkMembership();
        if (result.kind === 'signed_out' || result.kind === 'denied')
          return onAccessFailure(result.kind);
        if (result.kind !== 'created') return setFailed(true);
        attempt.venue = result.venue;
      }
      const client = createOwnerMenuClient({ baseUrl: apiBase, getToken: getAccessToken, signal });
      const profile = await saveDetails(client, attempt.venue.venueId, details, photo, null);
      if (signal.aborted) return;
      if (profile) onSaved(attempt.venue, profile);
      else setFailed(true);
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof OwnerMenuApiError) {
        if (reason.status === 401 || reason.status === 403)
          return onAccessFailure(reason.status === 401 ? 'signed_out' : 'denied');
        if (reason.status === 409) return await checkMembership();
      }
      setFailed(true);
    } finally {
      pending.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <OnboardingLayout accountActions={accountActions}>
      <RestaurantDetails
        mode="onboarding"
        saving={busy}
        saveFailed={failed}
        onSave={(details, photo) => void save(details, photo)}
        onDirtyChange={onDirtyChange}
      />
    </OnboardingLayout>
  );
}

function CreateTestRestaurant({
  apiBase,
  getAccessToken,
  canLeave,
  onAccessFailure,
  onCreated,
}: {
  apiBase: string;
  getAccessToken: () => Promise<string | null>;
  canLeave: () => boolean;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
  onCreated: (venueId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const pending = useRef<AbortController | null>(null);
  const command = useRef<{ commandId: string; name: string } | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current || !canLeave()) return;
    const trimmed = name.trim();
    if (command.current?.name !== trimmed)
      command.current = { commandId: crypto.randomUUID(), name: trimmed };
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    const result = await createRestaurant({
      apiBase,
      ...command.current,
      getAccessToken,
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    pending.current = null;
    setBusy(false);
    if (result.kind === 'created') {
      onCreated(result.venue.venueId);
      return;
    }
    if (result.kind === 'signed_out' || result.kind === 'denied') {
      onAccessFailure(result.kind);
      return;
    }
    setError(
      result.kind === 'quota'
        ? 'Your test restaurant limit has been reached. Use an existing restaurant.'
        : result.kind === 'conflict'
          ? 'This request was already used with a different name. Enter a new name to start another request.'
          : result.kind === 'invalid'
            ? 'Enter a restaurant name of 1–160 characters without control characters, then try again.'
            : 'We could not confirm creation. Retry with the same name to safely check the same request.',
    );
  };
  return open ? (
    <form onSubmit={(event) => void create(event)} aria-label="Create test restaurant">
      <label htmlFor={id}>Test restaurant name (Staging testing)</label>
      <Input
        id={id}
        value={name}
        required
        maxLength={160}
        disabled={busy}
        onChange={(event) => setName(event.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={busy || !name.trim()}>
        {busy ? 'Creating test restaurant…' : 'Create test restaurant'}
      </Button>
    </form>
  ) : (
    <Button variant="outline" onClick={() => setOpen(true)}>
      Create test restaurant (Staging testing)
    </Button>
  );
}

const noop = () => {};
function LiveDashboardReport({
  apiBase,
  venueId,
  getAccessToken,
  onAccessFailure,
  refreshFailed,
  page,
  restaurantName,
  menu,
  published,
  state,
  suggestedAction,
  retry,
  refreshing,
  range,
  rangeMaxDays,
  onDateRangeChange,
  onDateRangeReset,
  go,
}: {
  apiBase: string;
  venueId: string;
  getAccessToken: () => Promise<string | null>;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
  refreshFailed: boolean;
  page: 'overview' | 'report' | 'performance';
  restaurantName: string;
  menu: LiveMenuRow[];
  published: boolean;
  state: ReportState;
  suggestedAction: ReactNode;
  retry: () => void;
  refreshing: boolean;
  range: DateRange | null;
  rangeMaxDays: number | undefined;
  onDateRangeChange: (window: UtcWindow, range: DateRange) => void;
  onDateRangeReset: () => void;
  go: (page: Page) => void;
}) {
  // Dish Performance CSV: the existing owner export, downloaded with the owner's token.
  const [csvStatus, setCsvStatus] = useState<'idle' | 'busy' | 'failed'>('idle');
  const exporting = useRef<AbortController | null>(null);
  useEffect(() => {
    setCsvStatus('idle');
    return () => exporting.current?.abort();
  }, [range, venueId]);
  const downloadCsv = async () => {
    const controller = new AbortController();
    exporting.current = controller;
    setCsvStatus('busy');
    const result = await fetchOwnerReportCsv({
      apiBase,
      venueId,
      range: range ? toReportRange(range) : undefined,
      signal: controller.signal,
      accessToken: await getAccessToken().catch(() => null),
    });
    if (controller.signal.aborted) return;
    if (result.kind !== 'ready') {
      setCsvStatus('failed');
      if (result.kind === 'signed_out' || result.kind === 'denied') onAccessFailure(result.kind);
      return;
    }
    const url = URL.createObjectURL(result.csv);
    const link = document.createElement('a');
    link.href = url;
    link.download = result.filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    setCsvStatus('idle');
  };
  const report = state.kind === 'ready' ? state.report : null;
  const dateFilter =
    page !== 'overview' && rangeMaxDays !== undefined ? (
      <DateRangeFilter
        value={range}
        maxDays={rangeMaxDays}
        onApply={(range) => onDateRangeChange(toReportRange(range), range)}
        onClear={onDateRangeReset}
      />
    ) : undefined;
  const reportRefresh =
    state.kind === 'ready' ||
    state.kind === 'unavailable' ||
    state.kind === 'invalid' ||
    (page === 'overview' && state.kind === 'error') ? (
      <div className="row">
        <Btn type="button" size="md" onClick={retry} disabled={refreshing}>
          Refresh report
        </Btn>
        {page === 'performance' && state.kind === 'ready' && (
          <Btn
            kind="outlined"
            type="button"
            size="md"
            onClick={() => void downloadCsv()}
            disabled={csvStatus === 'busy'}
          >
            Download CSV
          </Btn>
        )}
        <span className="muted" aria-live="polite">
          {refreshing
            ? 'Refreshing report…'
            : refreshFailed
              ? 'Couldn’t refresh. Showing the last report.'
              : ''}
        </span>
        {page === 'performance' && (
          <span className="muted" aria-live="polite">
            {csvStatus === 'busy'
              ? 'Preparing CSV…'
              : csvStatus === 'failed'
                ? 'Couldn’t download the CSV. Try again.'
                : ''}
          </span>
        )}
      </div>
    ) : null;
  const reportContent = (
    <ReportView
      state={state}
      savedMenu={published ? [] : menu}
      onRetry={retry}
      refreshing={refreshing}
      refreshControl={page === 'performance' ? reportRefresh : undefined}
      dateFilter={page === 'performance' ? dateFilter : undefined}
      presentation={page === 'performance' ? 'performance' : 'insight'}
    />
  );
  const version = report?.report_metadata.calculation_version;
  const summaryDay = isOwnerProductionCalendarVersion(version);
  const summaryPacific = isOwnerPacificDisplayVersion(version);
  const summaryRanged = isOwnerRangeVersion(version);
  const live = {
    restaurantName,
    reportContent,
    reportSummary: report ? reportSummary(report) : undefined,
    reportEvidence: report ? (
      <span
        className={
          report.report_metadata.freshness.is_stale === false &&
          report.report_metadata.report_status === 'NORMAL'
            ? 'lab good'
            : 'lab st'
        }
      >
        <span className="dot" />
        {report.report_metadata.report_status === 'STALE' ||
        report.report_metadata.freshness.is_stale === true
          ? 'Out of date'
          : report.report_metadata.freshness.is_stale === false &&
              report.report_metadata.report_status === 'NORMAL'
            ? 'Evidence checked'
            : 'Evidence limited'}
      </span>
    ) : undefined,
    reportRefresh,
    summary: report?.summary,
    summaryFreshness: report?.report_metadata.freshness.is_stale,
    summarySource: report?.source,
    summaryBatch: report?.report_metadata.calculation_version === 'production.batch.v1',
    summaryDay,
    summaryToday: version === OWNER_PRODUCTION_TODAY_VERSION,
    summaryRange: summaryRanged,
    summaryPacificRange: version === OWNER_REPORT_PACIFIC_RANGE_VERSION,
    rangeStatus: range && state.kind !== 'ready' ? OWNER_REPORT_STATE_TEXT[state.kind] : undefined,
    period: report
      ? reportPeriod(
          report.summary?.periods.current ?? report.report_metadata.date_window,
          summaryPacific,
          summaryRanged,
        )
      : undefined,
  };
  return (
    <div className="owner-dashboard-content">
      {page === 'performance' ? (
        reportContent
      ) : page === 'report' ? (
        <Report
          live={live}
          go={go}
          acts={{}}
          setAct={noop}
          dateFilter={dateFilter}
          suggestedAction={suggestedAction}
        />
      ) : (
        <Overview
          live={{ ...live, menu }}
          go={go}
          acts={{}}
          sim={{ scn: 'empty' }}
          suggestedAction={suggestedAction}
          openDish={() => go('menu')}
          openInsight={() => go('report')}
          {...(rangeMaxDays !== undefined && {
            onDateRangeChange,
            onDateRangeReset,
            liveRange: range,
            rangeMaxDays,
          })}
        />
      )}
    </div>
  );
}

function LiveActions({
  apiBase,
  venueId,
  restaurantName,
  getAccessToken,
  onAccessFailure,
}: {
  apiBase: string;
  venueId: string;
  restaurantName: string;
  getAccessToken: () => Promise<string | null>;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
}) {
  const [state, setState] = useState<OwnerActionsState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void attempt;
    setState({ kind: 'loading' });
    void fetchOwnerActions({ apiBase, venueId, getAccessToken, signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setState(result);
        if (result.kind === 'signed_out' || result.kind === 'denied') onAccessFailure(result.kind);
      },
    );
    return () => controller.abort();
  }, [apiBase, venueId, getAccessToken, onAccessFailure, attempt]);
  return (
    <div className="owner-dashboard-content">
      <Actions
        acts={{}}
        setAct={noop}
        editDish={noop}
        openInsight={noop}
        sim={{ scn: 'empty' }}
        live={{
          restaurantName,
          actionsStatus:
            state.kind === 'ready' ? 'ready' : state.kind === 'loading' ? 'loading' : 'unavailable',
          actions:
            state.kind === 'ready'
              ? state.actions.map((action) => ({
                  id: action.actionId,
                  title: action.category.replaceAll('_', ' '),
                  text: action.note ?? 'No note recorded.',
                  status: action.status,
                }))
              : [],
        }}
      />
      {state.kind === 'unavailable' && (
        <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
          Retry saved actions
        </Button>
      )}
    </div>
  );
}

const PERIOD_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const PACIFIC_PERIOD_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: OWNER_REPORT_TIME_ZONE,
});
function reportTimePeriod(window: Period, pacific: boolean): string {
  const zone = pacific ? OWNER_REPORT_TIME_ZONE : 'UTC';
  return `${formatOwnerReportTime(window.start_time, zone)} – ${formatOwnerReportTime(window.end_time, zone)}`;
}

// Report windows are end-exclusive, so the last day shown is the millisecond before the end.
export function reportPeriod(
  window: { start_time: string; end_time: string },
  pacific = false,
  ranged = false,
): string {
  const isPacificMidnight = (time: string) => {
    const ms = Date.parse(time);
    return Number.isFinite(ms) && ms === ownerReportMidnight(new Date(ms)).getTime();
  };
  const partialDay = ranged
    ? pacific
      ? ![window.start_time, window.end_time].every(isPacificMidnight)
      : [window.start_time, window.end_time].some((time) => Date.parse(time) % 86_400_000 !== 0)
    : false;
  if ((pacific && !ranged) || partialDay) return reportTimePeriod(window, pacific);
  const start = new Date(window.start_time);
  if (!pacific && Date.parse(window.end_time) - start.getTime() === 300_000) {
    return `${formatOwnerReportTime(window.start_time)} – ${formatOwnerReportTime(window.end_time)}`;
  }
  const end = new Date(Math.max(start.getTime(), new Date(window.end_time).getTime() - 1));
  return (pacific ? PACIFIC_PERIOD_FORMAT : PERIOD_FORMAT).formatRange(start, end);
}
const EXACT_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});
// Two periods named for the owner: by date, or with exact UTC times when the dates read the same
// (a rolling window shifted by seconds would otherwise look identical).
export function periodPair(
  report: { start_time: string; end_time: string },
  analysis: { start: string; end: string },
  pacific = false,
): { report: string; analysis: string } {
  const analysisWindow = {
    start_time: analysis.start,
    end_time: analysis.end,
  };

  const byDate = {
    report: reportPeriod(report, pacific),
    analysis: reportPeriod(analysisWindow, pacific),
  };

  if (byDate.report !== byDate.analysis) return byDate;

  const formatter = pacific
    ? new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZone: OWNER_REPORT_TIME_ZONE,
        timeZoneName: 'short',
      })
    : EXACT_FORMAT;

  const exact = (window: { start_time: string; end_time: string }) =>
    `${formatter.format(new Date(window.start_time))} – ${formatter.format(new Date(window.end_time))}`;

  return {
    report: exact(report),
    analysis: exact(analysisWindow),
  };
}
// Show answers only for the exact report period on screen, compared as instants.
export function samePeriod(
  report: { start_time: string; end_time: string },
  analysis: { start: string; end: string },
): boolean {
  const at = (value: string) => Date.parse(value);
  return (
    Number.isFinite(at(report.start_time)) &&
    at(report.start_time) === at(analysis.start) &&
    at(report.end_time) === at(analysis.end)
  );
}

type Reply =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'guidance'; message: string }
  | { kind: 'period-error'; invalid?: boolean }
  | {
      kind: 'review';
      suggestion: ReturnType<typeof deriveReportReviewSuggestion>;
      answerReport: OwnerDishReport;
    }
  | { kind: 'result'; result: OwnerReportQuestionResult; answerReport: OwnerDishReport };

type ReportTurn = {
  id: number;
  question: string;
  reply: Reply;
  independent: boolean;
  contextualQuestion?: string;
};
const MAX_REPORT_TURNS = 12;

function reportQuestionGuidance(question: string, canSelectDates: boolean): string | undefined {
  const message = question
    .toLowerCase()
    .trim()
    .replace(/[,!.?]+/g, '')
    .replace(/\s+/g, ' ');
  if (/^(?:thanks|thank you)(?: peekaplate)?$/.test(message)) return 'You’re welcome!';
  const greeting = /^(?:hi|hey|hello)(?: peekaplate)?$/.test(message);
  const help = /^(?:help|what can i ask(?: you)?(?: about)?|what can you do)$/.test(message);
  if (greeting || help) {
    const examples = canSelectDates
      ? 'Ask about your restaurant. Include dates if you want a specific period.'
      : 'Ask about this report. Try “How many openings?” or “Which dish had the most visits?”';
    return `${greeting ? 'Hi! ' : ''}${examples}`;
  }
}

function isReportReviewQuestion(question: string): boolean {
  const subject = question
    .toLowerCase()
    .replace(/’/gu, "'")
    .replace(/\s+/gu, ' ')
    .replace(/[.!?]+$/u, '')
    .replace(/^(?:can|could|would) you (?:please )?|^please /u, '')
    .replace(
      / (?:based on|for|from|in) (?:this|the|my|our|current) (?:report|data|menu|period)$/u,
      '',
    );
  return (
    /^(?:(?:what(?: is|'s)|give me|show me) (?:an? |the |your )?)?(?:overall |next )?(?:suggested action|recommendation|suggestion)$/u.test(
      subject,
    ) ||
    /^(?:suggest|recommend) (?:an? |one )?(?:overall |next )?(?:action|step)$/u.test(subject) ||
    /^what (?:should i do|do you suggest|would you suggest|do you recommend|action should i take)$/u.test(
      subject,
    )
  );
}

const reportQuestionMetrics = {
  active_sessions: ['Visits', 'count'],
  open_rate: ['Open rate', 'rate'],
  avg_interaction_time_seconds: ['Average interaction time', 'seconds'],
  timing_coverage: ['Timing coverage', 'rate'],
  save_rate: ['Save rate', 'rate'],
  engagement_rate: ['Engagement rate', 'rate'],
  portion_previews_shown: ['2.5D previews shown', 'count'],
  comparisons_started: ['Comparisons started', 'count'],
  dish_opens: ['Restaurant-wide dish opens', 'count'],
  menu_sessions: ['Restaurant-wide visits', 'count'],
} as const;

type Period = Pick<OwnerDishReport['report_metadata']['date_window'], 'start_time' | 'end_time'>;
type AnswerEvidence =
  | { kind: 'verified'; window: Period; baseline?: Period }
  | { kind: 'mismatch'; periods: ReturnType<typeof periodPair> }
  | { kind: 'unverified' }
  | { kind: 'unsupported' };

function recordedDishPointsMatch(
  result: Extract<OwnerReportQuestionResult, { status: 'reported_metric' }>,
  report: OwnerDishReport,
): boolean {
  const { metric, points } = result;
  if (
    report.report_metadata.report_status !== 'NORMAL' ||
    !samePeriod(report.report_metadata.date_window, result.timeWindow) ||
    metric === 'dish_opens' ||
    metric === 'menu_sessions' ||
    new Set(points.map(({ label }) => label)).size !== points.length
  )
    return false;
  return points.every(({ label, value }) => {
    const matches = report.dishes.filter((dish) => dish.name === label);
    const [dish] = matches;
    if (matches.length !== 1 || dish?.evidence_state !== 'NORMAL') return false;
    const cell =
      metric === 'portion_previews_shown' || metric === 'comparisons_started'
        ? dish.display_actions?.[metric]
        : dish.metrics[metric];
    return (cell?.status === 'NORMAL' || cell?.status === 'VALID_ZERO') && cell.value === value;
  });
}

function reportAnswerEvidence(
  result: OwnerReportQuestionResult,
  report: OwnerDishReport,
): AnswerEvidence {
  if (result.status === 'abstained' && result.reason === 'unsupported_question') {
    return { kind: 'unsupported' };
  }
  if (result.status === 'abstained') return { kind: 'unverified' };
  const metadata = report.report_metadata;
  const dishWindow = metadata.date_window;
  const pacific = isOwnerPacificDisplayVersion(metadata.calculation_version);
  if (result.status === 'reported') {
    if (!samePeriod(dishWindow, result.timeWindow)) {
      return { kind: 'mismatch', periods: periodPair(dishWindow, result.timeWindow, pacific) };
    }
    if (report.report_metadata.freshness.is_stale === true) return { kind: 'unverified' };
    const ranked = report.dishes
      .flatMap(({ name, metrics: { active_sessions: cell } }) =>
        (cell.status === 'NORMAL' || cell.status === 'VALID_ZERO') && cell.value !== null
          ? [{ name, value: cell.value }]
          : [],
      )
      .sort((a, b) => b.value - a.value);
    if (!result.points.every(({ value }, index) => value === ranked[index]?.value)) {
      return { kind: 'unverified' };
    }
    for (const point of result.points) {
      const match = ranked.findIndex(
        ({ name, value }) => name === point.label && value === point.value,
      );
      if (match < 0) return { kind: 'unverified' };
      ranked.splice(match, 1);
    }
    return { kind: 'verified', window: dishWindow };
  }
  const summary = report.summary;
  const overview = result.overview;
  if (
    result.status === 'reported_metric' &&
    (metadata.report_status === 'ERROR' ||
      metadata.report_status === 'STALE' ||
      metadata.freshness.is_stale === true)
  )
    return { kind: 'unverified' };
  if (!overview) {
    if (!samePeriod(dishWindow, result.timeWindow)) {
      return { kind: 'mismatch', periods: periodPair(dishWindow, result.timeWindow, pacific) };
    }
    if (result.status === 'reported_metric' && !recordedDishPointsMatch(result, report)) {
      return { kind: 'unverified' };
    }
    if (
      result.status === 'reported_dishes' &&
      (metadata.report_status !== 'NORMAL' ||
        metadata.freshness.is_stale === true ||
        new Set(result.dishIds).size !== result.dishIds.length ||
        result.dishIds.some((id) => !report.dishes.some((dish) => dish.dish_id === id)))
    ) {
      return { kind: 'unverified' };
    }
    return { kind: 'verified', window: dishWindow };
  }
  if (!summary) return { kind: 'unverified' };
  const period = overview.period === 'baseline' ? 'baseline' : 'current';
  const window = summary.periods[period];
  if (!samePeriod(window, result.timeWindow)) {
    return { kind: 'mismatch', periods: periodPair(window, result.timeWindow, pacific) };
  }
  if (result.status === 'reported_period' || result.status === 'reported_trend') {
    if (
      metadata.report_status === 'ERROR' ||
      metadata.report_status === 'STALE' ||
      metadata.freshness.is_stale === true ||
      (result.status === 'reported_trend' && !isOwnerRangeVersion(metadata.calculation_version))
    )
      return { kind: 'unverified' };
    const actual = result.status === 'reported_period' ? result.metrics : result.days;
    const expected =
      result.status === 'reported_period' ? summary.current : summary.daily_opens?.current;
    if (!expected || canonicalJson(actual) !== canonicalJson(expected)) {
      return { kind: 'unverified' };
    }

    if (result.status === 'reported_period' && result.overview.period === 'compare') {
      const baseline = summary.periods.baseline;

      if (!samePeriod(baseline, result.overview.baselineWindow)) {
        return {
          kind: 'mismatch',
          periods: periodPair(baseline, result.overview.baselineWindow, pacific),
        };
      }

      if (
        !result.baselineMetrics ||
        canonicalJson(result.baselineMetrics) !== canonicalJson(summary.baseline)
      ) {
        return { kind: 'unverified' };
      }

      return { kind: 'verified', window, baseline };
    }

    return { kind: 'verified', window };
  }
  let baseline: Period | undefined;
  if (overview.period === 'compare') {
    baseline = summary.periods.baseline;
    if (!samePeriod(baseline, overview.baselineWindow)) {
      return { kind: 'mismatch', periods: periodPair(baseline, overview.baselineWindow, pacific) };
    }
  }
  if (result.status === 'answered' || result.status === 'reported_metric') {
    const { metric } = result;
    if (metric !== 'dish_opens' && metric !== 'menu_sessions') return { kind: 'unverified' };
    const periods: ReadonlyArray<'current' | 'baseline'> = baseline
      ? ['current', 'baseline']
      : [period];
    if (
      (result.status === 'answered' && metadata.freshness.is_stale !== false) ||
      result.points.length !== periods.length ||
      !periods.every((key, index) => {
        const point = result.points[index];
        const label = key === 'current' ? 'Current period' : 'Previous period';
        return (
          point?.value === visibleOwnerReportCount(summary[key][metric]) &&
          (result.status === 'answered' || point.label === label)
        );
      })
    ) {
      return { kind: 'unverified' };
    }
  }
  if (result.status === 'reported_week') {
    if (
      !isOwnerRangeVersion(metadata.calculation_version) ||
      metadata.report_status === 'ERROR' ||
      metadata.report_status === 'STALE' ||
      metadata.freshness.is_stale === true ||
      (result.dishWindow && !samePeriod(metadata.date_window, result.dishWindow)) ||
      (result.points.length > 0 && (!result.dishWindow || metadata.report_status !== 'NORMAL')) ||
      result.menu_sessions !== visibleOwnerReportCount(summary.current.menu_sessions) ||
      result.dish_opens !== visibleOwnerReportCount(summary.current.dish_opens) ||
      !result.points.every(({ label, value }) =>
        report.dishes.some(
          (dish) =>
            dish.name === label &&
            dish.evidence_state === 'NORMAL' &&
            visibleOwnerReportCount(dish.metrics.active_sessions) === value,
        ),
      )
    )
      return { kind: 'unverified' };
  }
  return baseline ? { kind: 'verified', window, baseline } : { kind: 'verified', window };
}

function ReportAnswer({
  answer,
  title,
}: {
  answer: Pick<
    Extract<OwnerReportQuestionResult, { status: 'answered' }>,
    'metric' | 'points' | 'chart'
  >;
  title?: string;
}) {
  const caption = useId();
  const [label, kind] = reportQuestionMetrics[answer.metric];
  const scale = kind === 'rate' ? 1 : Math.max(1, ...answer.points.map(({ value }) => value));
  const points = (
    <ul className="owner-ai__values" role="list">
      {answer.points.map(({ label, value }, index) => (
        <li key={`${label}:${index}`}>
          <span>{label}</span>
          <strong>{formatOwnerReportValue(value, kind)}</strong>
          {answer.chart && (
            <span className="owner-ai__chart-track" aria-hidden="true">
              <span style={{ inlineSize: `${(value / scale) * 100}%` }} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <h3>{title ?? label}</h3>
      {answer.chart ? (
        <figure className="owner-ai__chart" aria-labelledby={caption}>
          <figcaption id={caption} className="owner-visually-hidden">
            {label} chart
          </figcaption>
          {points}
        </figure>
      ) : (
        points
      )}
    </>
  );
}

function RecordedWeekAnswer({
  answer,
  unknownFreshness,
  pacific = false,
}: {
  answer: Extract<OwnerReportQuestionResult, { status: 'reported_week' }>;
  unknownFreshness: boolean;
  pacific?: boolean;
}) {
  const totals = [
    ...(answer.menu_sessions === null
      ? []
      : [{ label: 'Menu sessions', value: answer.menu_sessions }]),
    ...(answer.dish_opens === null ? [] : [{ label: 'Dish opens', value: answer.dish_opens }]),
  ];
  return (
    <>
      {totals.length > 0 && (
        <ReportAnswer
          title="Recorded restaurant activity"
          answer={{ metric: 'menu_sessions', points: totals, chart: false }}
        />
      )}
      {answer.points.length > 0 ? (
        <>
          <ReportAnswer
            title="Recorded dish visits"
            answer={{ metric: 'active_sessions', points: answer.points, chart: false }}
          />
          {answer.dishWindow &&
            !samePeriod(
              { start_time: answer.dishWindow.start, end_time: answer.dishWindow.end },
              answer.timeWindow,
            ) && (
              <p className="owner-muted">
                Dish visits period:{' '}
                {reportTimePeriod(
                  { start_time: answer.dishWindow.start, end_time: answer.dishWindow.end },
                  pacific,
                )}
              </p>
            )}
        </>
      ) : (
        <p>Dish-level visits are unavailable for these dates.</p>
      )}
      {unknownFreshness && <p>Report freshness hasn’t been verified.</p>}
    </>
  );
}

function RecordedPeriodAnswer({
  answer,
  pacific = false,
}: {
  answer: Extract<OwnerReportQuestionResult, { status: 'reported_period' | 'reported_trend' }>;
  pacific?: boolean;
}) {
  if (answer.status === 'reported_trend') {
    const days = answer.days.map(({ start_time, opens }) => ({
      date: pacific ? ownerReportCalendarDay(new Date(start_time)) : start_time.slice(0, 10),
      opens,
      value: visibleOwnerReportCount(opens),
    }));
    return (
      <>
        <h3>{pacific ? 'Dish openings by San Francisco day' : 'Dish openings by UTC day'}</h3>
        <LineChart
          labels={days.map(({ date }) => date.slice(5))}
          series={[
            { name: 'Dish opens', color: 'var(--c1)', values: days.map(({ value }) => value) },
          ]}
          h={165}
          maxAxisLabels={4}
          desc="Daily dish openings. Unavailable days are shown as gaps."
        />
        {days.filter(({ value }) => value !== null).length === 1 && (
          <p>One day has a measurable count. More data is needed to show a trend.</p>
        )}
        <details>
          <summary>Daily values</summary>
          <ul className="owner-ai__values">
            {days.map(({ date, opens }) => (
              <li key={date}>
                <span>{pacific ? `${date} PT` : `${date} UTC`}</span>
                <strong>{formatOwnerReportCell(opens, 'count')}</strong>
              </li>
            ))}
          </ul>
        </details>
      </>
    );
  }
  const metrics = [
    ['menu_sessions', 'Menu sessions', 'count'],
    ['dish_opens', 'Dish opens', 'count'],
    ['avg_interaction_time_seconds', 'Average interaction time', 'seconds'],
    ['portion_previews_shown', '2.5D previews', 'count'],
    ['verified_orders', 'Verified orders', 'count'],
  ] as const;
  const baselineMetrics = answer.baselineMetrics;

  if (answer.overview.period === 'compare' && baselineMetrics) {
    return (
      <>
        <h3>Restaurant performance comparison</h3>
        <h4>Current period</h4>
        <ul className="owner-ai__values">
          {metrics.map(([key, label, kind]) => (
            <li key={key}>
              <span>{label}</span>
              <strong>{formatOwnerReportCell(answer.metrics[key], kind)}</strong>
            </li>
          ))}
        </ul>
        <h4>Previous period</h4>
        <ul className="owner-ai__values">
          {metrics.map(([key, label, kind]) => (
            <li key={key}>
              <span>{label}</span>
              <strong>{formatOwnerReportCell(baselineMetrics[key], kind)}</strong>
            </li>
          ))}
        </ul>
        <p>
          Unavailable metrics are not zero. Menu activity does not establish purchases, revenue or
          the cause of performance changes.
        </p>
      </>
    );
  }

  return (
    <>
      <h3>Menu activity report</h3>
      {answer.focus === 'verified_orders' && (
        <>
          <p>
            Verified order data is not available in this report. This does not mean that zero orders
            were received.
          </p>
          <p>
            Revenue cannot be determined from this report. Restaurant visits and dish openings do
            not establish purchases or sales revenue.
          </p>
        </>
      )}
      <ul className="owner-ai__values">
        {metrics
          .filter(([key]) => !answer.focus || answer.focus === key)
          .map(([key, label, kind]) => (
            <li key={label}>
              <span>{label}</span>
              <strong>{formatOwnerReportCell(answer.metrics[key], kind)}</strong>
            </li>
          ))}
      </ul>
    </>
  );
}

function ReportedDishesAnswer({ report, dishIds }: { report: OwnerDishReport; dishIds: string[] }) {
  const metrics = [
    'active_sessions',
    'open_rate',
    'avg_interaction_time_seconds',
    'timing_coverage',
    'save_rate',
    'engagement_rate',
    'portion_previews_shown',
    'comparisons_started',
  ] as const;
  return (
    <>
      <h3>Dish activity</h3>
      {dishIds.length === 1 && (
        <>
          <p>
            Visits measure exposure to the dish, while open rate measures the share of exposed
            visits that opened it. High exposure does not necessarily mean a high open rate.
          </p>
          <p>
            These measurements alone cannot establish why diners behaved this way or confirm a
            ranking stated in the question.
          </p>
        </>
      )}
      {report.dishes
        .filter(({ dish_id }) => dishIds.includes(dish_id))
        .map((dish) => (
          <details key={dish.dish_id} open={dishIds.length === 1}>
            <summary>{dish.name}</summary>
            <ul className="owner-ai__values">
              {metrics.map((key) => {
                const [label, kind] = reportQuestionMetrics[key];
                const cell =
                  key === 'portion_previews_shown' || key === 'comparisons_started'
                    ? dish.display_actions?.[key]
                    : dish.metrics[key];
                return (
                  <li key={key}>
                    <span>{label}</span>
                    <strong>{formatOwnerReportCell(cell, kind)}</strong>
                  </li>
                );
              })}
            </ul>
          </details>
        ))}
      {dishIds.length === 1 && (
        <>
          <h4>Suggested next steps</h4>
          <ul>
            <li>Review the dish name, photo and description against the approved dish details.</li>
            <li>
              Check whether the description clearly communicates the ingredients and key features.
            </li>
            <li>Monitor subsequent visits and open rates before drawing conclusions.</li>
          </ul>
          <p>
            These are review suggestions, not proven causes or guaranteed improvements. Menu
            activity does not establish purchases or revenue.
          </p>
        </>
      )}
      {report.report_metadata.freshness.is_stale === null && (
        <p>Report freshness hasn’t been verified.</p>
      )}
    </>
  );
}

type ReportQuestionOptions = {
  scope: string;
  replyKey: string;
  apiBase: string;
  venueId: string;
  getAccessToken: () => Promise<string | null>;
  report: OwnerDishReport | null;
  refreshing: boolean;
  rangeMaxDays: number | undefined;
  reportReference?: string | undefined;
  reviewSuggestion: ReturnType<typeof deriveReportReviewSuggestion>;
  onReloadReport: () => void;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
};

const questionDayMs = 86_400_000;

function mentionsDashboardReport(question: string) {
  return /\b(?:in|for|during|on|from|using) (?:this|the (?:selected|displayed|current)) (?:report|dashboard|filter|window|period)[.!?]*$/i.test(
    question,
  );
}

export function matchesQuestionRange(
  report: OwnerDishReport,
  range: OwnerReportRangeRequest,
  now: Date,
) {
  const pacific = range.time_zone === OWNER_REPORT_TIME_ZONE;
  const expectedVersion = pacific ? OWNER_REPORT_PACIFIC_RANGE_VERSION : OWNER_REPORT_RANGE_VERSION;
  const current = report.summary?.periods.current;
  if (!current || report.report_metadata.calculation_version !== expectedVersion) return false;
  const expectedEnd = Date.parse(range.end_time);
  const actualEnd = Date.parse(current.end_time);
  const today = pacific
    ? ownerReportMidnight(now).getTime()
    : Math.floor(now.getTime() / questionDayMs) * questionDayMs;
  return (
    Date.parse(current.start_time) === Date.parse(range.start_time) &&
    actualEnd <= expectedEnd &&
    (expectedEnd > today || actualEnd === expectedEnd)
  );
}

const ownerTodayDate = new Intl.DateTimeFormat('en-CA', { timeZone: OWNER_REPORT_TIME_ZONE });

export function matchesOwnerTodaySnapshot(report: OwnerDishReport, now: Date): boolean {
  const window = report.summary?.periods.current;
  if (!window || !isOwnerProductionCalendarVersion(report.report_metadata.calculation_version))
    return false;
  const start = new Date(window.start_time);
  return (
    Number.isFinite(start.getTime()) && ownerTodayDate.format(start) === ownerTodayDate.format(now)
  );
}

export async function fetchQuestionReportForPeriod({
  period,
  text,
  now,
  readReport,
  isAborted,
}: {
  period: Exclude<ReturnType<typeof resolveOwnerQuestionPeriod>, { kind: 'invalid' }>;
  text: string;
  now: Date;
  readReport: (
    requestedRange: OwnerReportRangeRequest | undefined,
    lifetime: boolean,
  ) => Promise<ReportState>;
  isAborted?: () => boolean;
}): Promise<
  | { kind: 'ready'; report: OwnerDishReport; reference: string }
  | { kind: 'access'; accessKind: 'signed_out' | 'denied' }
  | { kind: 'failed'; reply: Extract<Reply, { kind: 'error' | 'period-error' }> }
> {
  const lifetime =
    period === null &&
    !/\b(?:previous|prior|preceding|last|baseline) (?:reports?|(?:report )?(?:windows?|periods?))\b/i.test(
      text,
    );
  const todayRange = period?.kind === 'today' ? ownerPacificTodayRange(now) : undefined;
  const initialRange = period?.kind === 'range' ? period.range : undefined;
  let read = await readReport(initialRange, lifetime);
  if (isAborted?.()) throw new DOMException('Aborted', 'AbortError');
  if (
    period?.kind === 'today' &&
    !initialRange &&
    read.kind === 'ready' &&
    !read.report.report_metadata.calculation_version.startsWith('production.') &&
    read.rangeMaxDays !== undefined &&
    todayRange
  ) {
    read = await readReport(todayRange, false);
    if (isAborted?.()) throw new DOMException('Aborted', 'AbortError');
  }
  if (read.kind === 'signed_out' || read.kind === 'denied') {
    return { kind: 'access', accessKind: read.kind };
  }
  if (read.kind !== 'ready' || !read.reference) {
    return { kind: 'failed', reply: period ? { kind: 'period-error' } : { kind: 'error' } };
  }
  const validToday =
    period?.kind === 'today' &&
    (matchesOwnerTodaySnapshot(read.report, now) ||
      (todayRange !== undefined && matchesQuestionRange(read.report, todayRange, now)));
  if (
    period?.kind === 'today'
      ? !validToday
      : period?.kind === 'range' && !matchesQuestionRange(read.report, period.range, now)
  ) {
    return { kind: 'failed', reply: { kind: 'period-error' } };
  }
  return { kind: 'ready', report: read.report, reference: read.reference };
}

// The workspace owns the conversation so its state survives routes that replace the shell.
// The draft belongs to the owner and restaurant, and a reply belongs to the signed snapshot.
function useOwnerReportQuestion({
  scope,
  replyKey,
  apiBase,
  venueId,
  getAccessToken,
  report,
  reportReference,
  reviewSuggestion,
  refreshing,
  rangeMaxDays,
  onReloadReport,
  onAccessFailure,
}: ReportQuestionOptions) {
  const canSelectDates = rangeMaxDays !== undefined;
  const [composer, setComposer] = useState<{
    scope: string;
    question: string;
    rejectedReference?: string | undefined;
  }>({ scope, question: '' });
  if (composer.scope !== scope) setComposer({ scope, question: '' });
  const question = composer.scope === scope ? composer.question : '';
  const rejectedReference = composer.scope === scope ? composer.rejectedReference : undefined;
  const [thread, setThread] = useState<{
    scope: string;
    key: string;
    turns: ReportTurn[];
  }>({ scope, key: replyKey, turns: [] });
  const turns =
    thread.scope !== scope
      ? []
      : thread.key === replyKey
        ? thread.turns
        : thread.turns.filter(({ independent }) => independent);
  if (thread.scope !== scope || thread.key !== replyKey) setThread({ scope, key: replyKey, turns });
  const turnSequence = useRef(0);
  function beginTurn(
    text: string,
    reply: Reply,
    independent: boolean,
    typed: boolean,
    contextualQuestion?: string,
  ) {
    const id = ++turnSequence.current;
    if (typed) setComposer((current) => ({ ...current, question: '' }));
    setThread((current) => ({
      ...current,
      turns: [
        ...current.turns.slice(1 - MAX_REPORT_TURNS),
        {
          id,
          question: text,
          reply,
          independent,
          ...(contextualQuestion && { contextualQuestion }),
        },
      ],
    }));
    return id;
  }
  function settleTurn(id: number, reply: Reply | null) {
    setThread((current) => ({
      ...current,
      turns: current.turns.flatMap((turn) =>
        turn.id !== id ? [turn] : reply ? [{ ...turn, reply }] : [],
      ),
    }));
  }
  function restoreDraft(text: string) {
    setComposer((current) =>
      current.scope === scope && !current.question.trim()
        ? { ...current, question: text }
        : current,
    );
  }
  // The report can renew its signature without replacing its snapshot or the pending question.
  const referenceExpired = reportReference !== undefined && rejectedReference === reportReference;
  const pending = useRef<{
    controller: AbortController;
    scope: string;
    key: string | null;
    typedQuestion?: string;
  } | null>(null);
  const askReport = useMemo(
    () => createOwnerReportQuestionClient({ apiBase, venueId, getAccessToken }),
    [apiBase, venueId, getAccessToken],
  );
  const guidance = reportQuestionGuidance(question, canSelectDates);
  const latestTurn = turns.at(-1);
  const hasExplicitPeriod = useMemo(
    () =>
      resolveOwnerQuestionPeriod(
        (canSelectDates ? contextualReportQuestion(question.trim(), latestTurn) : undefined) ??
          question,
        new Date(),
      ) !== null,
    [question, canSelectDates, latestTurn],
  );
  const independentInput =
    hasExplicitPeriod || (canSelectDates && !mentionsDashboardReport(question));

  useLayoutEffect(
    () => () => {
      pending.current?.controller.abort();
      pending.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    const request = pending.current;
    if (
      request &&
      (request.scope !== scope || (request.key !== null && request.key !== replyKey))
    ) {
      request.controller.abort();
      pending.current = null;
      if (request.scope === scope && request.typedQuestion) restoreDraft(request.typedQuestion);
    }
  }, [scope, replyKey]);

  function reloadReference() {
    if (refreshing) return;
    setComposer((current) => ({ ...current, rejectedReference: undefined }));
    onReloadReport();
  }

  async function submitQuestion(questionText: string, typed: boolean) {
    const text = questionText.trim();
    const guidance = reportQuestionGuidance(text, canSelectDates);
    if (!text || pending.current) return;
    if (guidance) {
      beginTurn(text, { kind: 'guidance', message: guidance }, true, typed);
      return;
    }
    const now = new Date();
    const followUp = canSelectDates ? contextualReportQuestion(text, latestTurn) : undefined;
    const period = resolveOwnerQuestionPeriod(followUp ?? text, now);
    if (period?.kind === 'invalid') {
      beginTurn(text, { kind: 'period-error', invalid: true }, true, typed);
      return;
    }
    const independent = period !== null || (canSelectDates && !mentionsDashboardReport(text));
    if (!independent && (!reportReference || !report || referenceExpired)) {
      reloadReference();
      return;
    }
    const controller = new AbortController();
    pending.current = {
      controller,
      scope,
      key: independent ? null : replyKey,
      ...(typed && { typedQuestion: text }),
    };
    const turn = beginTurn(text, { kind: 'loading' }, independent, typed, followUp);
    const failTurn = (reply: Extract<Reply, { kind: 'error' | 'period-error' }>) => {
      settleTurn(turn, reply);
      if (typed) restoreDraft(text);
    };
    try {
      let prompt = text;
      let selectedReport = report;
      let selectedReference = reportReference;
      let selectedSuggestion = reviewSuggestion;
      const reuseToday =
        period?.kind === 'today' &&
        report &&
        reportReference &&
        !referenceExpired &&
        matchesOwnerTodaySnapshot(report, now);
      if (reuseToday) prompt = period.question;
      else if (independent) {
        const base = readWorkspaceApiBase(apiBase);
        if (!base) throw new Error('Invalid owner report origin');
        const accessToken = await getAccessToken();
        controller.signal.throwIfAborted();
        const resolved = await fetchQuestionReportForPeriod({
          period,
          text,
          now,
          isAborted: () => controller.signal.aborted,
          readReport: (requestedRange, lifetime) =>
            fetchOwnerReport({
              apiBase: base,
              venueId,
              accessToken,
              range: requestedRange,
              lifetime,
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
            }),
        });
        if (resolved.kind === 'access') {
          settleTurn(turn, null);
          onAccessFailure(resolved.accessKind);
          return;
        }
        if (
          period?.kind === 'today' &&
          report &&
          isOwnerProductionCalendarVersion(report.report_metadata.calculation_version) &&
          !matchesOwnerTodaySnapshot(report, now) &&
          !refreshing
        )
          onReloadReport();
        if (resolved.kind === 'failed') {
          failTurn(resolved.reply);
          return;
        }
        prompt = period?.question ?? text;
        selectedReport = resolved.report;
        selectedReference = resolved.reference;
        selectedSuggestion = deriveReportReviewSuggestion(resolved.report);
      }
      if (!selectedReport || !selectedReference) throw new Error('Missing signed report');
      // The legacy day snapshot has today's Overview but yesterday's dish evidence.
      const overviewOnly =
        period?.kind === 'today' &&
        selectedReport.report_metadata.calculation_version === OWNER_PRODUCTION_DAY_VERSION;
      if (isReportReviewQuestion(prompt)) {
        if (overviewOnly) {
          failTurn({ kind: 'period-error' });
          return;
        }
        settleTurn(turn, {
          kind: 'review',
          suggestion: selectedSuggestion,
          answerReport: selectedReport,
        });
        return;
      }
      const answer = await askReport(prompt, selectedReference, controller.signal);
      if (!controller.signal.aborted) {
        if (
          overviewOnly &&
          (answer.overview?.period !== 'current' || ('dishWindow' in answer && answer.dishWindow))
        )
          failTurn({ kind: 'period-error' });
        else if (answer.source === selectedReport.source)
          settleTurn(turn, { kind: 'result', result: answer, answerReport: selectedReport });
        else failTurn({ kind: 'error' });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof OwnerAnalysisAccessError) {
          settleTurn(turn, null);
          onAccessFailure(error.status === 401 ? 'signed_out' : 'denied');
        } else if (independent) {
          failTurn(period ? { kind: 'period-error' } : { kind: 'error' });
        } else if (error instanceof OwnerAnalysisReferenceError) {
          setComposer((current) => ({ ...current, rejectedReference: reportReference }));
          settleTurn(turn, null);
          if (typed) restoreDraft(text);
        } else {
          failTurn({ kind: 'error' });
        }
      }
    } finally {
      if (pending.current?.controller === controller) pending.current = null;
    }
  }

  function changeQuestion(question: string) {
    setComposer((current) => ({ ...current, question }));
  }

  function ask(event: FormEvent) {
    event.preventDefault();
    void submitQuestion(question, true);
  }
  function askSuggested(text: string) {
    void submitQuestion(text, false);
  }
  return {
    question,
    turns,
    askSuggested,
    guidance,
    canSelectDates,
    independentInput,
    referenceExpired,
    reloadReference,
    ask,
    changeQuestion,
  };
}

function OwnerReportChatTurn({
  turn,
  restaurantName,
}: {
  turn: ReportTurn;
  restaurantName: string;
}) {
  const { reply, independent } = turn;
  const result = reply?.kind === 'result' ? reply.result : undefined;
  const answerReport =
    reply.kind === 'result' || reply.kind === 'review' ? reply.answerReport : undefined;
  const answerPacific = isOwnerPacificDisplayVersion(
    answerReport?.report_metadata.calculation_version,
  );
  const answerRanged = isOwnerRangeVersion(answerReport?.report_metadata.calculation_version);
  const answerDishWindow = answerReport?.report_metadata.date_window;
  const answerSummaryWindow = answerReport?.summary?.periods.current;
  const evidence = result && answerReport ? reportAnswerEvidence(result, answerReport) : undefined;
  const overview = result?.overview;
  const separateDishPeriod =
    !overview &&
    answerDishWindow &&
    answerSummaryWindow &&
    !samePeriod(answerSummaryWindow, {
      start: answerDishWindow.start_time,
      end: answerDishWindow.end_time,
    });
  let answerPeriodLabel = separateDishPeriod ? 'Dish activity period' : 'Answer period';
  if (overview) {
    answerPeriodLabel = independent
      ? overview.period === 'baseline'
        ? 'Previous requested period'
        : 'Requested report period'
      : overview.period === 'baseline'
        ? 'Previous Overview period'
        : 'Current Overview period';
  }
  if (
    !separateDishPeriod &&
    answerReport?.report_metadata.calculation_version === OWNER_REPORT_LIFETIME_VERSION
  )
    answerPeriodLabel = 'Retained history period';
  const busy = reply?.kind === 'loading';
  return (
    <div className="owner-chat__turn" data-chat-turn>
      <OwnerChatQuestion>{turn.question}</OwnerChatQuestion>
      {busy && (
        <div className="owner-chat__typing" role="status">
          <span className="owner-chat__dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          Checking the report…
        </div>
      )}
      {reply?.kind === 'error' && (
        <p className="owner-ai__error" role="alert">
          The report question could not be answered. Check your session or try again later.
        </p>
      )}
      {reply?.kind === 'period-error' && (
        <p className="owner-ai__error" role="alert">
          {reply.invalid
            ? 'Use a past or current Pacific date or a range up to 180 days.'
            : 'The report for the requested dates was unavailable. Try again or ask for a shorter range.'}
        </p>
      )}
      {reply?.kind === 'guidance' && (
        <OwnerChatAnswer>
          <p>{reply.message}</p>
        </OwnerChatAnswer>
      )}
      {reply?.kind === 'review' && (
        <OwnerChatAnswer
          status={reply.suggestion ? 'suggested' : 'unknown'}
          evidence={reply.suggestion ? <p>{reply.suggestion.evidence}</p> : undefined}
        >
          <h3>Suggested action</h3>
          {reply.suggestion ? (
            <>
              <p>{reply.suggestion.text}</p>
              <p className="owner-muted">{reply.suggestion.period}</p>
            </>
          ) : (
            <p>The selected report can’t support a review suggestion right now.</p>
          )}
        </OwnerChatAnswer>
      )}
      {result && evidence && (
        <OwnerChatAnswer
          status={evidence.kind === 'verified' ? 'verified' : 'unknown'}
          evidence={
            evidence.kind === 'verified' ? (
              <>
                <p>
                  Source:{' '}
                  {answerReport?.source === 'production'
                    ? 'Production report'
                    : 'Synthetic test report'}
                </p>
                <p>Values checked against the authorized report for {restaurantName}.</p>
                <p>
                  Freshness:{' '}
                  {answerReport?.report_metadata.freshness.is_stale === null
                    ? 'Not verified'
                    : answerReport?.report_metadata.freshness.is_stale
                      ? 'Out of date'
                      : 'Current'}
                </p>
              </>
            ) : undefined
          }
        >
          {evidence.kind === 'mismatch' && (
            <>
              <h3>Different report period</h3>
              <p>
                The answer covers {evidence.periods.analysis}. The displayed report covers{' '}
                {evidence.periods.report}. Reload the report before asking again.
              </p>
            </>
          )}
          {evidence.kind === 'unverified' && (
            <p>There is not enough verified evidence in this report to answer that question.</p>
          )}
          {evidence.kind === 'unsupported' && (
            <p>This report cannot answer that question. Ask about activity shown in this report.</p>
          )}
          {evidence.kind === 'verified' && (
            <>
              {result.status === 'reported_period' || result.status === 'reported_trend' ? (
                <>
                  <RecordedPeriodAnswer answer={result} pacific={answerPacific} />
                  {answerReport?.report_metadata.freshness.is_stale === null && (
                    <p>Report freshness hasn’t been verified.</p>
                  )}
                </>
              ) : result.status === 'reported_dishes' && answerReport ? (
                <ReportedDishesAnswer report={answerReport} dishIds={result.dishIds} />
              ) : result.status === 'reported_week' ? (
                <RecordedWeekAnswer
                  answer={result}
                  unknownFreshness={answerReport?.report_metadata.freshness.is_stale === null}
                  pacific={answerPacific}
                />
              ) : result.status === 'answered' ||
                result.status === 'reported' ||
                result.status === 'reported_metric' ? (
                <ReportAnswer answer={result} />
              ) : (
                <p>There is not enough verified evidence in this report to answer that question.</p>
              )}
              {result.status === 'reported_metric' && (
                <p>
                  These values were recorded in this report.
                  {answerReport?.report_metadata.freshness.is_stale === null &&
                    ' Report freshness hasn’t been verified.'}
                </p>
              )}
              {result.status === 'reported' && (
                <p>
                  Among dishes with visit counts in this report, these had the most visits for the
                  dates below. This may cover only part of this week.
                  {answerReport?.report_metadata.freshness.is_stale === null &&
                    ' Report freshness hasn’t been verified.'}
                </p>
              )}
              <p className="owner-muted">
                {answerPeriodLabel}:{' '}
                {result.status === 'reported' || separateDishPeriod
                  ? reportTimePeriod(evidence.window, answerPacific)
                  : reportPeriod(evidence.window, answerPacific, answerRanged)}
              </p>
              {evidence.baseline && (
                <p className="owner-muted">
                  {independent ? 'Previous requested period' : 'Previous Overview period'}:{' '}
                  {reportPeriod(evidence.baseline, answerPacific, answerRanged)}
                </p>
              )}
            </>
          )}
        </OwnerChatAnswer>
      )}
    </div>
  );
}

export function answerDateClause(result: OwnerReportQuestionResult, report: OwnerDishReport) {
  const period =
    report.summary?.periods[result.overview?.period === 'baseline' ? 'baseline' : 'current'];
  const version = report.report_metadata.calculation_version;
  if (!isOwnerRangeVersion(version) || !period) return undefined;
  const pacific = version === OWNER_REPORT_PACIFIC_RANGE_VERSION;
  const dayLabel = (ms: number) =>
    pacific ? ownerReportCalendarDay(new Date(ms)) : new Date(ms).toISOString().slice(0, 10);
  const start = dayLabel(Date.parse(period.start_time));
  const end = dayLabel(Date.parse(period.end_time) - 1);
  return start === end ? `on ${start}` : `from ${start} through ${end}`;
}

function contextualReportQuestion(question: string, lastTurn: ReportTurn | undefined) {
  const prior = lastTurn?.reply;
  if (
    lastTurn?.question === question &&
    (prior?.kind === 'error' || prior?.kind === 'period-error')
  )
    return lastTurn.contextualQuestion;
  const text = question.toLowerCase().replace(/[.!?]+$/, '');
  const wantsSummary =
    /^(?:give me |show me )?(?:an? |the )?(?:analysis report|summary) (?:of|for) (?:that|it)$/.test(
      text,
    );
  const wantsTrend =
    /^(?:(?:give me |show me )?(?:a )?line (?:chart|graph) of (?:that|it)|show (?:that|it) as a line (?:chart|graph))$/.test(
      text,
    );
  if ((!wantsSummary && !wantsTrend) || prior?.kind !== 'result') return undefined;
  const { result, answerReport } = prior;
  if (
    result.overview?.period === 'compare' ||
    reportAnswerEvidence(result, answerReport).kind !== 'verified'
  )
    return undefined;
  const period =
    answerReport.summary?.periods[result.overview?.period === 'baseline' ? 'baseline' : 'current'];
  // "That" keeps a completed calendar window. A still-changing cutoff needs an explicit new question.
  const endMs = period ? Date.parse(period.end_time) : Number.NaN;
  const completed =
    Number.isFinite(endMs) &&
    (answerReport.report_metadata.calculation_version === OWNER_REPORT_PACIFIC_RANGE_VERSION
      ? endMs === ownerReportMidnight(new Date(endMs)).getTime()
      : endMs % 86_400_000 === 0);
  if (!period || !completed) return undefined;
  const dates = answerDateClause(result, answerReport);
  if (!dates) return undefined;
  if (wantsSummary) return `Give me an analysis report ${dates}`;
  if (
    result.status === 'reported_period' ||
    result.status === 'reported_trend' ||
    ('metric' in result && result.metric === 'dish_opens')
  )
    return `Show dish openings by day ${dates}`;
}

function reportFollowUps(result: OwnerReportQuestionResult, report: OwnerDishReport) {
  const dates = answerDateClause(result, report);
  if (!dates) {
    return [
      'Give me an analysis report for yesterday',
      'Show dish openings by day for the last 7 days',
      'What is the suggested action?',
    ];
  }
  const summary = `Give me an analysis report ${dates}`;
  const trend = `Show dish openings by day ${dates}`;
  const primary =
    result.status === 'reported_trend'
      ? [summary]
      : result.status === 'reported_period'
        ? [trend]
        : [trend, summary];
  return [
    ...primary,
    `Which dish had the most visits ${dates}?`,
    `What is the suggested action ${dates}?`,
  ];
}

export function nextConversationScrollTop({
  isNewTurn,
  followedScrollTop,
  scrollTop,
  scrollHeight,
  clientHeight,
}: {
  isNewTurn: boolean;
  followedScrollTop: number | null;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): number | null {
  const bottom = Math.max(0, scrollHeight - clientHeight);
  if (!isNewTurn) {
    if (followedScrollTop === null) return null;
    // The user can move before the browser delivers its asynchronous scroll event.
    if (scrollTop < Math.min(followedScrollTop, bottom) - 1) return null;
  }
  return bottom;
}

function LiveAiPanel({
  restaurantName,
  report,
  showOverviewPeriod,
  reportReference,
  reportStatus,
  refreshing,
  onRetryReport,
  questionState,
}: Pick<ReportQuestionOptions, 'report' | 'reportReference' | 'refreshing'> & {
  restaurantName: string;
  reportStatus: string | undefined;
  showOverviewPeriod: boolean;
  onRetryReport: (() => void) | undefined;
  questionState: ReturnType<typeof useOwnerReportQuestion>;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const followedScrollTop = useRef<number | null>(0);
  const highestTurnId = useRef(0);
  const {
    question,
    turns,
    guidance,
    canSelectDates,
    independentInput,
    referenceExpired,
    reloadReference,
    ask,
    changeQuestion,
    askSuggested,
  } = questionState;
  const dishWindow = report?.report_metadata.date_window;
  const summaryWindow = report?.summary?.periods.current;
  const overviewWindow = showOverviewPeriod ? summaryWindow : undefined;
  const window = overviewWindow ?? dishWindow;
  const periodsDiffer =
    dishWindow &&
    summaryWindow &&
    !samePeriod(summaryWindow, { start: dishWindow.start_time, end: dishWindow.end_time });
  const timeZoneIsPacific = isOwnerPacificDisplayVersion(
    report?.report_metadata.calculation_version,
  );
  const ranged = isOwnerRangeVersion(report?.report_metadata.calculation_version);
  const latest = turns.at(-1);
  const reply = latest?.reply;
  const independent = latest?.independent && reply?.kind !== 'guidance';
  const busy = reply?.kind === 'loading';
  const lastSettled = busy ? turns.at(-2)?.reply : reply;
  const chatAnswer = [...turns]
    .reverse()
    .find(
      ({ independent, reply }) =>
        independent &&
        reply.kind === 'result' &&
        reportAnswerEvidence(reply.result, reply.answerReport).kind === 'verified',
    )?.reply;
  const followUps =
    lastSettled?.kind === 'result' &&
    reportAnswerEvidence(lastSettled.result, lastSettled.answerReport).kind === 'verified'
      ? canSelectDates
        ? reportFollowUps(lastSettled.result, lastSettled.answerReport)
        : []
      : undefined;
  const submittedQuestions = useMemo(
    () =>
      new Set(
        turns
          .filter((turn) => turn.reply.kind !== 'error' && turn.reply.kind !== 'period-error')
          .map((turn) => turn.question.trim()),
      ),
    [turns],
  );
  useLayoutEffect(() => {
    syncTextareaHeight(inputRef.current);
  }, [question]);
  useLayoutEffect(() => {
    const thread = conversation.current;
    if (!latest) {
      followedScrollTop.current = 0;
      return;
    }
    const isNewTurn = latest.id > highestTurnId.current;
    if (isNewTurn) highestTurnId.current = latest.id;
    if (!thread) return;
    const target = nextConversationScrollTop({
      isNewTurn,
      followedScrollTop: followedScrollTop.current,
      scrollTop: thread.scrollTop,
      scrollHeight: thread.scrollHeight,
      clientHeight: thread.clientHeight,
    });
    if (target === null) return;
    const newest = Array.from(thread.querySelectorAll('[data-chat-turn]')).at(-1);
    const heading =
      !referenceExpired && latest.reply?.kind === 'result' ? newest?.querySelector('h3') : null;
    // In a short panel the chart can fill the viewport. Stop at the answer heading
    // so it stays visible while the rest of the chart remains scrollable.
    const headingTop = heading
      ? thread.scrollTop + heading.getBoundingClientRect().top - thread.getBoundingClientRect().top
      : target;
    thread.scrollTop = Math.min(target, headingTop);
    followedScrollTop.current = thread.scrollTop;
  }, [latest, referenceExpired]);

  return (
    <aside className="owner-ai" aria-label="PeekaPlate AI">
      <div className="owner-ai__head">
        <div className="owner-ai__title">
          <span className="owner-ai__icon">
            <Icon name="spark" size={16} />
          </span>
          <h2>PeekaPlate AI</h2>
        </div>
        <div className="owner-chips">
          <span className="owner-chip owner-chip--surface">{restaurantName}</span>
          {canSelectDates && chatAnswer?.kind === 'result' ? (
            <span className="owner-chip owner-chip--surface">
              Chat period:{' '}
              {reportPeriod(
                {
                  start_time: chatAnswer.result.timeWindow.start,
                  end_time: chatAnswer.result.timeWindow.end,
                },
                isOwnerPacificDisplayVersion(
                  chatAnswer.answerReport.report_metadata.calculation_version,
                ),
                isOwnerRangeVersion(chatAnswer.answerReport.report_metadata.calculation_version),
              )}
            </span>
          ) : (
            !canSelectDates &&
            window && (
              <span className="owner-chip owner-chip--surface">
                {overviewWindow ? 'Overview period' : 'Dish Performance period'}:{' '}
                {reportPeriod(window, timeZoneIsPacific, ranged)}
              </span>
            )
          )}
        </div>
      </div>
      <div
        ref={conversation}
        onScroll={(event) => {
          const thread = event.currentTarget;
          followedScrollTop.current = isNearBottom(thread) ? thread.scrollTop : null;
        }}
        className="owner-ai__body"
        role="log"
        aria-label="Conversation with PeekaPlate AI"
        data-ai-state={referenceExpired ? 'reference_error' : (reply?.kind ?? 'empty')}
        aria-live="polite"
      >
        {!canSelectDates && showOverviewPeriod && periodsDiffer && !ranged && (
          <p className="owner-muted">
            Dish activity and restaurant-wide totals use different report periods.
          </p>
        )}
        {!canSelectDates && !report && !independent && (
          <div>
            <p role="status">{refreshing ? 'Loading report…' : reportStatus}</p>
            {onRetryReport && (
              <Button variant="outline" onClick={onRetryReport} disabled={refreshing}>
                Retry report
              </Button>
            )}
          </div>
        )}
        {turns.map((turn) => (
          <OwnerReportChatTurn key={turn.id} turn={turn} restaurantName={restaurantName} />
        ))}
        {report && (referenceExpired || (!canSelectDates && !reportReference && !independent)) && (
          <div role={referenceExpired ? 'alert' : undefined}>
            <p>
              {referenceExpired
                ? 'The report reference expired or changed. Reload the report, then ask again.'
                : 'Reload the report to ask a question about this period.'}
            </p>
            <Button variant="outline" onClick={reloadReference} disabled={refreshing}>
              Reload report
            </Button>
          </div>
        )}
        {canSelectDates && turns.length === 0 && (
          <p className="owner-muted">
            Ask about your restaurant. Include dates if you want a specific period.
          </p>
        )}
        {!canSelectDates && reportReference && !referenceExpired && !reply && (
          <p className="owner-muted">
            {overviewWindow
              ? 'Ask about this report. Try “How many openings?”'
              : 'Ask about this report. Try “Chart the save rates by dish.”'}
          </p>
        )}
        {!canSelectDates &&
          reportReference &&
          !referenceExpired &&
          !reply &&
          !showOverviewPeriod &&
          periodsDiffer && (
            <p className="owner-muted">Restaurant-wide opening totals use the Overview period.</p>
          )}
      </div>
      <div className="owner-ai__composer owner-chat__composer">
        <OwnerChatSuggestions
          overview={showOverviewPeriod}
          followUps={followUps}
          submittedQuestions={submittedQuestions}
          disabled={
            busy || (!canSelectDates && (refreshing || !reportReference || referenceExpired))
          }
          onAsk={askSuggested}
        />
        <form className="owner-chat__ask" onSubmit={ask}>
          <label className="owner-visually-hidden" htmlFor={inputId}>
            Ask a report question
          </label>
          <textarea
            ref={inputRef}
            id={inputId}
            rows={1}
            className="owner-ai__input"
            value={question}
            onChange={(event) => changeQuestion(event.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder="Ask about your dishes or report…"
            required
            maxLength={OWNER_REPORT_QUESTION_MAX_LENGTH}
          />
          <button
            type="submit"
            className="owner-ai__send"
            disabled={
              busy ||
              (refreshing &&
                (!reportReference || referenceExpired) &&
                !guidance &&
                !independentInput) ||
              !question.trim()
            }
            aria-label="Send question"
          >
            <Icon name="send" size={18} />
          </button>
        </form>
      </div>
    </aside>
  );
}
