// S12 first dashboard arrival (Figma "Owner / 12 First-time Dashboard New", node 2346:6206) and
// S6-FE-14 onboarding. Shown until publication is confirmed: setup progress, the next action, the
// three setup steps, verified-vs-published status and an honest empty state. It never shows
// metrics. The sidebar stays locked and the AI panel stays off (no API calls) until publication.
import { OWNER_REPORT_TIME_ZONE } from '@peekaplate/contracts/owner-report';
import { Button } from '../ui';
import { Icon, type IconName } from './icons';
import { type OwnerPage, OwnerShell } from './OwnerShell';
import { PublishSuccessDialog } from './PublishSuccessDialog';
import {
  availablePages,
  type OwnerSetup,
  type StepId,
  setupProgress,
  setupSteps,
  type Tone,
  visiblePages,
} from './setup';

/** Leading icon of each tone in the Figma "Status Label" component (2721:12212). */
const TONE_ICON: Record<Tone, IconName> = {
  success: 'check',
  warning: 'lock',
  information: 'clock',
  neutral: 'circle',
};

/** Rania's "Status Label" (Figma 2721:12212), Icons=Leading. */
function StatusLabel({ text, tone }: { text: string; tone: Tone }) {
  return (
    <span className={`owner-status owner-status--${tone}`} data-icon={TONE_ICON[tone]}>
      <Icon name={TONE_ICON[tone]} size={16} />
      {text}
    </span>
  );
}

// Reports use San Francisco days, so the chip shows that day, not the viewer's own (LT-15).
const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: OWNER_REPORT_TIME_ZONE,
});

/** YYYY-MM-DD in the owner report time zone; en-CA formats dates as YYYY-MM-DD. */
const REPORT_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: OWNER_REPORT_TIME_ZONE });
const localDate = (date: Date) => REPORT_DAY.format(date);

export interface FirstDashboardProps {
  setup: OwnerSetup;
  /** Opens an onboarding step (S05 details, S06–S10 menu, review/publish). */
  onOpenStep: (step: StepId) => void;
  onNavigate: (page: OwnerPage) => void;
  /** Today's date for the top bar until a report period exists. Defaults to now. */
  today?: Date;
  /** True right after the API confirmed publication: shows the success pop-up. */
  showPublishSuccess?: boolean | undefined;
  /** Closes the success pop-up and returns to the dashboard. */
  onClosePublishSuccess?: (() => void) | undefined;
}

export function FirstDashboard({
  setup,
  onOpenStep,
  onNavigate,
  today = new Date(),
  showPublishSuccess,
  onClosePublishSuccess,
}: FirstDashboardProps) {
  return (
    <OwnerShell
      venueId={setup.venueId}
      restaurantName={setup.restaurantName}
      current="setup"
      onNavigate={onNavigate}
      available={availablePages(setup)}
      visible={visiblePages(setup)}
      topbar={<FirstDashboardTopbar setup={setup} today={today} />}
      aside={<FirstDashboardAside setup={setup} today={today} />}
    >
      <FirstDashboardContent
        setup={setup}
        onOpenStep={onOpenStep}
        showPublishSuccess={showPublishSuccess}
        onClosePublishSuccess={onClosePublishSuccess}
      />
    </OwnerShell>
  );
}

export function FirstDashboardTopbar({
  setup,
  today = new Date(),
}: {
  setup: OwnerSetup;
  today?: Date;
}) {
  return (
    <>
      <div className="owner-chips">
        {/* The report week once there is one; until then, today's date (never an invented period). */}
        {setup.reportPeriod ? (
          <span className="owner-chip">{setup.reportPeriod}</span>
        ) : (
          <time className="owner-chip" dateTime={localDate(today)}>
            {DATE_FORMAT.format(today)}
          </time>
        )}
      </div>
      {/* No "Published" tag in the top bar once the menu is live; "Not published" stays as a prompt. */}
      {setup.published === null ? (
        <StatusLabel text="Status unavailable" tone="neutral" />
      ) : setup.published ? null : (
        <StatusLabel text="Not published" tone="warning" />
      )}
    </>
  );
}

export function FirstDashboardAside({
  setup,
  today = new Date(),
  ariaLabel = 'PeekaPlate AI',
  reportStatus,
}: {
  setup: OwnerSetup;
  today?: Date;
  ariaLabel?: string;
  reportStatus?:
    | {
        message: string;
        refreshing: boolean;
        onRetry?: () => void;
      }
    | undefined;
}) {
  const onboarding = !setup.published;
  return (
    <aside
      className="owner-ai"
      aria-label={ariaLabel}
      data-variant={onboarding ? 'disabled' : 'default'}
    >
      <div className="owner-ai__head">
        <div className="owner-ai__title">
          <span className="owner-ai__icon">
            <Icon name="spark" size={16} />
          </span>
          <h2>PeekaPlate AI</h2>
        </div>
        <div className="owner-chips">
          <span className="owner-chip owner-chip--surface">{setup.restaurantName}</span>
          {setup.reportPeriod ? (
            <span className="owner-chip owner-chip--surface">{setup.reportPeriod}</span>
          ) : !reportStatus ? (
            <time className="owner-chip owner-chip--surface" dateTime={localDate(today)}>
              {DATE_FORMAT.format(today)}
            </time>
          ) : null}
        </div>
      </div>
      <div
        className="owner-ai__body"
        data-ai-state={reportStatus ? 'report' : onboarding ? 'onboarding' : 'empty'}
      >
        {reportStatus ? (
          <>
            <p className="owner-muted" id="owner-ai-empty" role="status">
              {reportStatus.refreshing ? 'Refreshing report…' : reportStatus.message}
            </p>
            {reportStatus.onRetry && (
              <Button
                variant="outline"
                onClick={reportStatus.onRetry}
                disabled={reportStatus.refreshing}
              >
                Retry report
              </Button>
            )}
          </>
        ) : (
          <>
            <p className="owner-muted">
              Ask about dish activity or your reports. Answers use only the records shown on these
              pages.
            </p>
            <h3>
              {setup.published === null
                ? 'Analysis is not active'
                : onboarding
                  ? 'AI turns on after you publish'
                  : 'No questions yet'}
            </h3>
            <p className="owner-muted" id="owner-ai-empty">
              {setup.published === null
                ? 'Verified reporting and analysis status are not available here yet. No sample answers are shown.'
                : 'There are no reports or dish activity to ask about yet. Once your menu is published and diners start using PeekaPlate, you can ask questions here.'}
            </p>
          </>
        )}
      </div>
      <form className="owner-ai__composer" onSubmit={(event) => event.preventDefault()}>
        <label className="owner-visually-hidden" htmlFor="owner-ai-input">
          Ask about your dishes
        </label>
        <input
          id="owner-ai-input"
          className="owner-ai__input"
          placeholder="Ask about your dishes…"
          disabled
          aria-describedby="owner-ai-empty"
        />
        <button type="submit" className="owner-ai__send" disabled aria-label="Send question">
          <Icon name="send" size={18} />
        </button>
      </form>
    </aside>
  );
}

export function FirstDashboardContent({
  setup,
  onOpenStep,
  showPublishSuccess,
  onClosePublishSuccess,
}: Pick<
  FirstDashboardProps,
  'setup' | 'onOpenStep' | 'showPublishSuccess' | 'onClosePublishSuccess'
>) {
  const steps = setupSteps(setup);
  const progress = setupProgress(setup);
  const progressKnown = steps.every((step) => step.state !== 'unknown');
  const percent = Math.round((progress.done / progress.total) * 100);
  const onboarding = !setup.published;
  return (
    <>
      <div className="owner-welcome">
        <h1>Welcome to PeekaPlate</h1>
        {setup.published === null ? (
          <p>Continue setting up {setup.restaurantName} and review your saved menu work.</p>
        ) : onboarding ? (
          <p>
            Finish setting up {setup.restaurantName}. Nothing is shown to diners until you review it
            and choose to publish.
          </p>
        ) : (
          <p>{setup.restaurantName} is published. Your dashboard pages are now open.</p>
        )}
      </div>

      <section className="owner-card owner-progress" aria-labelledby="owner-progress-title">
        <div className="owner-progress__head">
          <h2 id="owner-progress-title">Setup progress</h2>
          <p>
            {progressKnown
              ? `${progress.done} of ${progress.total} steps complete`
              : 'Setup status partly unavailable'}
          </p>
        </div>
        <div
          className="owner-progress__track"
          role="progressbar"
          aria-labelledby="owner-progress-title"
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-valuenow={progressKnown ? progress.done : undefined}
          aria-valuetext={
            progressKnown
              ? `${progress.done} of ${progress.total} steps complete`
              : 'Setup status partly unavailable'
          }
        >
          <div
            className="owner-progress__fill"
            style={{ width: progressKnown ? `${percent}%` : '0%' }}
          />
        </div>
        {(progress.next || progress.review) && (
          <div className="owner-progress__actions">
            {progress.next && (
              <Button
                variant="action"
                className="owner-button"
                onClick={() => progress.next && onOpenStep(progress.next.id)}
              >
                {progress.next.label}
              </Button>
            )}
            {progress.review && (
              <Button
                variant="outline"
                className="owner-button"
                onClick={() => progress.review && onOpenStep(progress.review.id)}
              >
                {progress.review.label}
              </Button>
            )}
          </div>
        )}
      </section>

      <ol className="owner-steps" aria-label="Setup steps">
        {steps.map((step) => (
          <li key={step.id} className="owner-card owner-step">
            <div className="owner-step__top">
              <span className="owner-step__number">STEP {step.number}</span>
              {step.status && <StatusLabel text={step.status.text} tone={step.status.tone} />}
            </div>
            <div className="owner-step__text">
              <h3>{step.title}</h3>
              <p>{step.description}</p>
            </div>
            <div className="owner-step__action">
              {step.action ? (
                <Button
                  variant="outline"
                  className="owner-button"
                  onClick={() => onOpenStep(step.id)}
                  aria-label={`${step.action.label}: ${step.title}`}
                >
                  <Icon name="edit" size={22} />
                  {step.action.label}
                </Button>
              ) : (
                step.lockedReason && (
                  <p className="owner-step__locked">
                    <Icon name="lock" size={16} />
                    {step.lockedReason}
                  </p>
                )
              )}
            </div>
          </li>
        ))}
      </ol>

      <div className="owner-row">
        <section className="owner-card owner-verify" aria-labelledby="owner-verify-title">
          <h2 id="owner-verify-title">Verified is not the same as published</h2>
          <div className="owner-verify__rows">
            <div className="owner-verify__row">
              {setup.detailsStatus === 'unknown' ? (
                <StatusLabel text="Status unavailable" tone="neutral" />
              ) : setup.detailsStatus === 'verified' ? (
                <StatusLabel text="Verified" tone="success" />
              ) : (
                <StatusLabel
                  text={setup.detailsStatus === 'submitted' ? 'Waiting' : 'Not verified'}
                  tone={setup.detailsStatus === 'submitted' ? 'information' : 'warning'}
                />
              )}
              <p>
                {setup.detailsStatus === 'unknown'
                  ? 'Restaurant-detail status is not connected here yet.'
                  : setup.detailsStatus === 'verified'
                    ? "We've checked your restaurant details. This does not make anything visible to diners."
                    : setup.detailsStatus === 'submitted'
                      ? "We've received your restaurant details and are checking them."
                      : 'We check your restaurant details before anything is shown to diners.'}
              </p>
            </div>
            <div className="owner-verify__row">
              {setup.published === null ? (
                <StatusLabel text="Status unavailable" tone="neutral" />
              ) : setup.published ? null : (
                <StatusLabel text="Not published" tone="warning" />
              )}
              <p>
                {setup.published === null
                  ? 'Publication status has not been verified here.'
                  : setup.published
                    ? 'Your menu is visible to diners.'
                    : 'Your menu is not visible to diners yet. You decide when to publish.'}
              </p>
            </div>
          </div>
        </section>
        <section className="owner-card owner-empty" aria-labelledby="owner-empty-title">
          <span className="owner-empty__tile">
            <Icon name="activity" size={24} />
          </span>
          {/* Setup never reads the report, so once the menu is live it points to Dish performance
              instead of claiming there is no activity (the report there may already have data). */}
          <h2 id="owner-empty-title">
            {setup.published === false ? 'No dish activity yet' : 'Dish activity'}
          </h2>
          <p>
            {setup.published === null
              ? 'Open Dish performance for available reports. Missing reporting status does not mean zero activity.'
              : setup.published
                ? 'Your menu is published. Open Dish performance to see how diners use your dishes.'
                : 'Diner activity for your dishes will appear here once your menu is published and diners start using PeekaPlate. We never show placeholder numbers.'}
          </p>
        </section>
      </div>
      {showPublishSuccess && setup.published && onClosePublishSuccess && (
        <PublishSuccessDialog
          restaurantName={setup.restaurantName}
          onClose={onClosePublishSuccess}
        />
      )}
    </>
  );
}
