import type { CreateOwnerInsightActionRequest } from '@peekaplate/contracts';
import {
  isOwnerProductionCalendarVersion,
  OWNER_REPORT_TIME_ZONE,
  type OwnerDishReport,
  visibleOwnerReportCount,
} from '@peekaplate/contracts/owner-report';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Btn, Icon } from '../owner-dashboard/controls';
import { createOwnerMenuClient, newCommandId, OwnerMenuApiError } from '../owner-menu/api';
import { createOwnerAction } from './owner-actions-api';

type ReviewSuggestion = {
  text: string;
  evidence: string;
  period: string;
  insightKey: string;
};

const counts = new Intl.NumberFormat('en-US');
const rates = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

export function deriveReportReviewSuggestion(report: OwnerDishReport): ReviewSuggestion | null {
  const { summary, report_metadata: metadata, dishes } = report;
  if (
    !summary ||
    metadata.report_status === 'ERROR' ||
    metadata.report_status === 'STALE' ||
    metadata.freshness.is_stale === true
  )
    return null;

  const observed = (metrics: typeof summary.current) => ({
    visits: visibleOwnerReportCount(metrics.menu_sessions),
    opens: visibleOwnerReportCount(metrics.dish_opens),
  });
  const current = observed(summary.current);
  const isBaseline = (current.visits ?? 0) <= 0 && (current.opens ?? 0) <= 0;
  const window = isBaseline ? summary.periods.baseline : summary.periods.current;
  const start = Date.parse(window.start_time);
  const end = Date.parse(window.end_time);
  if (!(start < end)) return null;
  const { visits, opens } = isBaseline ? observed(summary.baseline) : current;
  if ((visits ?? 0) <= 0 && (opens ?? 0) <= 0) return null;

  const evidence = [
    ...(visits === null ? [] : [`${counts.format(visits)} recorded restaurant visits.`]),
    ...(opens === null ? [] : [`${counts.format(opens)} recorded dish opens.`]),
  ];
  const time = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: isOwnerProductionCalendarVersion(metadata.calculation_version)
      ? OWNER_REPORT_TIME_ZONE
      : 'UTC',
  });
  const zone = isOwnerProductionCalendarVersion(metadata.calculation_version)
    ? 'Pacific time'
    : 'UTC';
  const formatPeriod = (window: typeof summary.periods.current) =>
    `${time.format(new Date(window.start_time))} – ${time.format(new Date(window.end_time))} ${zone}`;
  let period = `${isBaseline ? 'Previous restaurant activity period' : 'Restaurant activity period'}: ${formatPeriod(window)}.`;
  let text = 'Review the menu descriptions against the approved dish details.';

  const labels = new Set(dishes.map(({ name }) => name.normalize('NFKC').trim().toLowerCase()));
  if (
    !isBaseline &&
    dishes.length > 1 &&
    dishes.length === metadata.coverage.total_dishes_monitored &&
    dishes.length === metadata.coverage.measurable_dishes_count &&
    labels.size === dishes.length &&
    Date.parse(metadata.date_window.start_time) < Date.parse(metadata.date_window.end_time) &&
    dishes.every(
      ({ evidence_state, metrics }) =>
        evidence_state === 'NORMAL' &&
        (visibleOwnerReportCount(metrics.active_sessions) ?? 0) > 0 &&
        (metrics.open_rate.status === 'NORMAL' || metrics.open_rate.status === 'VALID_ZERO') &&
        metrics.open_rate.value !== null,
    )
  ) {
    const [lowest, next] = [...dishes].sort(
      (left, right) => (left.metrics.open_rate.value ?? 0) - (right.metrics.open_rate.value ?? 0),
    );
    const value = lowest?.metrics.open_rate.value;
    if (
      lowest &&
      value !== undefined &&
      value !== null &&
      value !== next?.metrics.open_rate.value
    ) {
      text = `Review the menu description for ${lowest.name} against the approved dish details. Check whether the wording clearly communicates the approved ingredients and key features.`;
      const dishVisits = visibleOwnerReportCount(lowest.metrics.active_sessions);
      evidence.push(`${lowest.name} had the lowest measured open rate (${rates.format(value)}).`);
      if (dishVisits !== null) {
        evidence.push(`${lowest.name} had ${counts.format(dishVisits)} recorded dish visits.`);
      }
      evidence.push(
        'This does not establish that the description caused the low open rate.',
        'Monitor subsequent activity before drawing conclusions.',
      );
      period += ` Dish measurement period: ${formatPeriod(metadata.date_window)}.`;
    }
  }
  if (isBaseline) {
    evidence.push('This suggestion is based on previous-period restaurant activity.');
  } else if (text === 'Review the menu descriptions against the approved dish details.') {
    evidence.push(
      'The available dish measurements do not support identifying a single dish with the lowest open rate.',
      'Review descriptions for clarity and accuracy without assuming they caused the observed activity.',
    );
  }

  if (metadata.freshness.is_stale === null) evidence.push('Report freshness hasn’t been verified.');
  return {
    text,
    evidence: evidence.join(' '),
    period,
    insightKey: `description-review:${start}:${end}`,
  };
}

type ReviewOptions = {
  suggestion: ReviewSuggestion | null;
  reportScope: string;
  apiBase: string;
  venueId: string;
  getAccessToken: () => Promise<string | null>;
  canApprove: boolean;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
};

type MenuTarget = Pick<CreateOwnerInsightActionRequest, 'menuId' | 'menuRevisionId'>;
type ReviewState = {
  reportScope: string;
  text: string;
  editing: boolean;
  phase: 'review' | 'dismissed' | 'saving' | 'retry' | 'saved' | 'changed';
  request?: CreateOwnerInsightActionRequest | undefined;
};

async function findPublishedMenu(
  apiBase: string,
  venueId: string,
  getAccessToken: ReviewOptions['getAccessToken'],
  signal: AbortSignal,
): Promise<MenuTarget | null> {
  const menus = await createOwnerMenuClient({
    baseUrl: apiBase,
    getToken: getAccessToken,
    signal,
  }).listPreparedMenus(venueId);
  const published = menus.filter(
    ({ menuRevisionId, publishedRevisionId }) => menuRevisionId === publishedRevisionId,
  );
  if (published.length !== 1) return null;
  const { menuId, menuRevisionId } = published[0]!;
  return { menuId, menuRevisionId };
}

export function useReportReviewSuggestion({
  suggestion,
  reportScope,
  apiBase,
  venueId,
  getAccessToken,
  canApprove,
  onAccessFailure,
}: ReviewOptions) {
  const [state, setState] = useState<ReviewState>({
    reportScope,
    text: suggestion?.text ?? '',
    editing: false,
    phase: 'review',
  });
  if (
    state.reportScope !== reportScope ||
    (!state.text && suggestion && state.phase === 'review' && !state.editing)
  ) {
    setState({ reportScope, text: suggestion?.text ?? '', editing: false, phase: 'review' });
  }
  const [publication, setPublication] = useState<{
    reportScope: string;
    target: MenuTarget | null;
  } | null>(null);
  const target = canApprove && publication?.reportScope === reportScope ? publication.target : null;
  const pending = useRef<AbortController | null>(null);
  const shouldCheck = canApprove && suggestion !== null;
  const note = state.text.trim();
  const validNote = note.length > 0 && note.length <= 500 && !note.includes('\u0000');

  useEffect(() => {
    if (!shouldCheck) return;
    const controller = new AbortController();
    void findPublishedMenu(apiBase, venueId, getAccessToken, controller.signal)
      .then((target) => {
        if (!controller.signal.aborted) setPublication({ reportScope, target });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setPublication({ reportScope, target: null });
        if (error instanceof OwnerMenuApiError && (error.status === 401 || error.status === 403)) {
          onAccessFailure(error.status === 401 ? 'signed_out' : 'denied');
        }
      });
    return () => controller.abort();
  }, [shouldCheck, reportScope, apiBase, venueId, getAccessToken, onAccessFailure]);

  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [reportScope, shouldCheck],
  );

  async function approve() {
    if (!suggestion || !target || pending.current || !validNote) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setState({ ...state, phase: 'saving', editing: false });
    let request = state.request;
    try {
      if (!request) {
        const current = await findPublishedMenu(apiBase, venueId, getAccessToken, signal);
        if (signal.aborted) return;
        if (current?.menuId !== target.menuId || current.menuRevisionId !== target.menuRevisionId) {
          setState({ ...state, phase: 'changed', editing: false });
          return;
        }
        request = {
          ...current,
          insightKey: suggestion.insightKey,
          category: 'description_update',
          note,
          commandId: newCommandId(),
        };
      }
      const result = await createOwnerAction({ apiBase, venueId, getAccessToken, signal }, request);
      if (signal.aborted) return;
      if (result.kind === 'signed_out' || result.kind === 'denied') {
        onAccessFailure(result.kind);
        return;
      }
      setState({
        ...state,
        phase: result.kind === 'unavailable' ? 'retry' : result.kind,
        editing: false,
        request,
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof OwnerMenuApiError && (error.status === 401 || error.status === 403)) {
        onAccessFailure(error.status === 401 ? 'signed_out' : 'denied');
        return;
      }
      setState({ ...state, phase: 'retry', editing: false, request });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  if (!suggestion) return null;
  return {
    suggestion,
    state,
    validNote,
    approvalAvailable: Boolean(target),
    checkingPublication: shouldCheck && publication?.reportScope !== reportScope,
    startEditing: () => setState({ ...state, editing: true }),
    updateText: (text: string) => setState({ ...state, text }),
    approve,
    dismiss: () => setState({ ...state, phase: 'dismissed', editing: false }),
  };
}

export function ReportReviewSuggestion({
  review,
}: {
  review: NonNullable<ReturnType<typeof useReportReviewSuggestion>>;
}) {
  const title = useId();
  const note = useId();
  const { suggestion, state, validNote, approve, approvalAvailable, checkingPublication } = review;
  if (state.phase === 'dismissed')
    return <p role="status">Suggestion dismissed for this report in this session.</p>;

  return (
    <section className="card rpt-act" aria-labelledby={title}>
      <div className="row" style={{ gap: 10 }}>
        <h2 id={title}>
          <Icon n="spark" s={17} /> Suggested action
        </h2>
        <span className={`lab ${state.phase === 'saved' ? 'good' : 'st'}`}>
          <span className="dot" />
          {state.phase === 'saved' ? 'Approved' : 'Awaiting review'}
        </span>
      </div>
      {state.editing ? (
        <div className="stack">
          <label htmlFor={note}>Private review wording</label>
          <textarea
            id={note}
            maxLength={500}
            value={state.text}
            onChange={(event) => review.updateText(event.target.value)}
          />
        </div>
      ) : (
        <p className="rpt-rec">{state.text}</p>
      )}
      <p className="rpt-why">
        <b>Why:</b> {suggestion.evidence}
      </p>
      <details className="rpt-note">
        <summary>Evidence period</summary>
        <p>{suggestion.period}</p>
      </details>
      {state.phase === 'saved' ? (
        <p role="status">Private review plan saved in Actions.</p>
      ) : state.phase === 'changed' ? (
        <p role="status">The published menu changed. Reload the report before saving a plan.</p>
      ) : (
        <>
          {checkingPublication ? null : (
            <p>
              {approvalAvailable
                ? 'Approval saves a private review plan in Actions.'
                : 'Saving requires a signed report and one currently published prepared menu.'}
            </p>
          )}
          {state.phase === 'retry' && (
            <p role="alert">The save couldn’t be confirmed. Retry the same plan.</p>
          )}
          <div className="row">
            {!state.editing && state.phase === 'review' && (
              <Btn kind="outlined" size="md" icon="edit" onClick={review.startEditing}>
                Edit wording
              </Btn>
            )}
            {approvalAvailable && (
              <Btn
                kind="primary"
                size="md"
                icon="check"
                disabled={state.phase === 'saving' || !validNote}
                onClick={() => void approve()}
              >
                {state.phase === 'saving'
                  ? 'Saving…'
                  : state.phase === 'retry'
                    ? 'Retry approval'
                    : 'Approve'}
              </Btn>
            )}
            <Btn kind="text" size="md" disabled={state.phase === 'saving'} onClick={review.dismiss}>
              Dismiss
            </Btn>
          </div>
        </>
      )}
    </section>
  );
}
