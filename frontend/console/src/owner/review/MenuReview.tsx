// S5-FE-10 / S10 "Menu Review" screen (Figma frames S10_Review — Default and S10_Ready to publish).
// Presentational: the parent owns the draft data, the S09 form and navigation, and passes them in, so
// the owner draft API can be connected without changing this UI. This screen never publishes:
// "Complete verification" shows the "Menu verified" pop-up (verification does not publish), and its
// "Go to dashboard" button hands over to the parent, which opens S12 (first dashboard), where step 3
// (Review and publish) comes next.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../../ui';
import { ICONS } from '../icons';
import {
  categoryLabel,
  dishMeta,
  dishStatus,
  isMenuReady,
  priceLabel,
  type ReviewDish,
  type ReviewState,
} from './reviewDishes';

export interface ReviewDishesProps {
  verificationUnavailable?: string | undefined;
  importStatus?: ReactNode;
  restaurantName: string;
  state: ReviewState;
  /** Opens the empty S09 form. */
  onAddDish: () => void;
  /** Opens the selected dish in S09. */
  onEditDish: (id: string) => void;
  /** When omitted, the trash button is not shown (the owner API has no draft removal yet). */
  onRemoveDish?: (id: string) => void;
  onUndoRemove?: () => void;
  /** Called once the Dish removed / Dish restored notice has faded out on its own. */
  onDismissNotice?: () => void;
  /**
   * S8 (Review menu, before verification): a dish with every detail shows "Pending Review" until the
   * whole menu is Ready; then every dish shows "Ready" and the footer offers Complete verification.
   * S10 leaves this off and shows "Ready" per dish.
   */
  /** Ignored: the row button is "Review" until the dish is Ready, then "Edit" (Figma S08/S10). */
  pendingReview?: boolean;
  /** Ignored, see pendingReview. */
  editLabel?: 'Edit' | 'Review';
  /** Left footer button while a dish is not Ready: "Import more dishes". The parent opens S06 (drafts are already saved). */
  onCancel: () => void;
  /** Saves progress and opens the first-time dashboard. */
  onSaveAndExit: () => void;
  /**
   * Shown only when every dish is Ready. Confirmed: opens the first-time dashboard with step 2
   * complete and step 3 (Review and publish) next. Nothing is published here.
   */
  onCompleteVerification: () => void;
  /** True while a parent mutation is pending, so commands cannot be sent twice. */
  completing?: boolean;
  /** Plain-language reason when completing failed; the owner can try again. */
  completeError?: string | null;
  /** True once verification succeeded: shows the "Menu verified" pop-up. Nothing is published. */
  verified?: boolean;
  /** "Go to dashboard" in the pop-up: the parent opens S12 (first dashboard). */
  onGoToDashboard: () => void;
}

/**
 * Figma "Menu verified" pop-up. It has one button and no close control, so Escape does not close it:
 * the owner continues with Go to dashboard. A native modal dialog keeps focus and the page behind it
 * inert; the one button takes focus when it opens.
 */
function MenuVerifiedDialog({ onGoToDashboard }: { onGoToDashboard: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className="review-verified"
      aria-labelledby="review-verified-title"
      aria-describedby="review-verified-text"
      onCancel={(event) => event.preventDefault()}
    >
      <span className="review-verified__icon" aria-hidden="true">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" focusable="false">
          <path
            d="M5 12.5l4.5 4.5L19 7.5"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <h2 id="review-verified-title">Menu verified</h2>
      <p id="review-verified-text">
        Your menu details are confirmed. Verification does not publish your menu.
      </p>
      <Button
        variant="action"
        className="owner-button review-verified__button"
        onClick={onGoToDashboard}
      >
        Go to dashboard
      </Button>
    </dialog>
  );
}

function TrashIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const dishName = (dish: ReviewDish) => dish.name?.trim() || 'Unnamed dish';

/** How long the Dish removed / Dish restored notice stays before it fades (Sai, Dec 21: 7 s was too long). */
export const NOTICE_VISIBLE_MS = 4000;
/** Matches --pp-motion-duration-item, the fade in review.css. */
export const NOTICE_FADE_MS = 240;
/** Matches --pp-motion-duration-category-exit, the removed row's fade in review.css. */
export const ROW_EXIT_MS = 180;

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Only the Dish removed notice has a keyboard-focusable Undo button; restored notices never pause for stale Undo focus. */
export function shouldPauseNoticeTimer({
  notice,
  hovered,
  keyboardFocused,
  phase,
  completing,
}: {
  notice: ReviewState['notice'];
  hovered: boolean;
  keyboardFocused: boolean;
  phase: 'shown' | 'leaving' | 'gone';
  completing: boolean;
}): boolean {
  if (!notice || phase !== 'shown' || completing) return true;
  return hovered || (notice === 'removed' && keyboardFocused);
}

export function ReviewDishes({
  restaurantName,
  state,
  onAddDish,
  onEditDish,
  onRemoveDish,
  onUndoRemove,
  onDismissNotice,
  onCancel,
  onSaveAndExit,
  onCompleteVerification,
  verificationUnavailable,
  importStatus,
  completing = false,
  completeError = null,
  verified = false,
  onGoToDashboard,
}: ReviewDishesProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const lastRemoved = useRef<string | null>(null);
  // Remove goes to the parent on click, so leaving the screen during the fade cannot drop it. The
  // parent hides the dish at once; this copy only plays the short fade where the row was.
  const [leaving, setLeaving] = useState<ReadonlyMap<string, { dish: ReviewDish; index: number }>>(
    () => new Map(),
  );
  const exitTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = exitTimers.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);
  const removeDish = (id: string) => {
    const index = state.dishes.findIndex((dish) => dish.id === id);
    const dish = state.dishes[index];
    if (!onRemoveDish || !dish) return;
    onRemoveDish(id);
    if (reducedMotion()) return;
    setLeaving((rows) => new Map(rows).set(id, { dish, index }));
    const timer = setTimeout(() => {
      exitTimers.current.delete(timer);
      setLeaving((rows) => {
        const next = new Map(rows);
        next.delete(id);
        return next;
      });
    }, ROW_EXIT_MS);
    exitTimers.current.add(timer);
  };
  // Fading copies go back where they were; Undo shows the real row again, which ends its fade.
  const shownIds = new Set(state.dishes.map((dish) => dish.id));
  const rows = [...state.dishes];
  for (const { dish, index } of [...leaving.values()].sort((a, b) => a.index - b.index))
    if (!shownIds.has(dish.id)) rows.splice(Math.min(index, rows.length), 0, dish);
  const removedId = state.removed?.dish.id ?? null;
  // The notice fades out after a short time instead of staying until the owner leaves the screen.
  // Hover or keyboard focus keeps Undo available; an expiring control gives focus back.
  const noticeKey = state.notice ? `${state.notice}:${removedId ?? ''}` : null;
  const [fade, setFade] = useState<{ key: string; phase: 'leaving' | 'gone' } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const phase = fade && fade.key === noticeKey ? fade.phase : 'shown';
  const dismissRef = useRef(onDismissNotice);
  dismissRef.current = onDismissNotice;
  useEffect(() => {
    setFade(null);
    setKeyboardFocused(undoRef.current?.matches(':focus-visible') ?? false);
  }, [noticeKey]);
  useEffect(() => {
    if (
      !noticeKey ||
      shouldPauseNoticeTimer({
        notice: state.notice,
        hovered,
        keyboardFocused,
        phase,
        completing,
      })
    )
      return;
    const timer = setTimeout(
      () => setFade({ key: noticeKey, phase: 'leaving' }),
      NOTICE_VISIBLE_MS,
    );
    return () => clearTimeout(timer);
  }, [noticeKey, state.notice, hovered, keyboardFocused, phase, completing]);
  useEffect(() => {
    if (!noticeKey || phase !== 'leaving') return;
    const timer = setTimeout(
      () => {
        if (rootRef.current?.querySelector('.review-notice-area')?.contains(document.activeElement))
          headingRef.current?.focus();
        setFade({ key: noticeKey, phase: 'gone' });
        setHovered(false);
        dismissRef.current?.();
      },
      reducedMotion() ? 0 : NOTICE_FADE_MS,
    );
    return () => clearTimeout(timer);
  }, [noticeKey, phase]);
  const noticeClass = phase === 'leaving' ? ' review-notice--leaving' : '';
  const ready = isMenuReady(state.dishes);
  const count = state.dishes.length;

  // The button the owner just used disappears with its row (Remove) or with the notice (Undo), so
  // keyboard focus moves to the next useful control instead of being lost.
  useEffect(() => {
    if (completing) return;
    if (state.notice === 'removed' && removedId !== null) {
      lastRemoved.current = removedId;
      undoRef.current?.focus();
    } else if (state.notice === 'restored' && lastRemoved.current !== null) {
      const id = lastRemoved.current;
      lastRemoved.current = null;
      const edits = rootRef.current?.querySelectorAll<HTMLButtonElement>('[data-edit-dish-id]');
      Array.from(edits ?? [])
        .find((button) => button.dataset.editDishId === id)
        ?.focus();
    }
  }, [state.notice, removedId, completing]);

  return (
    <div className="owner-root review-root" ref={rootRef}>
      <header className="review-topbar">
        <span className="review-brand">
          <img src={ICONS.logo} alt="" width={28} height={28} />
          <span className="review-brand__name">PeekaPlate</span>
        </span>
        <span className="review-identity">
          <span className="review-identity__kind">Owner Portal</span>
          <span className="review-identity__name">{restaurantName}</span>
        </span>
      </header>

      <main className="review-card" id="owner-review">
        <div className="review-head">
          <div>
            <h1 ref={headingRef} tabIndex={-1}>
              Your dishes
            </h1>
            <p className="review-sub">
              {count} dish{count === 1 ? '' : 'es'} in your menu
            </p>
          </div>
          <Button variant="text" className="owner-button review-add" onClick={onAddDish}>
            + Add dish
          </Button>
        </div>

        <div
          className="review-notice-area"
          role="status"
          aria-live="polite"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          {state.notice === 'removed' && phase !== 'gone' && (
            <div className={`review-notice review-notice--removed${noticeClass}`}>
              <strong>Dish removed.</strong>
              <button
                type="button"
                className="review-undo"
                disabled={completing || phase === 'leaving'}
                ref={undoRef}
                onFocus={(event) =>
                  setKeyboardFocused(event.currentTarget.matches(':focus-visible'))
                }
                onBlur={() => setKeyboardFocused(false)}
                onClick={() => onUndoRemove?.()}
              >
                Undo
              </button>
            </div>
          )}
          {state.notice === 'restored' && phase !== 'gone' && (
            <div className={`review-notice review-notice--restored${noticeClass}`}>
              <strong>Dish restored.</strong>
            </div>
          )}
        </div>

        {rows.length === 0 ? (
          <p className="review-empty">No dishes yet. Add a dish to start your menu.</p>
        ) : (
          <div className="review-table-wrap">
            <table className="review-table">
              <caption className="owner-visually-hidden">
                Dishes in your menu with what is still missing
              </caption>
              <thead>
                <tr>
                  <th scope="col">Dish</th>
                  <th scope="col">Category</th>
                  <th scope="col">Price</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((dish) => {
                  const status = dishStatus(dish);
                  const editLabel = status.ready ? 'Edit' : 'Review';
                  const name = dishName(dish);
                  const exiting = !shownIds.has(dish.id);
                  return (
                    <tr
                      key={dish.id}
                      data-dish-id={dish.id}
                      className={exiting ? 'review-row--leaving' : undefined}
                    >
                      <th scope="row" className="review-dish">
                        <span className="review-dish__name">{name}</span>
                        <span className="review-dish__meta">{dishMeta(dish)}</span>
                      </th>
                      <td data-label="Category">{categoryLabel(dish)}</td>
                      <td data-label="Price">{priceLabel(dish)}</td>
                      <td>
                        <span className={`review-status review-status--${status.tone}`}>
                          {status.label}
                        </span>
                      </td>
                      <td>
                        <span className="review-actions">
                          <Button
                            variant="outline"
                            className="owner-button review-edit"
                            data-edit-dish-id={dish.id}
                            disabled={exiting}
                            aria-label={`${editLabel} ${name}`}
                            onClick={() => onEditDish(dish.id)}
                          >
                            {editLabel}
                          </Button>
                          {onRemoveDish && (
                            <button
                              type="button"
                              className="review-trash"
                              disabled={completing || exiting}
                              aria-label={`Remove ${name}`}
                              onClick={() => removeDish(dish.id)}
                            >
                              <TrashIcon />
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {completeError && (
          <p className="review-error" role="alert">
            {completeError}
          </p>
        )}

        <div className="review-footer">
          {importStatus && <div className="review-import-status">{importStatus}</div>}
          {ready ? (
            <>
              <Button variant="outline" className="owner-button" onClick={onSaveAndExit}>
                Save and Exit
              </Button>
              <Button
                variant="action"
                className="owner-button"
                disabled={completing || Boolean(verificationUnavailable)}
                title={verificationUnavailable}
                aria-busy={completing}
                onClick={onCompleteVerification}
              >
                Complete verification
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" className="owner-button" onClick={onCancel}>
                Import more dishes
              </Button>
              <Button variant="action" className="owner-button" onClick={onSaveAndExit}>
                Save and Exit
              </Button>
            </>
          )}
        </div>
      </main>
      {verified && <MenuVerifiedDialog onGoToDashboard={onGoToDashboard} />}
    </div>
  );
}
