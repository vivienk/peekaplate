import type {
  ExtractionReviewSessionResponse,
  RestaurantProfile,
  RestaurantSetup,
} from '@peekaplate/contracts';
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
import { errorMessage, menuProcessingState, portionFailureMessage } from '../owner-menu/jobs';
import {
  type CalibrationPhoto,
  calibrationMatchesPhoto,
  readCalibrationPhoto,
} from '../owner-menu/portionCalibration';
import { Button } from '../ui';
import { FirstDashboardContent } from './FirstDashboard';
import { IngredientArtwork } from './IngredientArtwork';
import { type MenuSnapshot, menuSnapshot } from './menu-snapshot';
import { OwnerPublish } from './OwnerPublish';
import { draftToReviewDish } from './review/fromDishDraft';
import { ReviewDishes } from './review/MenuReview';
import { initialReview, isMenuReady } from './review/reviewDishes';
import { restaurantDetailsSavedMessage, restaurantDetailsSaver } from './workspace-api';
import '../onboarding/onboarding.css';
import './review/review.css';
import { useHeadingFocus } from '../onboarding/useHeadingFocus';

type Active = { client: OwnerMenuClient; controller: AbortController };
type Editing = {
  draft: DishDraft | null;
  id: string;
  form: DishForm;
  saved: string;
  session?: ExtractionReviewSessionResponse;
};
type AlternatePhotoValidation = 'checking' | 'ready' | { message: string };
type PendingAlternatePhoto = {
  file: File;
  key: string;
  confirmed: boolean;
  validation: AlternatePhotoValidation;
};
const CONFIRM_ALTERNATE_PHOTO = 'Confirm the three-quarter photo before saving.';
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

async function validateAlternatePhoto(file: File): Promise<AlternatePhotoValidation> {
  if (!validDishPhoto(file) || file.size > 4_000_000) {
    return { message: 'Choose a JPEG or PNG up to 4 MB.' };
  }
  try {
    const photo = await createImageBitmap(file);
    const { width, height } = photo;
    photo.close();
    return width > 2048 || height > 2048
      ? { message: 'Use a photo that is at most 2048 pixels wide and tall.' }
      : 'ready';
  } catch {
    return { message: 'This photo could not be opened. Choose a readable JPEG or PNG.' };
  }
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
  const urlAttempt = useRef<{ url: string; key: string } | null>(null);
  const photoAttempt = useRef<{ file: File; key: string } | null>(null);
  const photoPicker = useRef<HTMLInputElement>(null);
  const alternatePhotoPicker = useRef<HTMLInputElement>(null);
  const alternatePhotoConfirmation = useRef<HTMLInputElement>(null);
  const [jobs, setJobs] = useState<MenuJob[]>([]);
  const [drafts, setDrafts] = useState<DishDraft[]>([]);
  const [thumbnailReload, setThumbnailReload] = useState(0);
  const [reviews, setReviews] = useState<Record<string, ExtractionReviewSessionResponse>>({});
  const [reviewUnavailable, setReviewUnavailable] = useState(false);
  const [loaded, setLoaded] = useState(false);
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
  >(firstProfileStatus ? 'sources' : 'overview');
  useHeadingFocus(firstProfileStatus && !loaded ? 'loading' : view);
  const viewGeneration = useRef(0);
  const setView = useCallback((next: typeof view) => {
    viewGeneration.current++;
    setRawView(next);
  }, []);
  const [processingIds, setProcessingIds] = useState<string[]>([]);
  const [uploads, setUploads] = useState<MenuUpload[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const latestEditing = useRef(editing);
  latestEditing.current = editing;
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null);
  const [confirmedOriginalAngle, setConfirmedOriginalAngle] = useState<File | null>(null);
  const [pendingAlternatePhoto, setPendingAlternatePhoto] = useState<PendingAlternatePhoto | null>(
    null,
  );
  const [alternatePreview, setAlternatePreview] = useState<{
    key: File | string;
    url: string | null;
  } | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [calibrationPhoto, setCalibrationPhoto] = useState<
    (CalibrationPhoto & { draftId: string }) | undefined
  >(undefined);
  const [calibrationPhotoUnavailable, setCalibrationPhotoUnavailable] = useState(false);
  const [portionReview, setPortionReview] = useState<
    | {
        status: 'processing' | 'needs_review' | 'failed';
        previewUrl?: string;
        message?: string;
        approved?: boolean;
        reviewToken?: string;
      }
    | undefined
  >(undefined);
  const autoProcessedPhoto = useRef<File | null>(null);
  const [portionRequest, setPortionRequest] = useState<{
    draftId: string;
    photoId: string;
    editorGeneration: number;
    useOriginalAngle?: boolean;
  } | null>(null);
  // The dish form (S09) returns to where it was opened: S10 review or S06 source choice
  // (Rania, #213 review). null = opened from the Menu list, which it returns to.
  const [editBack, setEditBack] = useState<'review' | 'sources' | null>(null);
  // S05 opened with Back from S06 stays in onboarding: Save continues to S06 (Rania, #213).
  const [detailsFromSources, setDetailsFromSources] = useState(false);
  // S8: "Complete verification" shows the Menu verified pop-up; Go to dashboard leaves it.
  const [verified, setVerified] = useState(false);
  const [removed, setRemoved] = useState<{
    draft: DishDraft;
    dish: ReturnType<typeof draftToReviewDish>;
    index: number;
  } | null>(null);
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
          return current(active) ? image : null;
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
        setVerified(false);
        setJobs([]);
        setEditing(null);
        setPendingAlternatePhoto(null);
        setLoaded(false);
        setProfile(null);
        setDetails(null);
        setSetup(null);
        onSetupChange?.(null);
        onAccessFailure(reason.status === 401 ? 'signed_out' : 'denied');
      } else
        setError(
          reason instanceof OwnerMenuApiError
            ? reason.status === 409
              ? 'Saved data changed. Reload the workspace before trying again; your unsaved fields stay here.'
              : errorMessage(reason.code)
            : 'We could not complete that request. Try again.',
        );
    },
    [onAccessFailure, onSetupChange, onMenuChange],
  );
  const load = useCallback(
    async (active: Active) => {
      const generation = ++readGeneration.current;
      let metadata: [RestaurantProfile | null, RestaurantSetup] | null = null;
      const [profileRead, setupRead] = await Promise.allSettled([
        active.client.readProfile(venueId),
        active.client.readSetup(venueId),
      ]);
      for (const result of [profileRead, setupRead]) {
        if (
          result.status === 'rejected' &&
          result.reason instanceof OwnerMenuApiError &&
          [401, 403].includes(result.reason.status)
        )
          throw result.reason;
      }
      // A profile outage must not hide menu work, but neither request may swallow an auth denial.
      if (profileRead.status === 'fulfilled' && setupRead.status === 'fulfilled')
        metadata = [profileRead.value, setupRead.value];
      if (!current(active) || generation !== readGeneration.current) return;
      // #207: terminal status must not be paired with an earlier draft snapshot.
      const nextJobs = await active.client.listJobs(venueId);
      if (!current(active) || generation !== readGeneration.current) return;
      const nextDrafts = await active.client.listDrafts(venueId);
      const nextReviews: Record<string, ExtractionReviewSessionResponse> = {};
      let unavailable = false;
      for (const jobId of new Set(
        nextDrafts
          .filter(
            (draft) =>
              draft.origin !== 'manual' &&
              draft.review_status !== 'superseded' &&
              draft.review_status !== 'rejected',
          )
          .map((draft) => draft.job_id),
      )) {
        if (!jobId) continue;
        const job = nextJobs.find((item) => item.id === jobId);
        if (job && !['complete', 'incomplete'].includes(job.status)) {
          unavailable = true;
          continue;
        }
        try {
          nextReviews[jobId] = await active.client.openReviewSession(
            venueId,
            jobId,
            command('review-session', jobId),
          );
        } catch (reason) {
          if (
            reason instanceof OwnerMenuApiError &&
            (reason.status === 401 || reason.status === 403)
          )
            throw reason;
          unavailable = true;
        }
        if (!current(active) || generation !== readGeneration.current) return;
      }
      if (!current(active) || generation !== readGeneration.current) return;
      setReviews(nextReviews);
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
      setReviewUnavailable(unavailable);
      setJobs(nextJobs);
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
      onMenuChange?.(
        menuSnapshot(
          venueId,
          nextDrafts,
          nextReviews,
          unavailable || nextJobs.some((job) => ['queued', 'running'].includes(job.status)),
        ),
      );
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
    setPendingAlternatePhoto(null);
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

  const alternateValidation = pendingAlternatePhoto?.validation;
  const alternatePhotoIssue =
    typeof alternateValidation === 'object' ? alternateValidation.message : null;
  const alternatePhotoSource =
    alternateValidation === 'ready'
      ? pendingAlternatePhoto?.file
      : editing?.form.alternatePhoto?.photoId;
  const shownAlternate = alternatePreview?.key === alternatePhotoSource ? alternatePreview : null;
  const editingId = editing?.id;
  useEffect(() => {
    const active = runtime.current;
    if (!editingId || !alternatePhotoSource) return;
    let disposed = false;
    let objectUrl: string | null = null;
    const show = (blob: Blob) => {
      objectUrl = URL.createObjectURL(blob);
      setAlternatePreview({ key: alternatePhotoSource, url: objectUrl });
    };
    if (typeof alternatePhotoSource !== 'string') {
      show(alternatePhotoSource);
    } else if (active) {
      void active.client
        .readDraftPhoto(venueId, editingId, alternatePhotoSource)
        .then((blob) => {
          if (!disposed && current(active)) show(blob);
        })
        .catch(() => {
          if (!disposed && current(active))
            setAlternatePreview({ key: alternatePhotoSource, url: null });
        });
    }
    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setAlternatePreview(null);
    };
  }, [alternatePhotoSource, editingId, venueId, current]);
  // Opening the editor only reads saved previews. The explicit save-and-generate action
  // queues generation for the confirmed photo after its attachment is saved.
  useEffect(() => {
    const active = runtime.current;
    const draftId = editing?.id;
    const photoId = editing?.form.photoId;
    if (
      view !== 'edit' ||
      !active ||
      !draftId ||
      !photoId ||
      pendingPhoto ||
      pendingAlternatePhoto
    ) {
      setPortionReview(undefined);
      return;
    }
    const generate =
      portionRequest?.editorGeneration === viewGeneration.current &&
      portionRequest.draftId === draftId &&
      portionRequest.photoId === photoId;
    let disposed = false;
    let previewUrl: string | null = null;
    setPortionReview(generate ? { status: 'processing' } : undefined);
    const request = generate
      ? active.client.generateDraftPortion(
          venueId,
          draftId,
          photoId,
          portionRequest.useOriginalAngle,
        )
      : active.client.readDraftPortion(venueId, draftId, photoId);
    void request
      .then(async (result) => {
        if (!result || disposed || !current(active)) return;
        if (result.status === 'failed') {
          setPortionReview({
            status: 'failed',
            message:
              'Perspective normalization or composition unavailable. Your original photo is retained. If it already shows a three-quarter angle, confirm that here, or supply a same-serving reference photo.',
          });
          return;
        }
        if (!result.reviewToken) throw new Error('portion_review_unavailable');
        const blob = await active.client.readDraftPortionImage(
          venueId,
          draftId,
          photoId,
          result.reviewToken,
        );
        if (disposed || !current(active)) return;
        previewUrl = URL.createObjectURL(blob);
        setPortionReview({
          status: 'needs_review',
          previewUrl,
          approved: result.approved,
          reviewToken: result.reviewToken,
        });
      })
      .catch((reason: unknown) => {
        if (!disposed && current(active)) {
          setPortionReview({
            status: 'failed',
            message: portionFailureMessage(reason),
          });
        }
      });
    return () => {
      disposed = true;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [
    view,
    editing?.id,
    editing?.form.photoId,
    editing?.form.alternatePhoto?.photoId,
    pendingPhoto,
    pendingAlternatePhoto,
    venueId,
    current,
    portionRequest,
  ]);

  const dirty =
    (view === 'details' && detailsDirty) ||
    Boolean(
      editing &&
        (JSON.stringify(editing.form) !== editing.saved || pendingPhoto || pendingAlternatePhoto),
    );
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
    readGeneration.current++;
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
  // Adam's staging test: waiting for the full reload after each remove made deletes take 5-7 s and
  // silently ignored the next click. The removal response already carries the saved row, so the
  // list updates at once and the rest refreshes in the background. A later command supersedes this
  // read (readGeneration), and the server still rejects stale versions.
  const refreshLater = (active: Active) =>
    void load(active).catch((reason) => {
      if (current(active)) failure(reason);
    });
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
  const selectedJobs = jobs.filter((job) => processingIds.includes(job.id));
  const processing = menuProcessingState(selectedJobs);
  const selectedJobsLoaded =
    processingIds.length > 0 && selectedJobs.length === processingIds.length;
  useEffect(() => {
    if (view !== 'processing' || !selectedJobsLoaded) return;
    if (processing.phase === 'ready' || processing.phase === 'partial') {
      setView('review');
      setNotice(
        processing.phase === 'partial'
          ? 'Some sources could not be read fully. Review the dishes found, add missing dishes, or retry the source from Menu.'
          : 'We read your menu. Review each dish before you verify it.',
      );
    } else if (processing.phase === 'cancelled') {
      setView('list');
      setNotice('Processing cancelled. Previously saved dishes remain available.');
    }
  }, [view, selectedJobsLoaded, processing.phase, setView]);
  const editManual = (draft?: DishDraft) => {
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
    setPendingAlternatePhoto(null);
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
    if (!draft.job_id) return;
    void run(async (active) => {
      const generation = viewGeneration.current;
      const session = await active.client.openReviewSession(
        venueId,
        draft.job_id!,
        command('review-session', draft.job_id),
      );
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
      setPendingAlternatePhoto(null);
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
  const saveDish = (stayOnEditor = false, useOriginalAngle = false) => {
    if (!editing || running.current) return;
    if ((pendingPhoto || editing.form.photoId) && !licenseChecked) {
      setError('Confirm you have the right to use this photo.');
      return;
    }
    const alternate = pendingAlternatePhoto;
    if (alternate && alternate.validation !== 'ready') {
      document.getElementById('s09-alternate-picker')?.focus();
      return;
    }
    if (alternate && !alternate.confirmed) {
      setError(CONFIRM_ALTERNATE_PHOTO);
      alternatePhotoConfirmation.current?.focus();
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
          );
          if (!stillEditing()) return null;
          form = { ...form, photoId: photo.id };
        }
        if (!alternate || !form.photoId) return form;
        const photo = await active.client.uploadDraftPhoto(
          venueId,
          editing.id,
          alternate.file,
          alternate.key,
        );
        if (!stillEditing()) return null;
        if (photo.id === form.photoId) {
          setError('Choose a different photo for the three-quarter angle.');
          return null;
        }
        if (photo.verificationStatus !== 'verified') {
          await active.client.approveDraftPhoto(venueId, editing.id, photo.id, {
            commandId: command('review-alternate-photo', [editing.id, photo.id, alternate.key]),
          });
          if (!stillEditing()) return null;
        }
        return { ...form, alternatePhoto: { photoId: photo.id, sourcePhotoId: form.photoId } };
      };
      let photoId = editing.form.photoId;
      if (editing.form.origin === 'manual') {
        let saved = editing.draft;
        const saveManual = (form: DishForm, version: number) => {
          const input = manualSaveCommand(form, version, newCommandId());
          input.commandId = command('dish', [editing.id, input.expectedVersion, input.fields]);
          return active.client.saveManualDraft(venueId, editing.id, input);
        };
        // A new draft must exist before photos can be uploaded to it.
        if (!saved && pendingPhoto) {
          saved = await saveManual(editing.form, 0);
          if (!stillEditing()) return;
          const form = keepSuggestionMarkers(editing.form, dishFromManualDraft(saved));
          setEditing({ ...editing, draft: saved, form, saved: JSON.stringify(form) });
        }
        const savedForm = await withSelectedPhotos(editing.form);
        if (!savedForm) return;
        saved = await saveManual(savedForm, saved?.draft_version ?? 0);
        if (!stillEditing()) return;
        const form = keepSuggestionMarkers(editing.form, dishFromManualDraft(saved));
        setPendingPhoto(null);
        setEditing({ ...editing, draft: saved, form, saved: JSON.stringify(form) });
        photoId = form.photoId;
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
          photoId = form.photoId;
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
      if (alternate) setPendingAlternatePhoto(null);
      if (stayOnEditor && photoId)
        setPortionRequest({ draftId: editing.id, photoId, editorGeneration, useOriginalAngle });
      await load(active);
      if (!stillEditing()) return;
      // An extracted dish counts as reviewed once it is saved with both boxes ticked.
      if (editing.form.origin === 'extracted' && reviewChecked)
        setReviewedIds((ids) => new Set(ids).add(editing.id));
      setNotice('Draft saved. This has not approved or published your menu.');
      // Normal Continue to review retains the authored S09 -> S10 navigation.
      if (!stayOnEditor) {
        setEditing(null);
        setPendingPhoto(null);
        setEditBack(null);
        setView('review');
      }
    });
  };

  // Start once after the single upload's rights confirmation. Failed runs retain
  // the photo and use the explicit retry control, never an automatic paid loop.
  useEffect(() => {
    if (
      view !== 'edit' ||
      !pendingPhoto ||
      !licenseChecked ||
      busy ||
      running.current ||
      !editing?.form.name.trim() ||
      Boolean(editing.form.aiIng?.length || editing.form.aiAlg?.length) ||
      Boolean(
        pendingAlternatePhoto &&
          (!pendingAlternatePhoto.confirmed || pendingAlternatePhoto.validation !== 'ready'),
      ) ||
      autoProcessedPhoto.current === pendingPhoto
    )
      return;
    autoProcessedPhoto.current = pendingPhoto;
    saveDish(
      true,
      confirmedOriginalAngle === pendingPhoto &&
        !pendingAlternatePhoto &&
        !editing.form.alternatePhoto,
    );
  }, [
    view,
    pendingPhoto,
    pendingAlternatePhoto,
    confirmedOriginalAngle,
    licenseChecked,
    busy,
    editing?.form.name,
    editing?.form.aiIng,
    editing?.form.aiAlg,
  ]);

  const reviewDrafts = drafts.filter(
    (draft) => !draft.removed_at && !['rejected', 'superseded'].includes(draft.review_status),
  );
  const reviewDishes = reviewDrafts.map((draft) => {
    const session = draft.job_id ? reviews[draft.job_id] : undefined;
    const item = session?.items.find(
      (candidate) => candidate.candidate.candidate_id === draft.candidate_id,
    );
    const dish = draftToReviewDish(draft, session?.extractionResult.extraction_id, item);
    return reviewedIds.has(draft.id) ? { ...dish, reviewed: true } : dish;
  });
  const reviewNotice = reviewUnavailable ? (
    <p role="status">
      Some extracted reviews could not be loaded. Other saved dishes remain available. Reload after
      processing or recovery.
    </p>
  ) : null;
  const completeVerification = () =>
    void run(async (active) => {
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
  if (!loaded) {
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
  const activeJobs = jobs.filter((job) => ['queued', 'running'].includes(job.status));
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
        {reviewNotice}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <ReviewDishes
          restaurantName={shownName}
          state={{
            ...initialReview(reviewDishes),
            removed: removed ? { dish: removed.dish, index: removed.index } : null,
            notice: removed ? 'removed' : null,
          }}
          onRemoveDish={(id) =>
            void run(async (active) => {
              const draft = reviewDrafts.find((value) => value.id === id);
              const dish = reviewDishes.find((value) => value.id === id);
              if (!draft || !dish) return;
              const input = {
                expectedDraftVersion: draft.draft_version!,
                expectedRemovalVersion: draft.removal_version ?? 0,
                removed: true,
              };
              const saved = await active.client.setDraftRemoval(venueId, id, {
                ...input,
                commandId: command('remove', [id, input]),
              });
              if (!current(active)) return;
              setRemoved({ draft: saved, dish, index: reviewDrafts.indexOf(draft) });
              setVerified(false);
              setDrafts((rows) => rows.map((row) => (row.id === id ? saved : row)));
              refreshLater(active);
            })
          }
          onUndoRemove={() =>
            void run(async (active) => {
              if (!removed) return;
              const draft = removed.draft;
              const input = {
                expectedDraftVersion: draft.draft_version!,
                expectedRemovalVersion: draft.removal_version!,
                removed: false,
              };
              const saved = await active.client.setDraftRemoval(venueId, draft.id, {
                ...input,
                commandId: command('restore', [draft.id, input]),
              });
              if (!current(active)) return;
              setRemoved(null);
              setDrafts((rows) => rows.map((row) => (row.id === draft.id ? saved : row)));
              refreshLater(active);
            })
          }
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
          verified={verified}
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
          onCancel={() =>
            void run(async (active) => {
              const generation = viewGeneration.current;
              for (const job of jobs.filter(
                (job) =>
                  processingIds.includes(job.id) && ['queued', 'running'].includes(job.status),
              ))
                await active.client.cancelJob(venueId, job.id, command('cancel', job.id));
              await load(active);
              if (current(active) && generation === viewGeneration.current) setView('list');
            })
          }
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
          {...(portionReview ? { portionReview } : {})}
          onGeneratePortion={(useOriginalAngle = false) => {
            if (
              !licenseChecked ||
              (!pendingPhoto && !editing.form.photoId) ||
              portionReview?.status === 'processing'
            )
              return;
            if (useOriginalAngle && (editing.form.alternatePhoto || pendingAlternatePhoto)) return;
            saveDish(
              true,
              useOriginalAngle ||
                Boolean(
                  pendingPhoto &&
                    pendingPhoto === confirmedOriginalAngle &&
                    !pendingAlternatePhoto &&
                    !editing.form.alternatePhoto,
                ),
            );
          }}
          allowOriginalAngle={!editing.form.alternatePhoto && !pendingAlternatePhoto}
          onApprovePortion={() => {
            const id = editing.id;
            const photoId = editing.form.photoId;
            if (
              !photoId ||
              pendingPhoto ||
              pendingAlternatePhoto ||
              portionReview?.status !== 'needs_review' ||
              !portionReview.reviewToken
            )
              return;
            void run(async (active) => {
              await active.client.approveDraftPortion(
                venueId,
                id,
                photoId,
                portionReview!.reviewToken!,
              );
              if (current(active)) {
                setPortionReview((previous) =>
                  previous?.status === 'needs_review' ? { ...previous, approved: true } : previous,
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
                    setPendingAlternatePhoto(null);
                    if (error === CONFIRM_ALTERNATE_PHOTO) setError(null);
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
          alternatePhoto={
            (pendingPhoto || editing.form.photoId) && (
              <div className="s09-alternate-photo">
                <h3>Three-quarter photo (optional)</h3>
                <p id="s09-alternate-hint">
                  Add a real photo of the same serving from a three-quarter angle. JPEG or PNG, up
                  to 4 MB and 2048 pixels per side.
                </p>
                {pendingPhoto && !alternatePhotoSource && (
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmedOriginalAngle === pendingPhoto}
                      onChange={(event) =>
                        setConfirmedOriginalAngle(event.target.checked ? pendingPhoto : null)
                      }
                    />{' '}
                    My original photo already shows a three-quarter angle.
                  </label>
                )}
                {shownAlternate?.url ? (
                  <div className="s09-photo has">
                    <img src={shownAlternate.url} alt="Three-quarter dish photo" />
                  </div>
                ) : alternatePhotoSource ? (
                  <p role="status">
                    {shownAlternate ? 'Three-quarter photo preview unavailable.' : 'Loading photo…'}
                  </p>
                ) : null}
                <Btn
                  id="s09-alternate-picker"
                  type="button"
                  size="md"
                  aria-describedby={
                    alternatePhotoIssue ? 's09-alternate-file-error' : 's09-alternate-hint'
                  }
                  onClick={() => alternatePhotoPicker.current?.click()}
                >
                  {alternatePhotoSource ? 'Replace three-quarter photo' : 'Add three-quarter photo'}
                </Btn>
                <input
                  ref={alternatePhotoPicker}
                  aria-label="Three-quarter photo"
                  aria-describedby={
                    alternatePhotoIssue ? 's09-alternate-file-error' : 's09-alternate-hint'
                  }
                  aria-invalid={Boolean(alternatePhotoIssue) || undefined}
                  className="pp-onboard-hidden-input"
                  type="file"
                  accept="image/jpeg,image/png"
                  onChange={(event) => {
                    const selected = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!selected) return;
                    const file = typedMenuFile(selected);
                    const key = newIdempotencyKey();
                    setError(null);
                    setPendingAlternatePhoto({
                      file,
                      key,
                      confirmed: false,
                      validation: 'checking',
                    });
                    void validateAlternatePhoto(file).then((validation) => {
                      setPendingAlternatePhoto((pending) =>
                        pending?.key === key ? { ...pending, validation } : pending,
                      );
                    });
                  }}
                />
                {alternateValidation === 'checking' && <p role="status">Checking photo…</p>}
                {alternatePhotoIssue && (
                  <p id="s09-alternate-file-error" className="pp-field__error" role="alert">
                    {alternatePhotoIssue}
                  </p>
                )}
                {(alternatePhotoSource || pendingAlternatePhoto) && (
                  <Btn
                    type="button"
                    kind="text"
                    size="md"
                    onClick={() => {
                      if (pendingAlternatePhoto) {
                        setPendingAlternatePhoto(null);
                        setError(null);
                      } else {
                        setEditing({ ...editing, form: { ...editing.form, alternatePhoto: null } });
                      }
                    }}
                  >
                    {pendingAlternatePhoto
                      ? 'Discard selected three-quarter photo'
                      : 'Remove three-quarter photo'}
                  </Btn>
                )}
                {pendingAlternatePhoto?.validation === 'ready' && (
                  <>
                    <label className="s09-check">
                      <input
                        ref={alternatePhotoConfirmation}
                        type="checkbox"
                        checked={pendingAlternatePhoto.confirmed}
                        aria-invalid={error === CONFIRM_ALTERNATE_PHOTO || undefined}
                        aria-describedby={
                          error === CONFIRM_ALTERNATE_PHOTO ? 's09-alternate-error' : undefined
                        }
                        onChange={(event) => {
                          const confirmed = event.currentTarget.checked;
                          setPendingAlternatePhoto({ ...pendingAlternatePhoto, confirmed });
                          if (confirmed && error === CONFIRM_ALTERNATE_PHOTO) setError(null);
                        }}
                      />
                      <span>
                        I have the right to use this three-quarter photo and confirm it is a real
                        photo of the same dish and serving.
                      </span>
                    </label>
                    {error === CONFIRM_ALTERNATE_PHOTO && (
                      <p id="s09-alternate-error" className="pp-field__error" role="alert">
                        {error}
                      </p>
                    )}
                  </>
                )}
              </div>
            )
          }
          onChange={(form) => {
            if (!busy) {
              setEditing({ ...editing, form });
              setReviewChecked(false);
            }
          }}
          onSave={saveDish}
          busy={busy}
          error={error === CONFIRM_ALTERNATE_PHOTO ? null : error}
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
              setPendingAlternatePhoto(null);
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
                        {effective?.priceAmount ?? draft.price_amount ?? '—'}{' '}
                        {effective?.priceCurrency ?? draft.price_currency ?? ''}
                      </span>
                      <span className="lab st">{draft.review_status}</span>
                      <span className="hidem">
                        <span className="lab st">Review in dish</span>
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
  const artwork = (
    <IngredientArtwork
      key={`${actorId}:${venueId}`}
      apiBase={apiBase}
      venueId={venueId}
      jobIds={jobs
        .filter((job) => job.status === 'complete' || job.status === 'incomplete')
        .map((job) => job.id)
        .sort()
        .join(',')}
      getAccessToken={getAccessToken}
      onAccessFailure={onAccessFailure}
    />
  );
  if (view === 'review')
    return (
      <>
        {content}
        {artwork}
      </>
    );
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
    renderShell(
      <>
        {body}
        {artwork}
      </>,
    )
  );
}
