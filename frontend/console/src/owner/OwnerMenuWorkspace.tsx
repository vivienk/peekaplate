import type {
  ExtractionReviewSessionResponse,
  RestaurantProfile,
  RestaurantSetup,
} from '@peekaplate/contracts';
import type { PortionSurface } from '@peekaplate/ui/portion-surface';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { AddMenuLink } from '../onboarding/AddMenuLink';
import { ChooseMenuSource, type MenuSource } from '../onboarding/ChooseMenuSource';
import { type RestaurantDetails as Details, EMPTY_DETAILS } from '../onboarding/details';
import { MenuProcessing } from '../onboarding/MenuProcessing';
import { menuFileKind } from '../onboarding/menu-source';
import { OnboardingLayout } from '../onboarding/OnboardingLayout';
import { RestaurantDetails } from '../onboarding/RestaurantDetails';
import { type MenuUpload, UploadMenu } from '../onboarding/UploadMenu';
import { mergeCategories } from '../owner-dashboard/category-field';
import { Btn, Icon } from '../owner-dashboard/controls';
import { MenuTable } from '../owner-dashboard/menu-presentation';
import {
  createOwnerMenuClient,
  type DishDraft,
  type MenuJob,
  newCommandId,
  newIdempotencyKey,
  OwnerMenuApiError,
  type OwnerMenuClient,
  PORTION_TIMEOUT_MS,
  sha256Hex,
} from '../owner-menu/api';
import { DishEditor } from '../owner-menu/DishEditor';
import {
  type DishForm,
  dishFromManualDraft,
  dishFromReviewItem,
  emptyManualDish,
  keepSuggestionMarkers,
  manualSaveCommand,
  reviewCorrection,
} from '../owner-menu/dishForm';
import { evidenceExcerpts } from '../owner-menu/evidence';
import {
  cancelOutcomeMessage,
  errorMessage,
  menuProcessingState,
  PROCESSING_CANCELLED,
  portionFailureMessage,
  portionProcessingFailureMessage,
} from '../owner-menu/jobs';
import { dishStatusTone, portionTone } from '../owner-menu/pillTone';
import {
  type CalibrationPhoto,
  calibrationMatchesPhoto,
  readCalibrationPhoto,
} from '../owner-menu/portionCalibration';
import { Button } from '../ui';
import { FirstDashboardContent } from './FirstDashboard';
import { type MenuSnapshot, menuSnapshot } from './menu-snapshot';
import { OwnerPublish } from './OwnerPublish';
import { draftToReviewDish } from './review/fromDishDraft';
import { ReviewDishes } from './review/MenuReview';
import { initialReview, isMenuReady } from './review/reviewDishes';
import { restaurantDetailsSavedMessage, restaurantDetailsSaver } from './workspace-api';
import { openReviewSessions, readWorkspaceBase, reviewJobIds } from './workspace-load';
import '../onboarding/onboarding.css';
import './review/review.css';
import { useHeadingFocus } from '../onboarding/useHeadingFocus';

type Active = { client: OwnerMenuClient; controller: AbortController };
const importing = (job: MenuJob) => job.status === 'queued' || job.status === 'running';
// Retries of the same result reuse the receipt. A new OCR attempt has new artifact bytes.
const reviewIdentity = (jobs: readonly MenuJob[], jobId: string) => [
  jobId,
  jobs.find((job) => job.id === jobId)?.attempt_count,
];
// Views that build forms and commands from review sessions. LT-08: only these open sessions;
// edit builds its extracted form from its own session call and waits only on the first load.
const SESSION_VIEWS: readonly string[] = ['list', 'review', 'publish'];
// Views that keep a Menu entry's review sessions; leaving them for Overview or Setup ends it.
const MENU_VIEWS: readonly string[] = [...SESSION_VIEWS, 'edit'];
const FIRST_LOAD_VIEWS: readonly string[] = ['list', 'review', 'edit', 'publish'];
type Editing = {
  draft: DishDraft | null;
  id: string;
  form: DishForm;
  saved: string;
  session?: ExtractionReviewSessionResponse;
};
type FileSelection = {
  files: File[];
  previewUrls: (string | null)[];
  groupKey: string;
  fileKeys: string[];
  groupId?: string;
};

// Dropped files may lack a MIME. Declare the UI-accepted kind without changing bytes;
// the server still verifies the actual signature and manifest hash.
function typedMenuFile(file: File): File {
  const kind = menuFileKind(file);
  if (file.type || !kind) return file;
  const type =
    kind === 'pdf' ? 'application/pdf' : /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg';
  return new File([file], file.name, { type, lastModified: file.lastModified });
}

function validDishPhoto(file: File): boolean {
  return (
    file.size > 0 && file.size <= 12_000_000 && ['image/jpeg', 'image/png'].includes(file.type)
  );
}

function SavedDishThumbnail({
  draftId,
  photoId,
  readPhoto,
  reloadVersion,
}: {
  draftId: string;
  photoId: string | null | undefined;
  readPhoto: (draftId: string, photoId: string) => Promise<Blob | null>;
  reloadVersion: number;
}) {
  const thumbnail = useRef<HTMLSpanElement>(null);
  const objectUrl = useRef<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    [],
  );
  useEffect(() => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
    setUrl(null);
    if (!photoId || !thumbnail.current) return;
    let disposed = false;
    // Read private prepared cutouts only when their menu row scrolls into view.
    const observer = new IntersectionObserver(([entry]) => {
      if (disposed || !entry?.isIntersecting) return;
      observer.disconnect();
      void readPhoto(draftId, photoId)
        .then((blob) => {
          if (disposed || !blob) return;
          objectUrl.current = URL.createObjectURL(blob);
          setUrl(objectUrl.current);
        })
        .catch(() => {});
    });
    observer.observe(thumbnail.current);
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [draftId, photoId, readPhoto, reloadVersion]);

  return (
    <span className="thumb" ref={thumbnail}>
      {url ? (
        <img
          src={url}
          alt=""
          onError={() => {
            URL.revokeObjectURL(url);
            objectUrl.current = null;
            setUrl(null);
          }}
        />
      ) : (
        <Icon n="menu" s={24} />
      )}
    </span>
  );
}

export const PORTION_POLL_INTERVAL_MS = 3_000;
export const PORTION_POLL_LIMIT_MS = PORTION_TIMEOUT_MS;

type ReopenedPortionCandidate = {
  status: string;
  acceptedAt?: string | undefined;
  updatedAt?: string | undefined;
};

function portionOrderTimestamp(record: ReopenedPortionCandidate | null | undefined): number {
  if (!record) return Number.NaN;
  const raw = record.acceptedAt ?? record.updatedAt;
  return raw ? Date.parse(raw) : Number.NaN;
}

function isTransientPortionReadError(error: unknown): boolean {
  return error instanceof OwnerMenuApiError && error.status === 503 && !error.failureReason;
}

function isGeneratedPortionNewer(
  generated: ReopenedPortionCandidate,
  alternate: ReopenedPortionCandidate | null,
): boolean {
  if (!alternate) return true;
  const generatedTs = portionOrderTimestamp(generated);
  const alternateTs = portionOrderTimestamp(alternate);
  const hasBothTimestamps = Number.isFinite(generatedTs) && Number.isFinite(alternateTs);
  return hasBothTimestamps
    ? generatedTs !== alternateTs
      ? generatedTs > alternateTs
      : generated.status === 'processing' && alternate.status !== 'processing'
    : (generated.status === 'processing' && alternate.status !== 'processing') ||
        (Number.isFinite(generatedTs) && !Number.isFinite(alternateTs));
}

function waitForReopenRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new OwnerMenuApiError(0, 'aborted'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new OwnerMenuApiError(0, 'aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function sleepAbortable(waitMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, waitMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function resolveReopenedPortionRead<T extends ReopenedPortionCandidate | null>({
  savedAlternate,
  formAlternateCleared,
  read,
  signal,
  maxRetries = 2,
  retryDelayMs = 250,
  deadline,
  limitMs = PORTION_POLL_LIMIT_MS,
  now = Date.now,
}: {
  savedAlternate: boolean;
  formAlternateCleared: boolean;
  read: (
    automaticReference: boolean,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => Promise<T>;
  signal?: AbortSignal;
  maxRetries?: number;
  retryDelayMs?: number;
  deadline?: number;
  limitMs?: number;
  now?: () => number;
}): Promise<{ first: T; automaticReference: boolean; unresolvedGenerated?: true }> {
  const effectiveDeadline = deadline ?? now() + limitMs;
  const readWithRetry = async (automaticReference: boolean): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      if (signal?.aborted) {
        throw new OwnerMenuApiError(0, 'aborted');
      }
      const remaining = effectiveDeadline - now();
      if (remaining <= 0) {
        throw new OwnerMenuApiError(0, 'timeout');
      }
      try {
        return await read(automaticReference, {
          ...(signal ? { signal } : {}),
          timeoutMs: remaining,
        });
      } catch (error) {
        if (signal?.aborted) {
          throw new OwnerMenuApiError(0, 'aborted');
        }
        if (attempt < maxRetries && isTransientPortionReadError(error)) {
          const waitRemaining = effectiveDeadline - now();
          if (waitRemaining <= 0) {
            throw error;
          }
          await waitForReopenRetry(Math.min(retryDelayMs * (attempt + 1), waitRemaining), signal);
          continue;
        }
        throw error;
      }
    }
  };
  if (savedAlternate && formAlternateCleared) {
    return { first: await readWithRetry(true), automaticReference: true };
  }
  if (savedAlternate) {
    const [generatedResult, alternateResult] = await Promise.allSettled([
      readWithRetry(true),
      readWithRetry(false),
    ]);
    if (generatedResult.status === 'rejected' && alternateResult.status === 'rejected') {
      throw alternateResult.reason;
    }
    const generated = generatedResult.status === 'fulfilled' ? generatedResult.value : null;
    const alternate = alternateResult.status === 'fulfilled' ? alternateResult.value : null;
    if (generatedResult.status === 'rejected' && !alternate) {
      throw generatedResult.reason;
    }
    if (alternateResult.status === 'rejected' && !generated) {
      throw alternateResult.reason;
    }
    if (generated && isGeneratedPortionNewer(generated, alternate)) {
      return { first: generated, automaticReference: true };
    }
    return {
      first: alternate as T,
      automaticReference: false,
      ...(generatedResult.status === 'rejected' &&
      isTransientPortionReadError(generatedResult.reason)
        ? { unresolvedGenerated: true as const }
        : {}),
    };
  }
  return { first: await readWithRetry(false), automaticReference: false };
}

export async function pollPortionReview<T extends { status: string } | null>({
  first,
  read,
  onProcessing,
  signal,
  intervalMs = PORTION_POLL_INTERVAL_MS,
  limitMs = PORTION_POLL_LIMIT_MS,
  deadline,
  now = Date.now,
}: {
  first?: T | undefined;
  read: (options: { signal: AbortSignal; timeoutMs: number }) => Promise<T>;
  onProcessing?: () => void;
  signal: AbortSignal;
  intervalMs?: number;
  limitMs?: number;
  deadline?: number;
  now?: () => number;
}): Promise<T> {
  const effectiveDeadline = deadline ?? now() + limitMs;
  let result: T;
  if (first === undefined) {
    let initial: T;
    for (;;) {
      const initialBudget = effectiveDeadline - now();
      if (signal.aborted || initialBudget <= 0) return null as T;
      try {
        initial = await read({ signal, timeoutMs: initialBudget });
        break;
      } catch (error) {
        if (signal.aborted) return null as T;
        if (
          error instanceof OwnerMenuApiError &&
          error.code === 'timeout' &&
          effectiveDeadline - now() <= 0
        ) {
          return null as T;
        }
        if (isTransientPortionReadError(error)) {
          const remaining = effectiveDeadline - now();
          if (remaining <= 0) throw error;
          await sleepAbortable(Math.min(intervalMs, remaining), signal);
          if (signal.aborted) return null as T;
          continue;
        }
        throw error;
      }
    }
    result = initial;
  } else {
    result = first;
  }
  while (result?.status === 'processing') {
    if (signal.aborted) return result;
    onProcessing?.();
    const remaining = effectiveDeadline - now();
    if (remaining <= 0) return result;
    await sleepAbortable(Math.min(intervalMs, remaining), signal);
    if (signal.aborted) return result;
    const readBudget = effectiveDeadline - now();
    if (readBudget <= 0) return result;
    try {
      result = await read({ signal, timeoutMs: readBudget });
    } catch (error) {
      if (signal.aborted) return result;
      if (
        error instanceof OwnerMenuApiError &&
        error.code === 'timeout' &&
        effectiveDeadline - now() <= 0
      ) {
        return result;
      }
      if (isTransientPortionReadError(error)) {
        continue;
      }
      throw error;
    }
  }
  return result;
}

export async function reopenAndPollPortionReview<T extends ReopenedPortionCandidate | null>({
  savedAlternate,
  formAlternateCleared,
  read,
  onResolved,
  onProcessing,
  signal,
  intervalMs = PORTION_POLL_INTERVAL_MS,
  limitMs = PORTION_POLL_LIMIT_MS,
  maxRetries = 2,
  retryDelayMs = 250,
  now = Date.now,
}: {
  savedAlternate: boolean;
  formAlternateCleared: boolean;
  read: (
    automaticReference: boolean,
    options: { signal: AbortSignal; timeoutMs: number },
  ) => Promise<T>;
  onResolved?: (result: T, automaticReference: boolean) => void | boolean | Promise<void | boolean>;
  onProcessing?: (automaticReference: boolean) => void;
  signal: AbortSignal;
  intervalMs?: number;
  limitMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  now?: () => number;
}): Promise<{ result: T; automaticReference: boolean }> {
  const deadline = now() + limitMs;
  if (!savedAlternate || formAlternateCleared) {
    const automaticReference = savedAlternate && formAlternateCleared;
    let first: T;
    try {
      const discovery = await resolveReopenedPortionRead({
        savedAlternate,
        formAlternateCleared,
        signal,
        maxRetries,
        retryDelayMs,
        deadline,
        now,
        read: (useAutomaticReference, options) =>
          read(useAutomaticReference, {
            signal,
            timeoutMs: options?.timeoutMs ?? Math.max(1, deadline - now()),
          }),
      });
      first = discovery.first;
    } catch (error) {
      if (signal.aborted) {
        throw new OwnerMenuApiError(0, 'aborted');
      }
      if (!isTransientPortionReadError(error)) {
        throw error;
      }
      let lastTransientError: unknown = error;
      let recovered: T | undefined;
      for (;;) {
        if (signal.aborted) {
          throw new OwnerMenuApiError(0, 'aborted');
        }
        const remaining = deadline - now();
        if (remaining <= 0) {
          throw lastTransientError;
        }
        await sleepAbortable(Math.min(intervalMs, remaining), signal);
        if (signal.aborted) {
          throw new OwnerMenuApiError(0, 'aborted');
        }
        const readBudget = deadline - now();
        if (readBudget <= 0) {
          throw lastTransientError;
        }
        try {
          recovered = await read(automaticReference, {
            signal,
            timeoutMs: readBudget,
          });
          break;
        } catch (pollError) {
          if (signal.aborted) {
            throw new OwnerMenuApiError(0, 'aborted');
          }
          if (
            pollError instanceof OwnerMenuApiError &&
            pollError.code === 'timeout' &&
            deadline - now() <= 0
          ) {
            throw lastTransientError;
          }
          if (isTransientPortionReadError(pollError)) {
            lastTransientError = pollError;
            continue;
          }
          throw pollError;
        }
      }
      first = recovered as T;
    }
    const primaryResult = await pollPortionReview({
      first,
      read: (pollOptions) => read(automaticReference, pollOptions),
      onProcessing: () => onProcessing?.(automaticReference),
      signal,
      intervalMs,
      deadline,
      now,
    });
    await onResolved?.(primaryResult, automaticReference);
    return { result: primaryResult, automaticReference };
  }
  // Start both the saved-alternate read and the generated read independently under one
  // shared 340-second deadline so a slow or 503-retrying generated GET never delays
  // displaying the saved alternate.
  const alternateController = new AbortController();
  const generatedController = new AbortController();
  const abortBoth = () => {
    alternateController.abort();
    generatedController.abort();
  };
  if (signal.aborted) {
    abortBoth();
    throw new OwnerMenuApiError(0, 'aborted');
  }
  signal.addEventListener('abort', abortBoth, { once: true });

  const readWithRetry = async (
    automaticReference: boolean,
    laneSignal: AbortSignal,
  ): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      if (laneSignal.aborted) {
        throw new OwnerMenuApiError(0, 'aborted');
      }
      const remaining = deadline - now();
      if (remaining <= 0) {
        throw new OwnerMenuApiError(0, 'timeout');
      }
      try {
        return await read(automaticReference, {
          signal: laneSignal,
          timeoutMs: remaining,
        });
      } catch (error) {
        if (laneSignal.aborted) {
          throw new OwnerMenuApiError(0, 'aborted');
        }
        if (attempt < maxRetries && isTransientPortionReadError(error)) {
          const waitRemaining = deadline - now();
          if (waitRemaining <= 0) {
            throw error;
          }
          await waitForReopenRetry(
            Math.min(retryDelayMs * (attempt + 1), waitRemaining),
            laneSignal,
          );
          continue;
        }
        throw error;
      }
    }
  };

  let latestAlternate: T | null = null;
  let alternateInitialSettled = false;
  let alternateApplying = false;
  let alternateInitialError: unknown;
  let hasAlternateInitialError = false;
  let alternateError: unknown;
  let hasAlternateError = false;
  let resolveAlternateInitial!: () => void;
  const alternateInitialReady = new Promise<void>((resolve) => {
    resolveAlternateInitial = resolve;
  });

  let latestGenerated: T | null = null;
  const currentGenerated = (): ReopenedPortionCandidate | null => latestGenerated;
  const currentAlternate = (): ReopenedPortionCandidate | null => latestAlternate;
  let generatedEmitted = false;
  let generatedApplied = false;
  let promotedGenerated = false;
  let alternateSupersededGenerated = false;
  let alternateApplied = false;
  let alternateApplyPromise: Promise<void> | null = null;
  let generatedInitialError: unknown;
  let hasGeneratedInitialError = false;
  let generatedOnResolvedError: unknown;
  let hasGeneratedOnResolvedError = false;
  let lastEmittedState:
    | { kind: 'processing'; automaticReference: boolean }
    | { kind: 'resolved'; automaticReference: boolean; result: T }
    | null = null;
  const emitProcessing = (automaticReference: boolean) => {
    lastEmittedState = { kind: 'processing', automaticReference };
    onProcessing?.(automaticReference);
  };
  const recordResolved = (
    result: T,
    automaticReference: boolean,
    applied: void | boolean,
  ): boolean => {
    if (applied === false) {
      return false;
    }
    lastEmittedState = { kind: 'resolved', automaticReference, result };
    if (!automaticReference) {
      alternateApplied = (result as ReopenedPortionCandidate | null)?.status === 'needs_review';
    } else {
      alternateApplied = false;
    }
    return true;
  };
  const emitResolved = async (result: T, automaticReference: boolean): Promise<boolean> => {
    const applied = await onResolved?.(result, automaticReference);
    return recordResolved(result, automaticReference, applied);
  };
  const tryEmitGenerated = async (result: T): Promise<boolean> => {
    try {
      generatedEmitted = true;
      const applied = await emitResolved(result, true);
      if (applied) {
        generatedApplied = true;
        return true;
      }
      return false;
    } catch (error) {
      if (!alternateSupersededGenerated && !signal.aborted) {
        hasGeneratedOnResolvedError = true;
        generatedOnResolvedError = error;
      }
      return false;
    }
  };
  const hasAppliedAlternate = () =>
    alternateApplied ||
    (lastEmittedState?.kind === 'resolved' &&
      lastEmittedState.automaticReference === false &&
      (lastEmittedState.result as ReopenedPortionCandidate | null)?.status === 'needs_review');
  const ensureAlternateResolved = async (): Promise<boolean> => {
    if (signal.aborted || latestAlternate === null) return false;
    if (
      lastEmittedState?.kind === 'resolved' &&
      lastEmittedState.automaticReference === false &&
      lastEmittedState.result === latestAlternate
    ) {
      return true;
    }
    return await emitResolved(latestAlternate as T, false);
  };

  const alternateLane = (async () => {
    let firstAlt: T;
    try {
      firstAlt = await readWithRetry(false, alternateController.signal);
    } catch (error) {
      if (!promotedGenerated && !signal.aborted && !alternateController.signal.aborted) {
        hasAlternateInitialError = true;
        alternateInitialError = error;
      }
      alternateInitialSettled = true;
      resolveAlternateInitial();
      return;
    }
    latestAlternate = firstAlt;
    alternateInitialSettled = true;
    resolveAlternateInitial();

    if (promotedGenerated || signal.aborted || alternateController.signal.aborted) {
      return;
    }
    if (!firstAlt) {
      return;
    }
    // If generated already resolved faster with a newer/preferred terminal result, never overwrite it.
    // When generated is still processing, let a ready saved alternate render during polling.
    const generatedSnapshot = currentGenerated();
    if (generatedSnapshot && isGeneratedPortionNewer(generatedSnapshot, firstAlt)) {
      if (generatedSnapshot.status !== 'processing') {
        promotedGenerated = true;
        alternateController.abort();
        return;
      }
      if (firstAlt.status !== 'needs_review') {
        return;
      }
    }
    if (generatedSnapshot && !isGeneratedPortionNewer(generatedSnapshot, firstAlt)) {
      alternateSupersededGenerated = true;
      generatedController.abort();
    }
    try {
      const alternateResult =
        firstAlt.status === 'processing'
          ? await pollPortionReview({
              first: firstAlt,
              read: (pollOptions) => read(false, pollOptions),
              onProcessing: () => {
                if (!promotedGenerated && !signal.aborted && !alternateController.signal.aborted) {
                  emitProcessing(false);
                }
              },
              signal: alternateController.signal,
              intervalMs,
              deadline,
              now,
            })
          : firstAlt;
      latestAlternate = alternateResult;
      const postPollGenerated = currentGenerated();
      if (
        !promotedGenerated &&
        !signal.aborted &&
        !alternateController.signal.aborted &&
        (!postPollGenerated ||
          (postPollGenerated.status === 'processing' &&
            alternateResult?.status === 'needs_review') ||
          !isGeneratedPortionNewer(postPollGenerated, alternateResult))
      ) {
        const outcome = onResolved?.(alternateResult, false);
        if (outcome && typeof (outcome as PromiseLike<void | boolean>).then === 'function') {
          alternateApplying = true;
          let resolveAlternateApply!: () => void;
          const applyPromise = new Promise<void>((resolve) => {
            resolveAlternateApply = resolve;
          });
          if (alternateResult?.status === 'needs_review') {
            alternateApplyPromise = applyPromise;
          }
          try {
            recordResolved(alternateResult, false, await outcome);
          } catch (error) {
            if (!promotedGenerated && !signal.aborted && !alternateController.signal.aborted) {
              hasAlternateError = true;
              alternateError = error;
            }
          } finally {
            alternateApplying = false;
            if (alternateApplyPromise === applyPromise) {
              alternateApplyPromise = null;
            }
            resolveAlternateApply();
          }
        } else {
          recordResolved(alternateResult, false, outcome as void | boolean);
        }
      }
    } catch (error) {
      if (!promotedGenerated && !signal.aborted && !alternateController.signal.aborted) {
        hasAlternateError = true;
        alternateError = error;
      }
    }
  })();

  const generatedLane = (async (): Promise<T | null> => {
    let generated: T | null = null;
    let fromContinuation = false;
    try {
      generated = await readWithRetry(true, generatedController.signal);
    } catch (error) {
      if (signal.aborted || generatedController.signal.aborted) return null;
      if (isTransientPortionReadError(error)) {
        // Keep retrying generated status within the shared deadline independently of
        // whether saved-alternate preview metadata exists or returned 404.
        fromContinuation = true;
        let lastTransientError: unknown = error;
        for (;;) {
          if (signal.aborted || generatedController.signal.aborted) return null;
          const remaining = deadline - now();
          if (remaining <= 0) {
            hasGeneratedInitialError = true;
            generatedInitialError = lastTransientError;
            return null;
          }
          await sleepAbortable(Math.min(intervalMs, remaining), generatedController.signal);
          if (signal.aborted || generatedController.signal.aborted) return null;
          const readBudget = deadline - now();
          if (readBudget <= 0) {
            hasGeneratedInitialError = true;
            generatedInitialError = lastTransientError;
            return null;
          }
          try {
            generated = await read(true, {
              signal: generatedController.signal,
              timeoutMs: readBudget,
            });
            break;
          } catch (pollError) {
            if (signal.aborted || generatedController.signal.aborted) return null;
            if (
              pollError instanceof OwnerMenuApiError &&
              pollError.code === 'timeout' &&
              deadline - now() <= 0
            ) {
              hasGeneratedInitialError = true;
              generatedInitialError = lastTransientError;
              return null;
            }
            if (isTransientPortionReadError(pollError)) {
              lastTransientError = pollError;
              continue;
            }
            hasGeneratedInitialError = true;
            generatedInitialError = pollError;
            return null;
          }
        }
      } else {
        hasGeneratedInitialError = true;
        generatedInitialError = error;
        return null;
      }
    }

    if (signal.aborted || generatedController.signal.aborted || !generated) {
      return null;
    }
    if (alternateInitialSettled && !isGeneratedPortionNewer(generated, latestAlternate)) {
      return null;
    }

    latestGenerated = generated;
    if (generated.status === 'processing') {
      const alternateSnapshot = currentAlternate();
      if (
        alternateInitialSettled &&
        alternateSnapshot &&
        alternateSnapshot.status !== 'needs_review' &&
        !fromContinuation
      ) {
        promotedGenerated = true;
        alternateController.abort();
      }
      let finalGenerated: T;
      try {
        finalGenerated = await pollPortionReview({
          first: generated,
          read: (pollOptions) => read(true, pollOptions),
          onProcessing: () => {
            if (
              !(fromContinuation && hasAppliedAlternate()) &&
              !alternateSupersededGenerated &&
              !alternateApplying &&
              !signal.aborted &&
              !generatedController.signal.aborted
            ) {
              emitProcessing(true);
            }
          },
          signal: generatedController.signal,
          intervalMs,
          deadline,
          now,
        });
      } catch (error) {
        if (fromContinuation && hasAppliedAlternate()) return null;
        if (
          !alternateSupersededGenerated &&
          !signal.aborted &&
          !generatedController.signal.aborted
        ) {
          hasGeneratedInitialError = true;
          generatedInitialError = error;
        }
        return null;
      }
      if (signal.aborted || generatedController.signal.aborted || alternateSupersededGenerated) {
        return null;
      }
      if (!finalGenerated) {
        return null;
      }
      // Allow an already-started alternate asset load to settle under its own timeout
      // before falling back to generated processing/unavailable or applying generated assets.
      if (
        (finalGenerated.status === 'processing' || finalGenerated.status === 'needs_review') &&
        alternateApplyPromise
      ) {
        await alternateApplyPromise;
        if (signal.aborted || generatedController.signal.aborted || alternateSupersededGenerated) {
          return null;
        }
      }
      if (finalGenerated.status === 'processing' && !hasAlternateError && hasAppliedAlternate()) {
        return null;
      }
      if (fromContinuation && !isGeneratedPortionNewer(finalGenerated, latestAlternate)) {
        return null;
      }
      if (
        alternateInitialSettled &&
        latestAlternate &&
        !isGeneratedPortionNewer(finalGenerated, latestAlternate)
      ) {
        return null;
      }
      latestGenerated = finalGenerated;
      if (
        alternateInitialSettled &&
        (finalGenerated.status !== 'needs_review' || currentAlternate()?.status !== 'needs_review')
      ) {
        promotedGenerated = true;
        alternateController.abort();
      }
      const applied = await tryEmitGenerated(finalGenerated);
      if (applied && alternateInitialSettled) {
        promotedGenerated = true;
        alternateController.abort();
      }
      return finalGenerated;
    }

    if (generated.status === 'needs_review' && alternateApplyPromise) {
      await alternateApplyPromise;
      if (signal.aborted || generatedController.signal.aborted || alternateSupersededGenerated) {
        return null;
      }
    }
    if (
      alternateInitialSettled &&
      (generated.status !== 'needs_review' || currentAlternate()?.status !== 'needs_review')
    ) {
      promotedGenerated = true;
      alternateController.abort();
    }
    const applied = await tryEmitGenerated(generated);
    if (applied && alternateInitialSettled) {
      promotedGenerated = true;
      alternateController.abort();
    }
    return generated;
  })();

  try {
    const finalGenerated = await generatedLane;
    if (finalGenerated && !alternateSupersededGenerated && !signal.aborted) {
      if (!alternateInitialSettled) {
        await alternateInitialReady;
        if (
          !signal.aborted &&
          latestAlternate &&
          !isGeneratedPortionNewer(finalGenerated, latestAlternate)
        ) {
          await alternateLane;
          if (hasAlternateError && !signal.aborted) throw alternateError;
          await ensureAlternateResolved();
          return { result: latestAlternate as T, automaticReference: false };
        }
      }
      promotedGenerated = true;
      alternateController.abort();
      await alternateLane;
      const fallbackAlternate = () =>
        finalGenerated.status === 'needs_review' &&
        !hasAlternateError &&
        (latestAlternate as ReopenedPortionCandidate | null)?.status === 'needs_review'
          ? (latestAlternate as T)
          : null;
      const tryFallbackToAlternate = async (): Promise<T | null> => {
        const kept = fallbackAlternate();
        if (kept === null || signal.aborted) return null;
        try {
          const applied = await ensureAlternateResolved();
          return applied ? kept : null;
        } catch {
          return null;
        }
      };
      if (hasGeneratedOnResolvedError && !signal.aborted) {
        const kept = await tryFallbackToAlternate();
        if (kept !== null) {
          return { result: kept, automaticReference: false };
        }
        throw generatedOnResolvedError;
      }
      if (!generatedEmitted && !signal.aborted) {
        const applied = await tryEmitGenerated(finalGenerated);
        if (!applied && hasGeneratedOnResolvedError && !signal.aborted) {
          const kept = await tryFallbackToAlternate();
          if (kept !== null) {
            return { result: kept, automaticReference: false };
          }
          throw generatedOnResolvedError;
        }
      }
      if (!generatedApplied && !signal.aborted) {
        const kept = await tryFallbackToAlternate();
        if (kept !== null) {
          return { result: kept, automaticReference: false };
        }
      }
      return { result: finalGenerated, automaticReference: true };
    }
    await alternateLane;
    if (signal.aborted) {
      if (latestAlternate !== null) {
        return { result: latestAlternate as T, automaticReference: false };
      }
      if (latestGenerated !== null) {
        return { result: latestGenerated as T, automaticReference: true };
      }
      throw new OwnerMenuApiError(0, 'aborted');
    }
    if (hasAlternateError) {
      throw alternateError;
    }
    if (latestAlternate !== null) {
      await ensureAlternateResolved();
      return { result: latestAlternate as T, automaticReference: false };
    }
    if (hasAlternateInitialError && hasGeneratedInitialError) {
      throw alternateInitialError;
    }
    if (hasGeneratedInitialError) {
      throw generatedInitialError;
    }
    if (hasAlternateInitialError) {
      throw alternateInitialError;
    }
    await emitResolved(null as T, false);
    return { result: null as T, automaticReference: false };
  } finally {
    abortBoth();
    signal.removeEventListener('abort', abortBoth);
  }
}

export function applyPortionApprovalResult<
  T extends {
    status: string;
    reviewToken?: string | undefined;
    automaticReference?: boolean | undefined;
    approved?: boolean | undefined;
  },
>(
  previous: T | undefined,
  approvedReviewToken: string,
  approvedAutomaticReference: boolean | undefined,
  conflictMessage?: string,
): T | { status: 'unavailable'; message: string } | undefined {
  if (
    previous?.status === 'needs_review' &&
    previous.reviewToken === approvedReviewToken &&
    previous.automaticReference === approvedAutomaticReference
  ) {
    if (conflictMessage) return { status: 'unavailable', message: conflictMessage };
    return { ...previous, approved: true };
  }
  return previous;
}

export function createPortionReviewApplier<
  TResult extends {
    status: 'processing' | 'needs_review' | 'failed';
    approved: boolean;
    hasRelief?: boolean;
    reviewToken?: string | undefined;
    failureReason?: Parameters<typeof portionProcessingFailureMessage>[0];
  } | null,
>({
  signal,
  isCurrent,
  readImage,
  readSurface,
  setPortionReview,
  onAutomaticReferenceChange,
  onOperationLoad,
  createObjectURL = (blob: Blob) => URL.createObjectURL(blob),
  revokeObjectURL = (url: string) => URL.revokeObjectURL(url),
}: {
  signal: AbortSignal;
  isCurrent: () => boolean;
  readImage: (
    reviewToken: string,
    automaticReference: boolean,
    options: { signal: AbortSignal },
  ) => Promise<Blob>;
  readSurface: (
    reviewToken: string,
    automaticReference: boolean,
    options: { signal: AbortSignal },
  ) => Promise<PortionSurface>;
  setPortionReview: (
    next:
      | {
          status: 'unavailable' | 'processing' | 'needs_review' | 'failed';
          previewUrl?: string;
          surface?: PortionSurface;
          message?: string;
          approved?: boolean;
          reviewToken?: string;
          automaticReference?: boolean;
        }
      | undefined,
  ) => void;
  onAutomaticReferenceChange?: (automaticReference: boolean) => void;
  onOperationLoad?: () => void;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
}) {
  let latestApplyId = 0;
  let waitingApplyId = 0;
  let previewUrl: string | null = null;
  let activeFetchController: AbortController | null = null;
  let activeAlternateApply: Promise<void> | null = null;
  let appliedState: {
    status: 'needs_review';
    automaticReference: boolean;
    reviewToken: string;
    approved: boolean;
    hasRelief: boolean;
  } | null = null;

  const cancelActiveFetch = () => {
    activeFetchController?.abort();
    activeFetchController = null;
  };

  const hasVisibleAlternate = () =>
    appliedState?.status === 'needs_review' && !appliedState.automaticReference;

  const onProcessing = (useAutomaticReference: boolean) => {
    if (signal.aborted || !isCurrent()) return;
    if (useAutomaticReference && hasVisibleAlternate()) {
      return;
    }
    waitingApplyId += 1;
    latestApplyId += 1;
    cancelActiveFetch();
    appliedState = null;
    onAutomaticReferenceChange?.(useAutomaticReference);
    setPortionReview({
      status: 'processing',
      automaticReference: useAutomaticReference,
    });
  };

  const apply = async (result: TResult, useAutomaticReference: boolean): Promise<boolean> => {
    if (signal.aborted || !isCurrent()) return false;
    if (
      useAutomaticReference &&
      activeAlternateApply &&
      (result?.status === 'needs_review' || result?.status === 'processing')
    ) {
      const waitId = ++waitingApplyId;
      await activeAlternateApply;
      if (signal.aborted || !isCurrent() || waitId !== waitingApplyId) {
        return false;
      }
    }
    waitingApplyId += 1;
    const applyId = ++latestApplyId;
    cancelActiveFetch();
    const keepVisibleAlternate = () => useAutomaticReference && hasVisibleAlternate();
    if (!result) {
      appliedState = null;
      onAutomaticReferenceChange?.(useAutomaticReference);
      setPortionReview(undefined);
      return true;
    }
    onOperationLoad?.();
    if (result.status === 'processing') {
      if (keepVisibleAlternate()) return false;
      appliedState = null;
      onAutomaticReferenceChange?.(useAutomaticReference);
      setPortionReview({
        status: 'unavailable',
        automaticReference: useAutomaticReference,
        message:
          '2.5D generation is still running. Reopen this dish in a few minutes to see the preview.',
      });
      return true;
    }
    if (result.status === 'failed') {
      appliedState = null;
      onAutomaticReferenceChange?.(useAutomaticReference);
      setPortionReview({
        status: 'failed',
        automaticReference: useAutomaticReference,
        message: portionProcessingFailureMessage(result.failureReason),
      });
      return true;
    }
    if (!result.reviewToken) {
      if (keepVisibleAlternate()) return false;
      throw new Error('portion_review_unavailable');
    }
    if (
      previewUrl !== null &&
      appliedState?.status === 'needs_review' &&
      appliedState.automaticReference === useAutomaticReference &&
      appliedState.reviewToken === result.reviewToken &&
      appliedState.approved === Boolean(result.approved) &&
      appliedState.hasRelief === Boolean(result.hasRelief)
    ) {
      return true;
    }
    const fetchController = new AbortController();
    activeFetchController = fetchController;
    const onParentAbort = () => fetchController.abort();
    signal.addEventListener('abort', onParentAbort, { once: true });
    const fetchSignal = fetchController.signal;
    let resolveAlternateApply = () => {};
    let ownAlternateApply: Promise<void> | null = null;
    if (!useAutomaticReference) {
      ownAlternateApply = new Promise<void>((resolve) => {
        resolveAlternateApply = resolve;
      });
      activeAlternateApply = ownAlternateApply;
    }
    try {
      if (signal.aborted || fetchSignal.aborted || !isCurrent() || applyId !== latestApplyId) {
        return false;
      }
      const blob = await readImage(result.reviewToken, useAutomaticReference, {
        signal: fetchSignal,
      });
      if (signal.aborted || fetchSignal.aborted || !isCurrent() || applyId !== latestApplyId) {
        return false;
      }
      const surface = result.hasRelief
        ? await readSurface(result.reviewToken, useAutomaticReference, {
            signal: fetchSignal,
          })
        : undefined;
      if (signal.aborted || fetchSignal.aborted || !isCurrent() || applyId !== latestApplyId) {
        return false;
      }
      const nextPreviewUrl = createObjectURL(blob);
      if (previewUrl) revokeObjectURL(previewUrl);
      previewUrl = nextPreviewUrl;
      appliedState = {
        status: 'needs_review',
        automaticReference: useAutomaticReference,
        reviewToken: result.reviewToken,
        approved: Boolean(result.approved),
        hasRelief: Boolean(result.hasRelief),
      };
      onAutomaticReferenceChange?.(useAutomaticReference);
      setPortionReview({
        status: 'needs_review',
        previewUrl: nextPreviewUrl,
        ...(surface ? { surface } : {}),
        approved: result.approved,
        reviewToken: result.reviewToken,
        automaticReference: useAutomaticReference,
      });
      return true;
    } catch (error) {
      if (signal.aborted || fetchSignal.aborted || applyId !== latestApplyId || !isCurrent()) {
        return false;
      }
      if (keepVisibleAlternate()) {
        return false;
      }
      throw error;
    } finally {
      signal.removeEventListener('abort', onParentAbort);
      if (activeFetchController === fetchController) {
        activeFetchController = null;
      }
      if (ownAlternateApply && activeAlternateApply === ownAlternateApply) {
        activeAlternateApply = null;
      }
      resolveAlternateApply();
    }
  };

  const dispose = () => {
    waitingApplyId += 1;
    latestApplyId += 1;
    cancelActiveFetch();
    appliedState = null;
    if (previewUrl) {
      revokeObjectURL(previewUrl);
      previewUrl = null;
    }
  };

  return { apply, onProcessing, dispose };
}

export function approvePortionErrorMessage(reason: unknown): string | null {
  if (!(reason instanceof OwnerMenuApiError) || reason.status !== 409) return null;
  switch (reason.code) {
    case 'stale_portion_review':
      return 'This preview changed. Reopen the dish to see the latest one.';
    case 'surface_review_required':
      return 'Check the depth surface, then approve.';
    case 'portion_not_ready':
      return 'The preview is not ready yet.';
    default:
      return null;
  }
}

export function OwnerMenuWorkspace({
  active = true,
  apiBase,
  actorId,
  venueId,
  addedCategories,
  onAddCategory,
  restaurantName,
  canPublish,
  section,
  navigation,
  detailsRequested = false,
  offerInitialDetails = false,
  firstProfileStatus,
  getAccessToken,
  onAccessFailure,
  onDirtyChange,
  renderShell,
  accountActions,
  onSetupChange,
  onMenuChange,
  dishAssistanceEnabled = false,
}: {
  active?: boolean;
  apiBase: string;
  actorId: string;
  venueId: string;
  addedCategories: readonly string[];
  onAddCategory: (category: string) => void;
  restaurantName: string;
  canPublish: boolean;
  section: 'overview' | 'menu';
  navigation: number;
  detailsRequested?: boolean;
  offerInitialDetails?: boolean;
  firstProfileStatus?: RestaurantProfile['status'] | undefined;
  getAccessToken: () => Promise<string | null>;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
  onDirtyChange: (dirty: boolean) => void;
  renderShell: (content: ReactNode) => ReactNode;
  accountActions: ReactNode;
  onSetupChange?: (setup: RestaurantSetup | null) => void;
  onMenuChange?: (menu: MenuSnapshot | null) => void;
  dishAssistanceEnabled?: boolean;
}) {
  const runtime = useRef<Active | null>(null);
  const running = useRef(false);
  const commands = useRef(new Map<string, string>());
  const selection = useRef<FileSelection | null>(null);
  const clearSelection = useCallback(() => {
    for (const url of selection.current?.previewUrls ?? []) if (url) URL.revokeObjectURL(url);
    selection.current = null;
  }, []);
  const readGeneration = useRef(0);
  const commandGeneration = useRef<number | null>(null);
  const urlAttempt = useRef<{ url: string; key: string } | null>(null);
  const photoAttempt = useRef<{ file: File; key: string } | null>(null);
  const photoPicker = useRef<HTMLInputElement>(null);
  const [jobs, setJobs] = useState<MenuJob[]>([]);
  const [drafts, setDrafts] = useState<DishDraft[]>([]);
  const [thumbnailReload, setThumbnailReload] = useState(0);
  const [reviews, setReviews] = useState<Record<string, ExtractionReviewSessionResponse>>({});
  const [reviewUnavailable, setReviewUnavailable] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // True from the first paint until the first review sessions arrive (OL-1).
  const [reviewsPending, setReviewsPending] = useState(false);
  // LT-08: review sessions are opened only for the Menu views; Overview and Setup use the saved
  // corrections returned with the drafts. False until sessions match the latest drafts.
  const [reviewsReady, setReviewsReady] = useState(false);
  const reviewsReadyRef = useRef(reviewsReady);
  reviewsReadyRef.current = reviewsReady;
  // One session batch per drafts generation and Menu entry: load() and the Menu effect share it.
  const sessionsOpening = useRef<{ generation: number; entry: number } | null>(null);
  // Bumped when the owner leaves the Menu views. Queued session POSTs stop and late responses
  // from the old entry are ignored, so they cannot publish a Menu snapshot over Overview.
  const menuEntry = useRef(0);
  const baseLoaded = useRef(false);
  const committedDrafts = useRef<{
    generation: number;
    drafts: DishDraft[];
    jobs: MenuJob[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(
    firstProfileStatus ? restaurantDetailsSavedMessage(firstProfileStatus) : '',
  );
  const [view, setRawView] = useState<
    | 'overview'
    | 'details'
    | 'sources'
    | 'url'
    | 'photo'
    | 'pdf'
    | 'list'
    | 'review'
    | 'edit'
    | 'processing'
    | 'publish'
  >(
    detailsRequested
      ? 'details'
      : firstProfileStatus
        ? 'sources'
        : section === 'menu'
          ? 'list'
          : 'overview',
  );
  const viewRef = useRef(view);
  viewRef.current = view;
  useHeadingFocus(firstProfileStatus && !loaded ? 'loading' : view);
  const viewGeneration = useRef(0);
  const setView = useCallback((next: typeof view) => {
    viewGeneration.current++;
    setRawView(next);
  }, []);
  const [processingIds, setProcessingIds] = useState<string[]>([]);
  const [cancelling, setCancelling] = useState(false);
  const [uploads, setUploads] = useState<MenuUpload[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const latestEditing = useRef(editing);
  latestEditing.current = editing;
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [calibrationPhoto, setCalibrationPhoto] = useState<
    (CalibrationPhoto & { draftId: string }) | undefined
  >(undefined);
  const [calibrationPhotoUnavailable, setCalibrationPhotoUnavailable] = useState(false);
  const [portionReview, setPortionReview] = useState<
    | {
        status: 'uploading' | 'loading' | 'unavailable' | 'processing' | 'needs_review' | 'failed';
        previewUrl?: string;
        surface?: PortionSurface;
        message?: string;
        approved?: boolean;
        reviewToken?: string;
        automaticReference?: boolean;
      }
    | undefined
  >(undefined);
  const [portionReadAttempt, setPortionReadAttempt] = useState(0);
  const autoProcessedPhoto = useRef<File | null>(null);
  const [portionRequest, setPortionRequest] = useState<{
    draftId: string;
    photoId: string;
    editorGeneration: number;
  } | null>(null);
  // The dish form (S09) returns to where it was opened: S10 review or S06 source choice
  // (Rania, #213 review). null = opened from the Menu list, which it returns to.
  const [editBack, setEditBack] = useState<'review' | 'sources' | null>(null);
  // S05 opened with Back from S06 stays in onboarding: Save continues to S06 (Rania, #213).
  const [detailsFromSources, setDetailsFromSources] = useState(false);
  // S8: "Complete verification" shows the Menu verified pop-up; Go to dashboard leaves it.
  const [verified, setVerified] = useState(false);
  const [removed, setRemoved] = useState<{
    /** The saved removed row; null while the removal is still on its way to the server. */
    draft: DishDraft | null;
    dish: ReturnType<typeof draftToReviewDish>;
    index: number;
    /** The Remove click that showed this notice. */
    operation: number;
  } | null>(null);
  // S10 Remove and Undo show at once (Sai, Dec 21): a dish is hidden (false) or shown (true) here
  // until the server answers. The commands run one at a time in click order, without blocking
  // other clicks; the last saved row for each dish supplies the next command's versions.
  const [pendingShown, setPendingShown] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const removalQueue = useRef<Promise<void>>(Promise.resolve());
  const removalsPending = useRef(0);
  const removalRows = useRef(new Map<string, DishDraft | null>());
  const removalConfirmation = useRef(0);
  const [confirmationFailed, setConfirmationFailed] = useState(false);
  // Each Remove/Undo click gets an operation number; only a dish's latest one settles its display
  // and notice, so an older response cannot clear a newer click.
  const operations = useRef(0);
  const latestOperation = useRef(new Map<string, number>());
  // True from the first queued Remove/Undo until the confirmed rows are read after the queue
  // drains. Complete verification waits for it.
  const [mutating, setMutating] = useState(false);
  const [dishRestored, setDishRestored] = useState(false);
  useEffect(() => {
    if (view === 'review') return;
    if (removed) setRemoved(null);
    if (dishRestored) setDishRestored(false);
  }, [view, removed, dishRestored]);
  const [details, setDetails] = useState<Details | null>(null);
  const [detailsDirty, setDetailsDirty] = useState(false);
  const [profile, setProfile] = useState<RestaurantProfile | null>(null);
  const [setup, setSetup] = useState<RestaurantSetup | null>(null);
  const [profileUnavailable, setProfileUnavailable] = useState(false);
  const [saveDetails] = useState(restaurantDetailsSaver);
  const initialDetails = useRef(offerInitialDetails && !firstProfileStatus && !detailsRequested);
  const initialNavigation = useRef(navigation);
  const [detailsPhotoUrl, setDetailsPhotoUrl] = useState<string | null>(null);
  // S9: dishes the owner reviewed in this session, and the state of the "I have reviewed" checkbox.
  const [reviewedIds, setReviewedIds] = useState<ReadonlySet<string>>(new Set());
  const [reviewChecked, setReviewChecked] = useState(false);
  const [licenseChecked, setLicenseChecked] = useState(false);
  const shownName = details?.name || restaurantName;

  const current = useCallback(
    (active: Active) => runtime.current === active && !active.controller.signal.aborted,
    [],
  );
  const readRowPhoto = useCallback(
    async (draftId: string, photoId: string) => {
      const active = runtime.current;
      if (!active) return null;
      // Read the saved three-quarter composition; never generate or approve on a list read.
      try {
        const portion = await active.client.readDraftPortion(venueId, draftId, photoId);
        if (!current(active)) return null;
        if (portion?.status === 'needs_review' && portion.reviewToken) {
          const image = await active.client.readDraftPortionImage(
            venueId,
            draftId,
            photoId,
            portion.reviewToken,
          );
          const url = URL.createObjectURL(image);
          try {
            const preview = new Image();
            preview.src = url;
            await preview.decode();
            return current(active) ? image : null;
          } finally {
            URL.revokeObjectURL(url);
          }
        }
      } catch (error) {
        if (!current(active)) return null;
        // Access denial must not start another private read. Missing/corrupt previews may
        // still use the original captured photo, as the dish editor and diner do.
        if (error instanceof OwnerMenuApiError && (error.status === 401 || error.status === 403))
          throw error;
      }
      const blob = await active.client.readDraftPhoto(venueId, draftId, photoId);
      return current(active) ? blob : null;
    },
    [venueId, current],
  );
  const command = useCallback((kind: string, value: unknown) => {
    const key = JSON.stringify([kind, value]);
    let id = commands.current.get(key);
    if (!id) {
      id = newCommandId();
      commands.current.set(key, id);
    }
    return id;
  }, []);
  const failure = useCallback(
    (reason: unknown) => {
      if (reason instanceof OwnerMenuApiError && reason.code === 'aborted') return;
      onMenuChange?.(null);
      if (reason instanceof OwnerMenuApiError && (reason.status === 401 || reason.status === 403)) {
        setDrafts([]);
        setReviews({});
        setReviewsReady(false);
        setVerified(false);
        setJobs([]);
        setEditing(null);
        setLoaded(false);
        setReviewsPending(false);
        baseLoaded.current = false;
        setProfile(null);
        setDetails(null);
        setSetup(null);
        onSetupChange?.(null);
        onAccessFailure(reason.status === 401 ? 'signed_out' : 'denied');
      } else
        setError(
          reason instanceof OwnerMenuApiError
            ? reason.code === 'review_not_ready' || reason.code === 'extraction_conflict'
              ? 'This import has no matching review yet. Reload saved work to check again.'
              : reason.status === 409
                ? 'Saved data changed. Your edits are still here but have not been saved. Keep this tab open while you compare with the latest saved dish in another tab.'
                : errorMessage(reason.code)
            : 'We could not complete that request. Try again.',
        );
    },
    [onAccessFailure, onSetupChange, onMenuChange],
  );
  const load = useCallback(
    async (active: Active) => {
      const generation = ++readGeneration.current;
      const fresh = () => current(active) && generation === readGeneration.current;
      // OL-1: profile/setup load alongside jobs -> drafts (#207 order kept), and review sessions
      // open concurrently afterwards instead of one POST at a time.
      const base = await readWorkspaceBase(active.client, venueId);
      if (!fresh()) return;
      const { metadata, jobs: nextJobs, drafts: nextDrafts } = base;
      const sessions = reviewJobIds(nextDrafts, nextJobs);
      const jobsActive = nextJobs.some(importing);
      // A reload while editing keeps sessions that are already open fresh.
      const wantReviews =
        SESSION_VIEWS.includes(viewRef.current) ||
        (viewRef.current === 'edit' && reviewsReadyRef.current);
      const commitBase = () => {
        if (metadata) {
          setProfile(metadata[0]);
          const fields = metadata[0]?.fields;
          setDetails(
            fields
              ? {
                  name: fields.name,
                  city: fields.city,
                  street: fields.street,
                  line2: fields.line2,
                  phone: fields.phone,
                  email: fields.email,
                }
              : null,
          );
        }
        setProfileUnavailable(!metadata);
        setSetup(metadata?.[1] ?? null);
        onSetupChange?.(metadata?.[1] ?? null);
        // Publish the rows and their identity together for Menu entry effects.
        committedDrafts.current = { generation, drafts: nextDrafts, jobs: nextJobs };
        setJobs(nextJobs);
        if (jobsActive) setVerified(false);
        setDrafts(nextDrafts);
        if (initialDetails.current) {
          initialDetails.current = false;
          const saved = metadata?.[1];
          if (
            !metadata?.[0] &&
            saved?.detailsStatus === 'missing' &&
            !saved.menuAdded &&
            !saved.published &&
            !nextJobs.length
          )
            setView('details');
        }
      };
      const commitWithoutSessions = () => {
        // Overview, Setup and the source views open no review session (LT-08). Saved corrections
        // come with the drafts; the verification gate still counts jobs it cannot review.
        baseLoaded.current = true;
        setReviews({});
        setReviewsReady(false);
        setReviewUnavailable(sessions.unavailable);
        setReviewsPending(false);
        onMenuChange?.(menuSnapshot(venueId, nextDrafts, {}, sessions.unavailable || jobsActive));
        setLoaded(true);
        return nextDrafts;
      };
      if (!wantReviews) {
        commitBase();
        return commitWithoutSessions();
      }
      let committed = false;
      if (!baseLoaded.current) {
        // First paint: Overview and Setup need no review session, so they render now; the menu
        // views wait for reviewsPending. Later reloads commit everything together, as before.
        commitBase();
        committed = true;
        baseLoaded.current = true;
        setReviewsPending(sessions.ids.length > 0);
        onMenuChange?.(menuSnapshot(venueId, nextDrafts, {}, sessions.unavailable || jobsActive));
        setLoaded(true);
      }
      const claim = { generation, entry: menuEntry.current };
      sessionsOpening.current = claim;
      const inEntry = () => claim.entry === menuEntry.current;
      let opened: Awaited<ReturnType<typeof openReviewSessions>>;
      try {
        opened = await openReviewSessions(
          active.client,
          venueId,
          sessions.ids,
          (jobId) => command('review-session', reviewIdentity(nextJobs, jobId)),
          () => fresh() && inEntry(),
        );
      } finally {
        if (sessionsOpening.current === claim) sessionsOpening.current = null;
      }
      if (!fresh()) return;
      if (!inEntry()) {
        // A later Menu entry owns the reviews and the pending flag now.
        if (committed && SESSION_VIEWS.includes(viewRef.current)) return nextDrafts;
        if (!committed) commitBase();
        return commitWithoutSessions();
      }
      const unavailable = sessions.unavailable || opened.unavailable;
      setReviews(opened.reviews);
      if (!committed) commitBase();
      setReviewUnavailable(unavailable);
      setReviewsPending(false);
      setReviewsReady(true);
      onMenuChange?.(menuSnapshot(venueId, nextDrafts, opened.reviews, unavailable || jobsActive));
      setLoaded(true);
      return nextDrafts;
    },
    [venueId, current, command, onSetupChange, onMenuChange, setView],
  );
  useEffect(() => {
    void actorId;
    setUploads([]);
    const controller = new AbortController();
    const active = {
      controller,
      client: createOwnerMenuClient({
        baseUrl: apiBase,
        getToken: getAccessToken,
        signal: controller.signal,
      }),
    };
    runtime.current = active;
    void load(active).catch((reason) => {
      if (current(active)) failure(reason);
    });
    return () => {
      controller.abort();
      clearSelection();
      if (runtime.current === active) runtime.current = null;
    };
  }, [actorId, apiBase, getAccessToken, load, current, failure, clearSelection]);
  useEffect(() => {
    // Entering a Menu view opens one review session per eligible job of the drafts already loaded.
    if (!loaded || reviewsReady || !SESSION_VIEWS.includes(view)) return;
    const active = runtime.current;
    if (!active) return;
    const snapshot = committedDrafts.current;
    if (!snapshot || snapshot.generation !== readGeneration.current) {
      // A command such as a private photo upload can invalidate the previous read without
      // replacing it. Refresh once on Menu entry, never superseding an in-flight load.
      if (!busy && !running.current && commandGeneration.current === readGeneration.current) {
        void load(active).catch((reason) => {
          if (current(active)) failure(reason);
        });
      }
      return;
    }
    const { generation, drafts: nextDrafts, jobs: nextJobs } = snapshot;
    const entry = menuEntry.current;
    // A newer load supersedes this (it opens sessions itself on a Menu view); so does leaving Menu.
    const fresh = () =>
      current(active) && generation === readGeneration.current && entry === menuEntry.current;
    const sessions = reviewJobIds(nextDrafts, nextJobs);
    const jobsActive = nextJobs.some(importing);
    const finish = (
      opened: Record<string, ExtractionReviewSessionResponse>,
      unavailable: boolean,
    ) => {
      setReviews(opened);
      setReviewUnavailable(unavailable);
      setReviewsPending(false);
      setReviewsReady(true);
      onMenuChange?.(menuSnapshot(venueId, nextDrafts, opened, unavailable || jobsActive));
    };
    if (sessions.ids.length === 0) {
      finish({}, sessions.unavailable);
      return;
    }
    const opening = sessionsOpening.current;
    if (opening?.generation === generation && opening.entry === entry) return;
    const claim = { generation, entry };
    sessionsOpening.current = claim;
    setReviewsPending(true);
    void openReviewSessions(
      active.client,
      venueId,
      sessions.ids,
      (jobId) => command('review-session', reviewIdentity(nextJobs, jobId)),
      () => fresh() && sessionsOpening.current === claim,
    )
      .then((opened) => {
        if (fresh() && sessionsOpening.current === claim)
          finish(opened.reviews, sessions.unavailable || opened.unavailable);
      })
      .catch((reason) => {
        if (fresh() && sessionsOpening.current === claim) failure(reason);
      })
      .finally(() => {
        if (sessionsOpening.current === claim) sessionsOpening.current = null;
      });
  }, [
    loaded,
    reviewsReady,
    view,
    drafts,
    jobs,
    venueId,
    current,
    command,
    failure,
    onMenuChange,
    busy,
    load,
  ]);
  const wasInMenu = useRef(MENU_VIEWS.includes(view));
  useEffect(() => {
    const inMenu = MENU_VIEWS.includes(view);
    if (wasInMenu.current && !inMenu) {
      menuEntry.current += 1;
      sessionsOpening.current = null;
      if (!reviewsReadyRef.current) setReviewsPending(false);
    }
    wasInMenu.current = inMenu;
  }, [view]);
  useEffect(() => {
    if (initialNavigation.current !== navigation || section !== 'overview' || detailsRequested)
      initialDetails.current = false;
    setView(
      detailsRequested
        ? 'details'
        : firstProfileStatus
          ? 'sources'
          : section === 'menu'
            ? 'list'
            : 'overview',
    );
    setEditing(null);
    setPendingPhoto(null);
    setEditBack(null);
    setVerified(false);
  }, [section, navigation, detailsRequested, firstProfileStatus, setView]);

  useEffect(() => {
    const active = runtime.current;
    let disposed = false;
    let url: string | null = null;
    setDetailsPhotoUrl(null);
    if (active && profile?.fields.photoId)
      void active.client
        .readProfilePhoto(venueId, profile.fields.photoId)
        .then((blob) => {
          if (disposed || !current(active)) return;
          url = URL.createObjectURL(blob);
          setDetailsPhotoUrl(url);
        })
        .catch((reason) => {
          if (!disposed && current(active)) failure(reason);
        });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [profile?.fields.photoId, venueId, current, failure]);

  // Private images use authenticated byte reads, never bearer tokens in image URLs.
  useEffect(() => {
    const active = runtime.current;
    const id = editing?.form.photoId;
    let objectUrl: string | null = null;
    let disposed = false;
    const controller = new AbortController();
    setPhotoUrl(null);
    setCalibrationPhoto(undefined);
    setCalibrationPhotoUnavailable(false);
    if (pendingPhoto) {
      objectUrl = URL.createObjectURL(pendingPhoto);
      setPhotoUrl(objectUrl);
    } else if (active && id && editing)
      void active.client
        .readDraftPhoto(venueId, editing.id, id)
        .then(async (blob) => {
          if (disposed || !current(active)) return;
          objectUrl = URL.createObjectURL(blob);
          setPhotoUrl(objectUrl);
          try {
            const source = await readCalibrationPhoto(
              blob,
              id,
              objectUrl,
              AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
            );
            if (disposed || !current(active)) return;
            setCalibrationPhoto({ ...source, draftId: editing.id });
            setEditing((latest) => {
              if (
                latest?.id !== editing.id ||
                latest.form.photoId !== id ||
                !latest.form.portionCalibration ||
                calibrationMatchesPhoto(latest.form.portionCalibration, source)
              )
                return latest;
              return { ...latest, form: { ...latest.form, portionCalibration: null } };
            });
          } catch {
            if (!disposed && current(active)) setCalibrationPhotoUnavailable(true);
          }
        })
        .catch((reason) => {
          if (!disposed && current(active)) {
            setCalibrationPhotoUnavailable(true);
            failure(reason);
          }
        });
    return () => {
      disposed = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [pendingPhoto, editing?.form.photoId, editing?.id, venueId, current, failure]);

  // Private previews are photo-bound and independent of unsaved dish text.
  useEffect(() => {
    const active = runtime.current;
    const draftId = editing?.id;
    const photoId = editing?.form.photoId;
    if (view !== 'edit' || !active || !draftId || !photoId || pendingPhoto) {
      setPortionReview((previous) =>
        view === 'edit' && pendingPhoto && previous?.status === 'uploading' ? previous : undefined,
      );
      return;
    }
    const generate =
      portionRequest?.editorGeneration === viewGeneration.current &&
      portionRequest.draftId === draftId &&
      portionRequest.photoId === photoId;
    const savedAlternate = Boolean((JSON.parse(editing.saved) as DishForm).alternatePhoto);
    const formAlternateCleared = editing.form.alternatePhoto === null && savedAlternate;
    let activeAutomaticReference = generate || formAlternateCleared;
    let disposed = false;
    const pollController = new AbortController();
    setPortionReview({
      status: generate ? 'processing' : 'loading',
      automaticReference: activeAutomaticReference,
    });
    let operation: 'load' | 'generate' = generate ? 'generate' : 'load';
    const readWithReference = (
      useAutomaticReference: boolean,
      requestOptions?: { signal?: AbortSignal; timeoutMs?: number },
    ) =>
      active.client.readDraftPortion(
        venueId,
        draftId,
        photoId,
        useAutomaticReference,
        requestOptions,
      );
    type Result = Awaited<ReturnType<typeof readWithReference>>;
    // A run may outlive this request or page (reload, another tab): follow the saved state.
    const applier = createPortionReviewApplier<Result>({
      signal: pollController.signal,
      isCurrent: () => !disposed && current(active),
      readImage: (reviewToken, useAutomaticReference, options) =>
        active.client.readDraftPortionImage(
          venueId,
          draftId,
          photoId,
          reviewToken,
          useAutomaticReference,
          options,
        ),
      readSurface: (reviewToken, useAutomaticReference, options) =>
        active.client.readDraftPortionSurface(
          venueId,
          draftId,
          photoId,
          reviewToken,
          useAutomaticReference,
          options,
        ),
      setPortionReview,
      onAutomaticReferenceChange: (useAutomaticReference) => {
        activeAutomaticReference = useAutomaticReference;
      },
      onOperationLoad: () => {
        operation = 'load';
      },
    });
    const follow = (
      first?: Result,
      useAutomaticReference = activeAutomaticReference,
    ): Promise<Result> =>
      pollPortionReview({
        first,
        read: (pollOptions) => readWithReference(useAutomaticReference, pollOptions),
        onProcessing: () => {
          applier.onProcessing(useAutomaticReference);
        },
        signal: pollController.signal,
      });
    const request = generate
      ? active.client
          .generateDraftPortion(venueId, draftId, photoId)
          .then(
            (result) => follow(result, true),
            (reason: unknown) => {
              // The server persisted a reason; anything else may still be running or saved.
              if (
                reason instanceof OwnerMenuApiError &&
                !reason.failureReason &&
                reason.isRetryable &&
                !disposed
              )
                return follow(undefined, true);
              throw reason;
            },
          )
          .then((result) => applier.apply(result, true))
      : reopenAndPollPortionReview({
          savedAlternate,
          formAlternateCleared,
          signal: pollController.signal,
          read: (useAutomaticReference, options) =>
            readWithReference(useAutomaticReference, options),
          onProcessing: (useAutomaticReference) => {
            applier.onProcessing(useAutomaticReference);
          },
          onResolved: (result, useAutomaticReference) =>
            applier.apply(result, useAutomaticReference),
        });
    void request.catch((reason: unknown) => {
      if (!disposed && current(active)) {
        setPortionReview(
          reason instanceof OwnerMenuApiError && reason.failureReason
            ? { status: 'failed', message: portionProcessingFailureMessage(reason.failureReason) }
            : { status: 'unavailable', message: portionFailureMessage(reason, operation) },
        );
      }
    });
    return () => {
      disposed = true;
      pollController.abort();
      applier.dispose();
    };
  }, [
    view,
    editing?.id,
    editing?.form.photoId,
    editing?.form.alternatePhoto?.photoId,
    pendingPhoto,
    venueId,
    current,
    portionRequest,
    portionReadAttempt,
  ]);

  const dirty =
    (view === 'details' && detailsDirty) ||
    Boolean(editing && (JSON.stringify(editing.form) !== editing.saved || pendingPhoto));
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const run = async (work: (active: Active) => Promise<unknown>) => {
    const active = runtime.current;
    if (!active || running.current) return;
    running.current = true;
    commandGeneration.current = ++readGeneration.current;
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      await work(active);
      return current(active);
    } catch (reason) {
      if (current(active)) failure(reason);
      return false;
    } finally {
      running.current = false;
      if (current(active)) setBusy(false);
    }
  };
  const reload = () =>
    void run(async (active) => {
      if (await load(active)) setThumbnailReload((version) => version + 1);
    });
  const beginOperation = (id: string, shown: boolean) => {
    const operation = ++operations.current;
    latestOperation.current.set(id, operation);
    setPendingShown((value) => new Map(value).set(id, shown));
    return operation;
  };
  const isLatest = (id: string, operation: number) => latestOperation.current.get(id) === operation;
  // Clears a dish's pending state only if no later click has replaced it.
  const settlePending = (id: string, operation: number) => {
    if (!isLatest(id, operation)) return;
    setPendingShown((value) => {
      if (!value.has(id)) return value;
      const next = new Map(value);
      next.delete(id);
      return next;
    });
  };
  // A failed request may still have been saved (its response was lost), so read the dish's row.
  const serverRow = (active: Active, draft: DishDraft) =>
    active.client
      .listDrafts(venueId, draft.job_id ? { jobId: draft.job_id } : {})
      .then((rows) => rows.find((row) => row.id === draft.id) ?? null)
      .catch(() => null);
  const confirmRemovalRows = async (active: Active) => {
    const generation = ++removalConfirmation.current;
    const latest = () =>
      current(active) &&
      removalsPending.current === 0 &&
      removalConfirmation.current === generation;
    setConfirmationFailed(false);
    try {
      const confirmed = await load(active);
      if (!latest()) return;
      if (!confirmed) {
        setConfirmationFailed(true);
        return;
      }
      removalRows.current.clear();
      setPendingShown(new Map());
      setMutating(false);
    } catch (reason) {
      if (latest()) {
        setConfirmationFailed(true);
        failure(reason);
      }
    }
  };
  const queueRemoval = (active: Active, work: () => Promise<void>) => {
    removalConfirmation.current += 1;
    setConfirmationFailed(false);
    removalsPending.current += 1;
    setMutating(true);
    removalQueue.current = removalQueue.current
      .then(work)
      .catch((reason) => {
        if (current(active)) failure(reason);
      })
      .finally(() => {
        removalsPending.current -= 1;
        if (removalsPending.current > 0) return;
        if (current(active)) void confirmRemovalRows(active);
      });
  };
  useEffect(() => {
    if (view !== 'processing') return;
    const active = runtime.current;
    if (!active) return;
    let reading = false;
    const timer = window.setInterval(() => {
      if (!reading && !running.current && current(active)) {
        reading = true;
        void load(active)
          .catch((reason) => {
            if (current(active)) failure(reason);
          })
          .finally(() => {
            reading = false;
          });
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [view, load, current, failure]);
  const cancelGeneration = useRef<number | null>(null);
  const selectedJobs = jobs.filter((job) => processingIds.includes(job.id));
  const selectedJobsSettled = selectedJobs.every(({ status }) =>
    ['cancelled', 'complete', 'incomplete', 'failed'].includes(status),
  );
  const cancelledSources = selectedJobs.filter(({ status }) => status === 'cancelled').length;
  const finishedSources = selectedJobs.length - cancelledSources;
  const hasSelectedDrafts = drafts.some(
    (draft) => draft.job_id && processingIds.includes(draft.job_id) && !draft.removed_at,
  );
  const processing = menuProcessingState(selectedJobs);
  const selectedJobsLoaded =
    processingIds.length > 0 && selectedJobs.length === processingIds.length;
  useEffect(() => {
    if (view !== 'processing' || !selectedJobsLoaded || cancelling) return;
    if (cancelGeneration.current === viewGeneration.current) {
      // Reconcile every source from persisted job and draft state, including a previous
      // successful cancel whose response was lost or followed by another source's failure.
      if (!selectedJobsSettled) return;
      cancelGeneration.current = null;
      setNotice(cancelOutcomeMessage(cancelledSources, finishedSources, hasSelectedDrafts));
      setView('list');
      return;
    }
    if (processing.phase === 'ready' || processing.phase === 'partial') {
      setView('review');
      setNotice(
        processing.phase === 'partial'
          ? 'Some sources could not be read fully. Review the dishes found, add missing dishes, or retry the source from Menu.'
          : 'We read your menu. Review each dish before you verify it.',
      );
    } else if (processing.phase === 'cancelled') {
      setView('list');
      setNotice(PROCESSING_CANCELLED);
    }
  }, [
    view,
    selectedJobsLoaded,
    selectedJobsSettled,
    cancelledSources,
    finishedSources,
    hasSelectedDrafts,
    processing.phase,
    cancelling,
    setView,
  ]);
  const cancelProcessing = () =>
    void run(async (active) => {
      cancelGeneration.current = viewGeneration.current;
      // A source missing from the last read is still cancelled; the server knows its state.
      const pending = processingIds.filter((id) => {
        const job = jobs.find((value) => value.id === id);
        return !job || ['queued', 'running'].includes(job.status);
      });
      setCancelling(true);
      try {
        let failed: unknown;
        for (const id of pending) {
          try {
            await active.client.cancelJob(venueId, id, command('cancel', id));
          } catch (reason) {
            if (!(reason instanceof OwnerMenuApiError && reason.code === 'job_not_cancellable'))
              failed ??= reason;
          }
        }
        await load(active);
        if (failed && current(active)) throw failed;
      } finally {
        setCancelling(false);
      }
    });
  const editManual = (draft?: DishDraft) => {
    setError(null);
    const form = draft
      ? dishFromManualDraft(draft)
      : { ...emptyManualDish(), priceCurrency: 'USD' };
    setEditing({
      id: draft?.id ?? crypto.randomUUID(),
      draft: draft ?? null,
      form,
      saved: JSON.stringify(form),
    });
    // A saved draft is not evidence of either attestation.
    setReviewChecked(false);
    setLicenseChecked(false);
    setPendingPhoto(null);
    setView('edit');
  };
  const nextSource = (next?: MenuSource) => {
    clearSelection();
    setUploads([]);
    if (next === 'manual') {
      setEditBack('sources');
      editManual();
    } else
      setView(next === 'upload' ? 'photo' : (next ?? (drafts.length > 0 ? 'review' : 'sources')));
  };
  const importUrl = (url: string) =>
    void run(async (active) => {
      const generation = viewGeneration.current;
      if (urlAttempt.current?.url !== url) urlAttempt.current = { url, key: newIdempotencyKey() };
      const group = await active.client.submitMenuUrl(venueId, {
        url,
        idempotencyKey: urlAttempt.current.key,
      });
      if (current(active)) setProcessingIds(group.jobs.map((job) => job.id));
      await load(active);
      if (current(active)) {
        urlAttempt.current = null;
        if (generation === viewGeneration.current) {
          setView('processing');
        }
      }
    });
  const uploadFiles = (files: File[], retry = false) =>
    void run(async (active) => {
      files = files.map(typedMenuFile);
      if (
        files.some((file) => !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type))
      ) {
        setError('Choose a PDF, JPEG or PNG menu source.');
        return;
      }
      if (!retry) {
        clearSelection();
        selection.current = {
          files,
          previewUrls: files.map((file) =>
            file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
          ),
          groupKey: newIdempotencyKey(),
          fileKeys: files.map(() => newIdempotencyKey()),
        };
      }
      const selected = selection.current;
      if (!selected) return;
      const rows: MenuUpload[] = selected.files.map((file, index) => ({
        id: String(index),
        name: file.name,
        size: file.size,
        kind: file.type === 'application/pdf' ? 'pdf' : 'image',
        status: 'uploading',
        previewUrl: selected.previewUrls[index],
      }));
      setUploads(rows);
      try {
        const hashes = await Promise.all(selected.files.map(sha256Hex));
        if (!current(active) || selection.current !== selected) return;
        const group = await active.client.createUploadGroup(venueId, {
          idempotencyKey: selected.groupKey,
          files: selected.files.map((file, index) => ({
            sourceType: file.type === 'application/pdf' ? 'pdf' : 'photo',
            sourceHash: hashes[index]!,
          })),
        });
        if (!current(active) || selection.current !== selected) return;
        selected.groupId = group.id;
        if (current(active)) setProcessingIds(group.jobs.map((job) => job.id));
        for (const [index, file] of selected.files.entries()) {
          await active.client.uploadGroupFile(
            venueId,
            group.id,
            index,
            file,
            selected.fileKeys[index]!,
          );
          if (!current(active) || selection.current !== selected) return;
          rows[index] = { ...rows[index]!, status: 'uploaded' };
          setUploads([...rows]);
        }
        await load(active);
      } catch (reason) {
        if (current(active) && selection.current === selected)
          setUploads(
            rows.map((row) => (row.status === 'uploaded' ? row : { ...row, status: 'failed' })),
          );
        if (current(active) && selection.current === selected) throw reason;
      }
    });
  const openDraft = (draft: DishDraft) => {
    if (draft.origin === 'manual') {
      editManual(draft);
      return;
    }
    const jobId = draft.job_id;
    if (!jobId) return;
    void run(async (active) => {
      const generation = viewGeneration.current;
      const recover = jobs.some((job) => job.id === jobId && job.status === 'cancelled');
      const session = await active.client.openReviewSession(
        venueId,
        jobId,
        command('review-session', reviewIdentity(jobs, jobId)),
        recover ? draft.id : undefined,
      );
      if (recover && current(active) && generation === viewGeneration.current) await load(active);
      const item = session.items.find(
        (value) => value.candidate.candidate_id === draft.candidate_id,
      );
      if (!item) throw new Error('candidate missing');
      if (!current(active) || generation !== viewGeneration.current) return;
      const form = dishFromReviewItem(session.extractionResult.extraction_id, item);
      setEditing({ id: draft.id, draft, form, saved: JSON.stringify(form), session });
      setReviewChecked(false);
      setLicenseChecked(false);
      setPendingPhoto(null);
      setView('edit');
    });
  };
  const reviseFiles = async (files: File[]) => {
    const selected = selection.current;
    const generation = viewGeneration.current;
    if (busy || !selected) return;
    const cancelled = await run(async (active) => {
      if (selected.groupId)
        await active.client.cancelGroup(
          venueId,
          selected.groupId,
          command('cancel-group', selected.groupId),
        );
      await load(active);
    });
    if (!cancelled || generation !== viewGeneration.current || selection.current !== selected)
      return;
    clearSelection();
    setUploads([]);
    if (files.length) uploadFiles(files);
  };
  const saveDish = () => {
    if (!editing || running.current) return;
    if ((pendingPhoto || editing.form.photoId) && !licenseChecked) {
      setError('Confirm you have the right to use this photo.');
      return;
    }
    void run(async (active) => {
      const editorGeneration = viewGeneration.current;
      const stillEditing = () => current(active) && editorGeneration === viewGeneration.current;
      const withSelectedPhotos = async (form: DishForm): Promise<DishForm | null> => {
        if (pendingPhoto) {
          if (photoAttempt.current?.file !== pendingPhoto)
            photoAttempt.current = { file: pendingPhoto, key: newIdempotencyKey() };
          const photo = await active.client.uploadDraftPhoto(
            venueId,
            editing.id,
            pendingPhoto,
            photoAttempt.current.key,
            true,
          );
          if (!stillEditing()) return null;
          form = { ...form, photoId: photo.id };
        }
        return form;
      };
      if (editing.form.origin === 'manual') {
        let saved = editing.draft;
        const saveManual = (form: DishForm, version: number) => {
          const input = manualSaveCommand(form, version, newCommandId());
          input.commandId = command('dish', [editing.id, input.expectedVersion, input.fields]);
          return active.client.saveManualDraft(venueId, editing.id, input);
        };
        const savedForm = await withSelectedPhotos(editing.form);
        if (!savedForm) return;
        saved = await saveManual(savedForm, saved?.draft_version ?? 0);
        if (!stillEditing()) return;
        const form = keepSuggestionMarkers(editing.form, dishFromManualDraft(saved));
        setPendingPhoto(null);
        setEditing({ ...editing, draft: saved, form, saved: JSON.stringify(form) });
      } else if (editing.session && editing.form.source) {
        const session = editing.session;
        const item = session.items.find(
          (value) => value.candidate.candidate_id === editing.form.source?.candidateId,
        );
        if (!item) return;
        const savedForm = await withSelectedPhotos(editing.form);
        if (!savedForm) return;
        const corrected = reviewCorrection(item, savedForm);
        if (corrected) {
          const input = {
            expectedVersion: item.review.version,
            action: 'correct' as const,
            corrected,
          };
          const updated = await active.client.reviewCandidate(
            venueId,
            session.extractionResult.extraction_id,
            item.candidate.candidate_id,
            {
              ...input,
              commandId: command('correction', [
                session.extractionResult.extraction_id,
                item.candidate.candidate_id,
                input,
              ]),
            },
          );
          if (!stillEditing()) return;
          setPendingPhoto(null);
          const form = keepSuggestionMarkers(
            editing.form,
            dishFromReviewItem(session.extractionResult.extraction_id, updated),
          );
          setEditing({
            ...editing,
            form,
            saved: JSON.stringify(form),
            session: {
              ...session,
              items: session.items.map((value) =>
                value.candidate.candidate_id === updated.candidate.candidate_id ? updated : value,
              ),
            },
          });
        }
      }
      await load(active);
      if (!stillEditing()) return;
      // An extracted dish counts as reviewed once it is saved with both boxes ticked.
      if (editing.form.origin === 'extracted' && reviewChecked)
        setReviewedIds((ids) => new Set(ids).add(editing.id));
      setNotice('Draft saved. This has not approved or published your menu.');
      // Normal Continue to review retains the authored S09 -> S10 navigation.
      setEditing(null);
      setPendingPhoto(null);
      setEditBack(null);
      setView('review');
    });
  };

  const generatePortion = async () => {
    const active = runtime.current;
    if (
      !active ||
      !editing ||
      running.current ||
      !licenseChecked ||
      portionReview?.status === 'uploading' ||
      portionReview?.status === 'processing'
    )
      return;
    const generation = viewGeneration.current;
    const selectedPhoto = pendingPhoto;
    if (!selectedPhoto && !editing.form.photoId) return;
    setPortionReview({ status: selectedPhoto ? 'uploading' : 'processing' });
    if (!selectedPhoto && editing.form.photoId) {
      setPortionRequest({
        draftId: editing.id,
        photoId: editing.form.photoId,
        editorGeneration: generation,
      });
      return;
    }
    if (!selectedPhoto) return;
    const succeeded = await run(async () => {
      if (photoAttempt.current?.file !== selectedPhoto)
        photoAttempt.current = { file: selectedPhoto, key: newIdempotencyKey() };
      const photo = await active.client.uploadDraftPhoto(
        venueId,
        editing.id,
        selectedPhoto,
        photoAttempt.current.key,
        true,
      );
      if (!current(active) || generation !== viewGeneration.current) return;
      setEditing((latest) =>
        latest?.id === editing.id
          ? {
              ...latest,
              form: {
                ...latest.form,
                photoId: photo.id,
                alternatePhoto: null,
                portionCalibration: null,
              },
            }
          : latest,
      );
      setPendingPhoto(null);
      setPortionRequest({ draftId: editing.id, photoId: photo.id, editorGeneration: generation });
    });
    if (!succeeded && current(active) && generation === viewGeneration.current)
      setPortionReview({
        status: 'unavailable',
        message:
          'We could not upload the photo for 2.5D. Your edits are still here. Try generating again.',
      });
  };

  // Photo rights are the generation gate; ingredient/icon review belongs to saving.
  useEffect(() => {
    if (
      view !== 'edit' ||
      !pendingPhoto ||
      !licenseChecked ||
      busy ||
      running.current ||
      autoProcessedPhoto.current === pendingPhoto
    )
      return;
    autoProcessedPhoto.current = pendingPhoto;
    void generatePortion();
  }, [view, pendingPhoto, licenseChecked, busy]);

  const reviewDrafts = drafts.filter(
    (draft) =>
      !['rejected', 'superseded'].includes(draft.review_status) &&
      (pendingShown.get(draft.id) ?? !draft.removed_at),
  );
  const reviewDishes = reviewDrafts.map((draft) => {
    const session = draft.job_id ? reviews[draft.job_id] : undefined;
    const item = session?.items.find(
      (candidate) => candidate.candidate.candidate_id === draft.candidate_id,
    );
    const dish = draftToReviewDish(draft, session?.extractionResult.extraction_id, item);
    return reviewedIds.has(draft.id) ? { ...dish, reviewed: true } : dish;
  });
  const activeJobs = jobs.filter(importing);
  const reviewNotice = reviewUnavailable ? (
    <p role="status">
      Some extracted reviews could not be loaded. Other saved dishes remain available.{' '}
      {jobs.some((job) => job.status === 'cancelled' && job.draft_count > 0)
        ? 'Open a saved dish from a cancelled import to recover its review without restarting OCR.'
        : 'Reload after processing or recovery.'}
    </p>
  ) : null;
  const completeVerification = () =>
    void run(async (active) => {
      // Remove/Undo must reach the server, and its rows be confirmed, before verification.
      if (mutating || removalsPending.current > 0 || activeJobs.length > 0) return;
      const approved = (draft: (typeof reviewDrafts)[number]) =>
        draft.review_status === 'accepted' && draft.verification_status === 'verified';
      if (
        !isMenuReady(reviewDishes) ||
        reviewDrafts.some((draft) => draft.review_status !== 'pending' && !approved(draft))
      )
        return;
      const generation = viewGeneration.current;
      setVerified(false);
      for (const draft of reviewDrafts.filter((item) => !approved(item))) {
        const photoId = reviewDishes.find((dish) => dish.id === draft.id)?.photoId;
        if (photoId)
          await active.client.approveDraftPhoto(venueId, draft.id, photoId, {
            commandId: command('verify-photo', [draft.id, photoId, draft.draft_version]),
          });
        if (!current(active)) return;
        const saved = await active.client.verifyDraft(venueId, draft.id, {
          commandId: command('verify-dish', [draft.id, draft.draft_version]),
          expectedVersion: draft.draft_version!,
          verified: true,
        });
        if (!current(active)) return;
        setDrafts((previous) => previous.map((item) => (item.id === saved.id ? saved : item)));
      }
      const confirmed = await load(active);
      if (!current(active) || generation !== viewGeneration.current) return;
      if (committedDrafts.current?.jobs.some(importing)) return;
      if (
        !confirmed ||
        confirmed.filter(
          (draft) => !draft.removed_at && !['rejected', 'superseded'].includes(draft.review_status),
        ).length !== reviewDrafts.length ||
        reviewDrafts.some(
          (draft) =>
            !confirmed.some(
              (saved) =>
                !saved.removed_at &&
                saved.id === draft.id &&
                saved.draft_version === draft.draft_version &&
                saved.verification_status === 'verified',
            ),
        )
      )
        throw new OwnerMenuApiError(409, 'version_conflict');
      setVerified(true);
    });

  if (!active) return null;
  // Menu views build forms and commands from review sessions, so they keep waiting for them.
  if (
    !loaded ||
    (reviewsPending && FIRST_LOAD_VIEWS.includes(view)) ||
    (!reviewsReady && SESSION_VIEWS.includes(view))
  ) {
    const loading = (
      <section>
        <h1>Opening your menu workspace</h1>
        <p role={error ? 'alert' : 'status'}>{error ?? 'Loading saved sources and dishes…'}</p>
        {error && <Button onClick={reload}>Try again</Button>}
      </section>
    );
    return firstProfileStatus ? (
      <OnboardingLayout restaurantName={shownName} accountActions={accountActions}>
        {loading}
      </OnboardingLayout>
    ) : (
      renderShell(loading)
    );
  }
  const item = editing?.session?.items.find(
    (value) => value.candidate.candidate_id === editing.form.source?.candidateId,
  );
  const content =
    view === 'details' ? (
      <>
        <RestaurantDetails
          onDirtyChange={setDetailsDirty}
          key={`${venueId}:${profile?.version ?? 0}:${navigation}`}
          mode={details && !detailsFromSources ? 'dashboard' : 'onboarding'}
          saved={
            details ??
            (offerInitialDetails ? { ...EMPTY_DETAILS, name: restaurantName } : undefined)
          }
          savedPhotoUrl={detailsPhotoUrl}
          savedPhotoId={profile?.fields.photoId ?? null}
          saving={busy}
          saveFailed={Boolean(error)}
          onSave={(next, photo) => {
            const editingSaved = details !== null;
            const generation = viewGeneration.current;
            // Back from S06 then Save with nothing changed: continue to S06 without
            // submitting the same details for verification again.
            if (
              detailsFromSources &&
              details &&
              !photo &&
              (Object.keys(next) as (keyof typeof next)[]).every(
                (key) => next[key] === details[key],
              )
            ) {
              setDetailsFromSources(false);
              setView('sources');
              return;
            }
            void run(async (active) => {
              const savedProfile = await saveDetails(active.client, venueId, next, photo, profile);
              await load(active);
              if (!current(active)) return;
              setNotice(restaurantDetailsSavedMessage(savedProfile?.status));
              if (viewGeneration.current !== generation) return;
              const continueOnboarding = detailsFromSources || !editingSaved;
              setDetailsFromSources(false);
              setView(continueOnboarding ? 'sources' : 'overview');
            });
          }}
          onLeave={() => {
            setDetailsFromSources(false);
            setView('overview');
          }}
        />
      </>
    ) : view === 'review' ? (
      <>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {confirmationFailed && (
          <Button
            onClick={() => {
              const active = runtime.current;
              if (active) void confirmRemovalRows(active);
            }}
          >
            Retry confirming dish changes
          </Button>
        )}
        <ReviewDishes
          restaurantName={shownName}
          importStatus={
            reviewNotice || activeJobs.length > 0 ? (
              <>
                {reviewNotice}
                {activeJobs.length > 0 && (
                  <>
                    <span role="status">You can verify your menu once the import finishes.</span>
                    <Button variant="text" disabled={busy} onClick={reload}>
                      Check import status
                    </Button>
                  </>
                )}
              </>
            ) : null
          }
          state={{
            ...initialReview(reviewDishes),
            removed: removed ? { dish: removed.dish, index: removed.index } : null,
            notice: removed ? 'removed' : dishRestored ? 'restored' : null,
          }}
          onRemoveDish={(id) => {
            const active = runtime.current;
            const draft = reviewDrafts.find((value) => value.id === id);
            const dish = reviewDishes.find((value) => value.id === id);
            if (!active || !draft || !dish) return;
            setError(null);
            setNotice('');
            const operation = beginOperation(id, false);
            setDishRestored(false);
            setRemoved({ draft: null, dish, index: reviewDrafts.indexOf(draft), operation });
            setVerified(false);
            queueRemoval(active, async () => {
              const base = removalRows.current.has(id)
                ? (removalRows.current.get(id) ?? (await serverRow(active, draft)))
                : draft;
              if (!base) {
                settlePending(id, operation);
                setRemoved((value) => (value?.operation === operation ? null : value));
                throw new OwnerMenuApiError(0, 'network');
              }
              let saved = base;
              if (!base.removed_at) {
                const input = {
                  expectedDraftVersion: base.draft_version!,
                  expectedRemovalVersion: base.removal_version ?? 0,
                  removed: true,
                };
                try {
                  saved = await active.client.setDraftRemoval(venueId, id, {
                    ...input,
                    commandId: command('remove', [id, input]),
                  });
                } catch (reason) {
                  const row = await serverRow(active, draft);
                  removalRows.current.set(id, row);
                  if (!row?.removed_at) {
                    // The dish comes back where it was; failure() says why.
                    if (current(active) && isLatest(id, operation)) {
                      settlePending(id, operation);
                      setRemoved((value) => (value?.operation === operation ? null : value));
                    }
                    throw reason;
                  }
                  saved = row;
                }
              }
              removalRows.current.set(id, saved);
              if (!current(active)) return;
              setDrafts((rows) => rows.map((row) => (row.id === id ? saved : row)));
              setRemoved((value) =>
                value?.operation === operation ? { ...value, draft: saved } : value,
              );
              settlePending(id, operation);
            });
          }}
          onUndoRemove={() => {
            const active = runtime.current;
            const target = removed;
            if (!active || !target) return;
            const id = target.dish.id;
            const draft = drafts.find((value) => value.id === id);
            if (!draft) return;
            setError(null);
            const operation = beginOperation(id, true);
            setRemoved(null);
            setDishRestored(true);
            // Still removed on the server: hide the dish again and keep Undo available to retry.
            const keepUndo = (row: DishDraft | null) => {
              if (!current(active) || !isLatest(id, operation)) return;
              const retry = beginOperation(id, false);
              setDishRestored(false);
              setRemoved((value) =>
                value && value.operation > operation
                  ? value
                  : { ...target, draft: row, operation: retry },
              );
            };
            queueRemoval(active, async () => {
              // Runs after the queued removal. If its saved row is unknown (a lost response),
              // the server's row decides whether a restore is still needed.
              const base =
                (removalRows.current.has(id) ? removalRows.current.get(id) : target.draft) ??
                (await serverRow(active, draft));
              let saved = base;
              if (base?.removed_at) {
                const input = {
                  expectedDraftVersion: base.draft_version!,
                  expectedRemovalVersion: base.removal_version!,
                  removed: false,
                };
                try {
                  saved = await active.client.setDraftRemoval(venueId, id, {
                    ...input,
                    commandId: command('restore', [id, input]),
                  });
                } catch (reason) {
                  const row = await serverRow(active, draft);
                  removalRows.current.set(id, row);
                  if (!row || row.removed_at) {
                    keepUndo(row ?? base);
                    throw reason;
                  }
                  saved = row;
                }
              }
              if (!saved) {
                // Neither the queued row nor the server row could be read.
                keepUndo(null);
                throw new OwnerMenuApiError(0, 'network');
              }
              removalRows.current.set(id, saved);
              if (!current(active)) return;
              const restored = saved;
              setDrafts((rows) => rows.map((row) => (row.id === id ? restored : row)));
              settlePending(id, operation);
            });
          }}
          onDismissNotice={() => {
            setRemoved((active) => (active === removed ? null : active));
            setDishRestored(false);
          }}
          completing={busy}
          onAddDish={() => {
            setEditBack('review');
            editManual();
          }}
          onEditDish={(id) => {
            const draft = drafts.find((value) => value.id === id);
            if (!draft) return;
            setEditBack('review');
            openDraft(draft);
          }}
          onCancel={() => setView('sources')}
          onSaveAndExit={() => setView('overview')}
          onCompleteVerification={completeVerification}
          verificationUnavailable={
            mutating
              ? 'Saving your dish changes…'
              : activeJobs.length
                ? 'An import is still processing.'
                : undefined
          }
          verified={verified && activeJobs.length === 0}
          onGoToDashboard={() => {
            setVerified(false);
            setView('overview');
          }}
        />
      </>
    ) : view === 'sources' ? (
      <ChooseMenuSource
        onContinue={nextSource}
        onBack={() => {
          if (drafts.length > 0) setView('review');
          else {
            setDetailsFromSources(true);
            setView('details');
          }
        }}
      />
    ) : view === 'url' ? (
      <AddMenuLink importing={busy} onImport={importUrl} onBack={() => setView('sources')} />
    ) : view === 'photo' || view === 'pdf' ? (
      <>
        <UploadMenu
          files={uploads}
          onAdd={(files) =>
            selection.current?.groupId
              ? void reviseFiles([...selection.current.files, ...files])
              : uploadFiles(files)
          }
          onReplace={(id, file) => {
            const selected = selection.current;
            if (selected)
              void reviseFiles(
                selected.files.map((old, index) => (String(index) === id ? file : old)),
              );
          }}
          onRemove={(id) => {
            const selected = selection.current;
            if (selected)
              void reviseFiles(selected.files.filter((_, index) => String(index) !== id));
          }}
          onRetry={() => {
            if (selection.current) uploadFiles(selection.current.files, true);
          }}
          onContinue={() => setView('processing')}
          onBack={() => {
            clearSelection();
            setUploads([]);
            setView('sources');
          }}
        />
      </>
    ) : view === 'processing' ? (
      <>
        <MenuProcessing
          secondaryAction={
            <Btn kind="outlined" onClick={() => setView('list')}>
              View saved dishes
            </Btn>
          }
          state={
            selectedJobsLoaded && processing.phase === 'failed'
              ? 'failed'
              : selectedJobsLoaded && processing.phase === 'empty'
                ? 'no-dishes'
                : 'processing'
          }
          failureReason={errorMessage(processing.errorCodes[0] ?? 'extraction_failed')}
          step={
            processing.phase === 'uploading'
              ? 'Waiting for the remaining source files'
              : jobs
                    .filter((job) => processingIds.includes(job.id))
                    .some((job) => job.status === 'running')
                ? 'Processing the uploaded source'
                : 'Queued for processing'
          }
          cancelling={cancelling}
          cancelDisabled={busy}
          onCancel={cancelProcessing}
          onTryAnother={() => setView('sources')}
        />
      </>
    ) : view === 'edit' && editing ? (
      <>
        <DishEditor
          value={editing.form}
          {...(dishAssistanceEnabled && {
            draftDescription: async () => {
              const active = runtime.current;
              const generation = viewGeneration.current;
              if (!active || !current(active)) throw new Error('Workspace unavailable');
              const result = await active.client.assistDish(venueId, editing.id, {
                operation: 'description',
                expectedVersion: editing.draft?.draft_version ?? 0,
                requestId: newCommandId(),
                facts: { description: editing.form.description },
              });
              if (
                !current(active) ||
                generation !== viewGeneration.current ||
                latestEditing.current !== editing ||
                result.operation !== 'description' ||
                result.status !== 'review' ||
                !result.description
              )
                throw new Error('No supported description suggestion');
              return result.description;
            },
            // AI allergen guesses are proposals only: they stay unconfirmed until the owner
            // ticks the review box, and an empty answer is never "no allergens".
            suggestAllergens: async (name: string, ingredients: string[]) => {
              const active = runtime.current;
              const generation = viewGeneration.current;
              if (!active || !current(active)) throw new Error('Workspace unavailable');
              if (!name.trim()) throw new Error('Add the dish name first');
              const result = await active.client.assistDish(venueId, editing.id, {
                operation: 'allergens',
                expectedVersion: editing.draft?.draft_version ?? 0,
                requestId: newCommandId(),
                facts: {
                  name: name.trim(),
                  ingredients: ingredients.slice(0, 100),
                  ...(latestEditing.current?.form.description.trim() && {
                    description: latestEditing.current.form.description.slice(0, 4000),
                  }),
                },
              });
              if (
                !current(active) ||
                generation !== viewGeneration.current ||
                latestEditing.current !== editing ||
                result.operation !== 'allergens'
              )
                throw new Error('Allergen suggestion is no longer current');
              return result.allergens;
            },
            ...(editing.draft && {
              suggestIngredients: async () => {
                const active = runtime.current;
                const generation = viewGeneration.current;
                if (!active || !current(active)) throw new Error('Workspace unavailable');
                const result = await active.client.assistDish(venueId, editing.id, {
                  operation: 'ingredients',
                  expectedVersion: editing.draft!.draft_version ?? 0,
                  requestId: newCommandId(),
                  facts: {},
                });
                if (
                  !current(active) ||
                  generation !== viewGeneration.current ||
                  latestEditing.current !== editing ||
                  result.operation !== 'ingredients'
                )
                  throw new Error('Ingredient suggestion is no longer current');
                return result.ingredients;
              },
            }),
          })}
          photoUrl={photoUrl}
          {...(!pendingPhoto &&
            calibrationPhoto?.draftId === editing.id &&
            calibrationPhoto.photoId === editing.form.photoId && { calibrationPhoto })}
          photoPending={Boolean(pendingPhoto)}
          calibrationPhotoUnavailable={calibrationPhotoUnavailable}
          {...(portionReview
            ? {
                portionReview: {
                  ...portionReview,
                  approvalBlocked:
                    editing.form.photoId !== (JSON.parse(editing.saved) as DishForm).photoId ||
                    (Boolean((JSON.parse(editing.saved) as DishForm).alternatePhoto) &&
                      (editing.form.alternatePhoto === null ||
                        portionReview.automaticReference === true)),
                },
              }
            : {})}
          onReloadPortion={() => {
            setPortionRequest(null);
            setPortionReadAttempt((attempt) => attempt + 1);
          }}
          onGeneratePortion={() => {
            void generatePortion();
          }}
          {...(portionReview?.status === 'needs_review' &&
          portionReview.automaticReference === true &&
          Boolean(editing.form.alternatePhoto)
            ? {
                onUseGeneratedPortion: () => {
                  if (busy) return;
                  setPortionRequest(null);
                  setEditing((latest) =>
                    latest && latest.id === editing.id && latest.form.alternatePhoto
                      ? {
                          ...latest,
                          form: { ...latest.form, alternatePhoto: null },
                        }
                      : latest,
                  );
                },
              }
            : {})}
          onApprovePortion={() => {
            const id = editing.id;
            const photoId = editing.form.photoId;
            if (
              !photoId ||
              pendingPhoto ||
              portionReview?.status !== 'needs_review' ||
              !portionReview.reviewToken
            )
              return;
            const editorGeneration = viewGeneration.current;
            const approvedReviewToken = portionReview.reviewToken;
            const approvedAutomaticReference = portionReview.automaticReference;
            const surfaceReviewToken = portionReview.surface ? approvedReviewToken : undefined;
            void run(async (active) => {
              let conflictMessage: string | undefined;
              try {
                await active.client.approveDraftPortion(
                  venueId,
                  id,
                  photoId,
                  approvedReviewToken,
                  surfaceReviewToken,
                );
              } catch (reason) {
                const message = approvePortionErrorMessage(reason);
                if (!message) throw reason;
                conflictMessage = message;
              }
              if (
                current(active) &&
                editorGeneration === viewGeneration.current &&
                latestEditing.current?.id === id &&
                latestEditing.current.form.photoId === photoId
              ) {
                setPortionReview((previous) =>
                  applyPortionApprovalResult(
                    previous,
                    approvedReviewToken,
                    approvedAutomaticReference,
                    conflictMessage,
                  ),
                );
              }
            });
          }}
          existing={Boolean(editing.draft)}
          categories={mergeCategories(
            reviewDishes.map((dish) => dish.category ?? ''),
            addedCategories,
          )}
          onAddCategory={onAddCategory}
          photo={
            <>
              <div className={`s09-photo${photoUrl ? ' has' : ''}`}>
                {photoUrl ? (
                  <img src={photoUrl} alt="Private draft dish" />
                ) : (
                  <span>No photo yet</span>
                )}
              </div>
              <Btn
                kind="outlined"
                size="md"
                disabled={busy}
                onClick={() => photoPicker.current?.click()}
              >
                {photoUrl ? 'Replace photo' : 'Upload photo'}
              </Btn>
              <input
                id="live-dish-photo"
                ref={photoPicker}
                aria-label="Dish photo"
                className="pp-onboard-hidden-input"
                type="file"
                accept="image/jpeg,image/png"
                disabled={busy}
                onChange={(event) => {
                  const selectedFile = event.target.files?.[0];
                  const file = selectedFile ? typedMenuFile(selectedFile) : undefined;
                  if (file && validDishPhoto(file)) {
                    setPortionRequest(null);
                    setPendingPhoto(file);
                    setEditing((latest) =>
                      latest
                        ? {
                            ...latest,
                            form: {
                              ...latest.form,
                              portionCalibration: null,
                              ...(latest.form.alternatePhoto && { alternatePhoto: null }),
                            },
                          }
                        : latest,
                    );
                    setLicenseChecked(false);
                  } else if (file) setError('Choose a JPEG or PNG up to 12 MB.');
                }}
              />
            </>
          }
          onChange={(form) => {
            if (!busy) {
              setEditing({ ...editing, form });
              setReviewChecked(false);
            }
          }}
          onSave={saveDish}
          busy={busy}
          error={error}
          evidence={item && editing.session ? evidenceExcerpts(editing.session, item) : []}
          saveLabel={editBack ? 'Continue to review' : 'Save draft'}
          cancelLabel={editBack ? 'Back' : 'Cancel'}
          reviewConfirmed={reviewChecked}
          onReviewConfirmedChange={setReviewChecked}
          licenseConfirmed={licenseChecked}
          {...((pendingPhoto || editing.form.photoId) && {
            onLicenseConfirmedChange: setLicenseChecked,
          })}
          onCancel={() => {
            if (
              !dirty ||
              window.confirm('Leave these unsaved changes? Your saved draft stays available.')
            ) {
              setEditing(null);
              setPendingPhoto(null);
              if (editBack) {
                const back = editBack;
                setEditBack(null);
                setView(back);
              } else setView(drafts.length > 0 ? 'list' : 'sources');
            }
          }}
        />
      </>
    ) : view === 'publish' && canPublish ? (
      <OwnerPublish
        key={`${actorId}:${venueId}`}
        restaurantName={shownName}
        apiBase={apiBase}
        actorId={actorId}
        venueId={venueId}
        getAccessToken={getAccessToken}
        onAccessFailure={onAccessFailure}
        onBack={() => setView('list')}
        onDone={() =>
          void run(async (active) => {
            await load(active);
            if (current(active)) setView('overview');
          })
        }
      />
    ) : view === 'overview' ? (
      <FirstDashboardContent
        setup={{
          venueId,
          restaurantName: shownName,
          detailsStatus: setup?.detailsStatus ?? 'unknown',
          menuAdded: setup?.menuAdded ?? (loaded ? reviewDrafts.length > 0 : null),
          menuVerified: setup?.menuVerified ?? null,
          published: setup?.published ?? null,
        }}
        onOpenStep={(step) => {
          if (step === 'details') setView('details');
          if (step === 'publish' && canPublish) setView('publish');
          if (step === 'menu') {
            setVerified(false);
            setView(drafts.length > 0 ? 'review' : 'sources');
          }
        }}
      />
    ) : (
      <div className="owner-menu-design stack">
        <div className="pagehead">
          <span className="eyebrow">Menu</span>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h1>Your dishes</h1>
            <Btn kind="primary" size="lg" icon="plus" disabled={busy} onClick={() => editManual()}>
              Add dish
            </Btn>
          </div>
          <p className="lede">
            Edit a dish or add a new one. Your saved drafts stay private until review and
            publication.
          </p>
        </div>
        <div className="owner-workspace-toolbar">
          <Btn kind="outlined" disabled={busy} onClick={() => setView('sources')}>
            Add menu sources
          </Btn>
          <Btn kind="text" disabled={busy} onClick={reload}>
            Reload saved work
          </Btn>
          {canPublish && (
            <Btn kind="outlined" disabled={busy} onClick={() => setView('publish')}>
              Review and publish
            </Btn>
          )}
        </div>
        <p>
          Saving these drafts does not change a live menu. Required confirmations and explicit
          publication stay separate.
        </p>
        <details className="card owner-saved-sources">
          <summary>Saved sources ({jobs.length})</summary>
          {jobs.length === 0 ? (
            <p>No menu sources yet.</p>
          ) : (
            <ul>
              {jobs.map((job) => (
                <li key={job.id}>
                  {job.source_type.toUpperCase()} source — {job.status}; {job.draft_count} dishes.{' '}
                  {['queued', 'running'].includes(job.status) && (
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setProcessingIds([job.id]);
                        setView('processing');
                      }}
                    >
                      View processing
                    </Button>
                  )}
                  {['failed', 'incomplete'].includes(job.status) && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(async (active) => {
                          const generation = viewGeneration.current;
                          await active.client.retryJob(
                            venueId,
                            job.id,
                            command('retry', [job.id, job.attempt_count]),
                          );
                          await load(active);
                          if (current(active) && generation === viewGeneration.current) {
                            setProcessingIds([job.id]);
                            setView('processing');
                          }
                        })
                      }
                    >
                      Retry source
                    </Button>
                  )}
                  {['queued', 'running'].includes(job.status) && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(async (active) => {
                          await active.client.cancelJob(venueId, job.id, command('cancel', job.id));
                          await load(active);
                        })
                      }
                    >
                      Cancel source
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {activeJobs.length > 0 && (
            <p role="status">
              {activeJobs.length} sources are waiting or processing. Reload to check their saved
              status. Other saved dishes remain available.
            </p>
          )}
          {jobs.length === 100 && (
            <p>Showing the latest 100 sources. Earlier saved dish drafts remain listed below.</p>
          )}
        </details>
        <MenuTable>
          {drafts.length === 0 ? (
            <p>No saved dishes yet.</p>
          ) : (
            <>
              {drafts
                .filter((draft) => !draft.removed_at)
                .map((draft) => {
                  const effective = reviewDishes.find((dish) => dish.id === draft.id);
                  return (
                    <div key={draft.id} className="mrow">
                      <SavedDishThumbnail
                        key={effective?.photoId}
                        draftId={draft.id}
                        photoId={effective?.photoId}
                        readPhoto={readRowPhoto}
                        reloadVersion={thumbnailReload}
                      />
                      <span className="dn">
                        {effective?.name ?? draft.name ?? 'Untitled dish'}
                        <small>
                          {draft.origin === 'manual' ? 'Manual draft' : 'Extracted draft'}
                        </small>
                      </span>
                      <span className="hidem">
                        {effective?.category ?? draft.category ?? 'Not set'}
                      </span>
                      <span className="hidem num">
                        {(effective?.priceAmount ?? draft.price_amount)
                          ? `${effective?.priceAmount ?? draft.price_amount} ${
                              effective?.priceCurrency ?? draft.price_currency ?? ''
                            }`
                          : // Printed price options (S7-VIS-05), never shown as a missing price.
                            (effective?.priceText ?? draft.price_text ?? '—')}
                      </span>
                      <span className="lab st" data-tone={dishStatusTone(draft.review_status)}>
                        {draft.review_status}
                      </span>
                      <span className="hidem">
                        <span className="lab st" data-tone={portionTone('review_in_dish')}>
                          Review in dish
                        </span>
                      </span>
                      <Btn
                        kind="outlined"
                        size="md"
                        disabled={
                          busy || !['pending', 'edited', 'accepted'].includes(draft.review_status)
                        }
                        onClick={() => openDraft(draft)}
                        aria-label={`Edit ${effective?.name ?? draft.name ?? 'untitled dish'}`}
                      >
                        Edit
                      </Btn>
                    </div>
                  );
                })}
            </>
          )}
        </MenuTable>
      </div>
    );
  const body = (
    <section
      className={`owner-menu-workspace${view === 'overview' ? ' owner-dashboard-content' : ''}`}
      aria-busy={busy}
    >
      {error && view !== 'edit' && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {reviewNotice}
      {profileUnavailable && (
        <p role="status">
          Restaurant details and setup status are temporarily unavailable. Saved menu work remains
          available.
        </p>
      )}
      {content}
    </section>
  );
  if (view === 'review') return content;
  if (view === 'edit' && section === 'menu' && editBack === null) return renderShell(body);
  return ['details', 'sources', 'url', 'photo', 'pdf', 'processing', 'edit', 'publish'].includes(
    view,
  ) ? (
    <OnboardingLayout
      restaurantName={shownName}
      // S13 (publish) draws its own Figma card, like Screen 9 (edit).
      bare={['photo', 'pdf', 'edit', 'publish'].includes(view)}
      accountActions={accountActions}
    >
      {error && view !== 'edit' && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {content}
    </OnboardingLayout>
  ) : (
    renderShell(body)
  );
}
