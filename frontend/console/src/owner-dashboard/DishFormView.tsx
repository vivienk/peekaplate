// S09 presentation extracted from #172, with the same authored markup and tokens.
// Demo fixtures/providers are supplied by menu.tsx; the signed-in adapter supplies persisted data.
import { parseServingCountInput } from '@peekaplate/contracts/portion';
import type { PortionSurface } from '@peekaplate/ui/portion-surface';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { TextField } from '../foundations/TextField';
import { PortionSurfacePreview } from '../owner-menu/PortionSurfacePreview';
import { CategoryField, DietaryField, mergeCategories } from './category-field';
import { Btn, Icon } from './controls';
import type { MenuItem } from './data';
import type { EditState } from './menu';
import { DishFormFrame } from './menu-presentation';

export const priceInput = (raw: string) => {
  const [whole = '', ...rest] = raw.replace(/[^\d.]/g, '').split('.');
  return rest.length ? `${whole}.${rest.join('').slice(0, 2)}` : whole;
};

export function DishFormView({
  ed,
  setEd,
  orig,
  cancel,
  toReview,
  requireReviewBox = false,
  categories,
  onAddCategory,
  imageFor,
  onSelectPhoto,
  suggestIngredients,
  suggestAllergens,
  draftDescription,
  descriptionActionLabel = 'Draft with AI',
  allergenLabel,
  detectAllergens,
  ingredientsInDescription,
  allergenNotes,
  currency = 'USD',
  allowZeroPrice = false,
  busy = false,
  error,
  sourceNote,
  evidence,
  photo,
  portionCalibrationControl,
  portionReview,
  onApprovePortion,
  onGeneratePortion,
  onReloadPortion,
  onUseGeneratedPortion,
}: {
  ed: Extract<EditState, { step: 'form' | 'review' }>;
  setEd: (e: EditState, pendingAllergenCodes?: readonly string[]) => void;
  orig: MenuItem | null;
  cancel: () => void;
  toReview: () => void;
  /** Onboarding (S9 -> S10) always requires the review checkbox. */
  requireReviewBox?: boolean;
  categories: readonly string[];
  /** Keeps a new category for the page, so the next Add or Edit form offers it too. */
  onAddCategory?: (category: string) => void;
  imageFor: (dish: MenuItem) => string | null | undefined;
  onSelectPhoto: (file: File) => void;
  suggestIngredients?: (name: string) => Promise<string[]>;
  suggestAllergens?: (name: string, ingredients: string[]) => Promise<string[]>;
  draftDescription?: (name: string, ingredients: string[]) => Promise<string>;
  descriptionActionLabel?: string;
  /** Maps a typed allergen to the value to store, or explains why it cannot be added. */
  allergenLabel?: (text: string) => { value: string } | { error: string };
  /** Allergens named by ingredients, proposed for review; a plain word match, no AI. */
  detectAllergens?: (ingredients: readonly string[]) => { allergen: string; ingredient: string }[];
  /** Ingredients written in the description but missing from the list; a plain split, no AI. */
  ingredientsInDescription?: (description: string, existing: readonly string[]) => string[];
  /** Notes for ingredients that point to an allergen with no supported code (gluten, molluscs). */
  allergenNotes?: (ingredients: readonly string[]) => string[];
  currency?: string;
  allowZeroPrice?: boolean;
  busy?: boolean;
  error?: string | null;
  sourceNote?: ReactNode;
  evidence?: ReactNode;
  photo?: ReactNode;
  portionCalibrationControl?: ReactNode;
  /** Private owner-only preview, never public publication evidence. */
  portionReview?: {
    status: 'uploading' | 'loading' | 'unavailable' | 'processing' | 'needs_review' | 'failed';
    previewUrl?: string;
    surface?: PortionSurface;
    message?: string;
    approved?: boolean;
    approvalBlocked?: boolean;
  };
  onApprovePortion?: () => void;
  onGeneratePortion?: () => void;
  onReloadPortion?: () => void;
  onUseGeneratedPortion?: () => void;
}) {
  const [readySurface, setReadySurface] = useState<PortionSurface | null>(null);
  const dr = ed.draft;
  const awaitingReview = portionReview?.status === 'needs_review' && !portionReview.approved;
  const showRightsHint = Boolean(dr.upload && !dr.rights);
  const latest = useRef(ed);
  latest.current = ed;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stillCurrent = () => mounted.current && latest.current === ed;
  const [errs, setErrs] = useState<Record<string, string>>({});
  // Categories offered in the Category field: the page's, plus the dish's own and any the owner adds.
  const [cats, setCats] = useState<string[]>(() => mergeCategories(categories, [dr.cat]));
  const [aiDraft, setAiDraft] = useState<string | null>(null);
  const [ingText, setIngText] = useState('');
  const [algText, setAlgText] = useState('');
  const pendingText = useRef({ ingText, algText });
  pendingText.current = { ingText, algText };
  const pendingAllergens = useRef(new Set<string>());
  pendingAllergens.current = new Set(
    [...pendingAllergens.current].filter((code) => dr.aiAlg.includes(code)),
  );

  const [algError, setAlgError] = useState('');
  const [ingError, setIngError] = useState('');
  const [suggestionError, setSuggestionError] = useState('');
  const [algNote, setAlgNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (p: Partial<MenuItem>) => {
    const draft = { ...dr, ...p };
    const { ingText, algText } = pendingText.current;
    const pendingCodes = (detectAllergens?.([ingText, algText]) ?? [])
      .map(({ allergen }) => allergen)
      .filter(
        (code) =>
          draft.aiAlg.includes(code) &&
          (draft.algFrom?.[code] || pendingAllergens.current.has(code)),
      );
    for (const code of pendingCodes) pendingAllergens.current.add(code);
    setEd({ ...ed, draft }, pendingCodes);
  };
  // Any AI suggestion needs a fresh review.
  const setAi = (p: Partial<MenuItem>) => set({ ...p, aiUsed: true, aiReviewed: false });
  const check = (d: MenuItem) => {
    const er: Record<string, string> = {};
    if (d.name.trim().length < 2) er['f-name'] = 'Enter a dish name';
    if (!d.cat) er['f-cat'] = 'Select a category';
    if (
      !/^\d+(\.\d{1,2})?$/.test(String(d.price).trim()) ||
      !(allowZeroPrice ? Number(d.price) >= 0 : Number(d.price) > 0)
    )
      er['f-price'] = 'Enter a valid price';
    if (parseServingCountInput(d.size) === undefined)
      er['f-size'] = 'Enter a whole number of people from 1 to 100';
    if (d.ing.length < 1) er['f-ing'] = 'Add at least one ingredient';
    // A photo is required (Jeffin, 14 Nov): an uploaded one or the dish's existing photo.
    if (!imageFor(d)) er['f-photo'] = 'Add a photo of the dish';
    if (d.upload && !d.rights) er['f-rights'] = 'Confirm you have the right to use this photo';
    if ((requireReviewBox || d.aiUsed) && !d.aiReviewed)
      er['f-ai'] = 'Confirm you reviewed the dish details';
    return er;
  };
  const ready = Object.keys(check(dr)).length === 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    // The review box is required first: Enter in a field cannot skip it.
    if (requireReviewBox && !dr.aiReviewed) {
      setErrs(check(dr));
      document.getElementById('f-ai')?.focus();
      return;
    }
    const er = check(dr);
    setErrs(er);
    const first = Object.keys(er)[0];
    if (first) {
      setTimeout(() => {
        document.getElementById('errsum')?.scrollIntoView({ block: 'center' });
        document.getElementById(first)?.focus();
      }, 0);
      return;
    }
    toReview();
  };
  // Errors clear as the owner fixes each field.
  const err = (id: string) => (errs[id] && check(dr)[id] ? errs[id] : undefined);
  const showErrs = Object.keys(errs).some((id) => err(id));
  // TextField takes error only when there is one.
  const errOf = (id: string) => {
    const e = err(id);
    return e ? { error: e } : {};
  };
  // Same error line as TextField, for the fields TextField cannot hold (select, checkbox).
  const fieldErr = (id: string) =>
    err(id) && (
      <p className="pp-field__error" id={`${id}-error`}>
        <span className="pp-visually-hidden">Error: </span>
        {err(id)}
      </p>
    );
  // A repeat is not added again, and the owner is told why instead of nothing happening.
  const addTo = (
    key: 'ing' | 'alg',
    text: string,
    clear: () => void,
    warn: (message: string) => void,
    typed = text,
    also: Partial<MenuItem> = {},
  ): boolean => {
    const t = text.trim();
    if (!t) return false;
    const existing = dr[key].find((x) => x.toLowerCase() === t.toLowerCase());
    if (existing) {
      const asTyped = typed.trim();
      warn(
        asTyped.toLowerCase() === existing.toLowerCase()
          ? `“${existing}” is already in the list.`
          : `“${asTyped}” is already in the list as ${existing}.`,
      );
      return false;
    }
    set({ [key]: [...dr[key], t], ...also });
    clear();
    return true;
  };
  // Allergens an ingredient names, not already listed. They are added as proposals with the
  // dashed tag, so the review box must be ticked before the dish can continue.
  const newAllergens = (ingredients: readonly string[]) => {
    const found = (detectAllergens?.(ingredients) ?? []).filter(
      (f) => !dr.alg.includes(f.allergen),
    );
    return found.filter((f, i) => found.findIndex((g) => g.allergen === f.allergen) === i);
  };
  // Each suggestion records every ingredient that suggested it, so removing those ingredients
  // (or the description they came from) also removes the suggestion.
  const sourcesOf = (ingredients: readonly string[], codes: readonly string[]) => {
    const sources: Record<string, string[]> = {};
    for (const item of ingredients)
      for (const f of detectAllergens?.([item]) ?? [])
        if (codes.includes(f.allergen))
          sources[f.allergen] = [...(sources[f.allergen] ?? []), item];
    return sources;
  };
  const changePendingText = (field: 'ingText' | 'algText', text: string) => {
    const next = { ...pendingText.current, [field]: text };
    pendingText.current = next;
    if (field === 'ingText') setIngText(text);
    else setAlgText(text);
    const supported = new Set(
      (detectAllergens?.([...dr.ing, dr.desc, next.ingText, next.algText]) ?? []).map(
        (match) => match.allergen,
      ),
    );
    const stale = new Set(
      [...pendingAllergens.current].filter(
        (code) => dr.aiAlg.includes(code) && !supported.has(code),
      ),
    );
    if (!stale.size) return;
    setAlgNote('');
    set({
      alg: dr.alg.filter((code) => !stale.has(code)),
      aiAlg: dr.aiAlg.filter((code) => !stale.has(code)),
    });
  };
  const proposeAllergens = (
    found: { allergen: string }[],
    from: readonly string[],
  ): Partial<MenuItem> => {
    const codes = found.map((f) => f.allergen);
    return codes.length
      ? {
          alg: [...dr.alg, ...codes],
          aiAlg: [...dr.aiAlg, ...codes],
          algFrom: { ...dr.algFrom, ...sourcesOf(from, codes) },
          aiUsed: true,
          aiReviewed: false,
        }
      : {};
  };
  const suggestedNote = (codes: string[], because: string) =>
    `Suggested ${listText(codes)} because ${because} may contain ${codes.length > 1 ? 'them' : 'it'}. Check before you continue.`;
  const listText = (items: string[]) =>
    items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  const onEnter = (add: () => void) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      add();
    }
  };
  // Tag 2324:15403; suggestions (AI or word match) keep the dashed tag until the owner reviews them.
  const tags = (label: string, items: string[], aiItems: string[], remove: (t: string) => void) =>
    items.length > 0 && (
      <ul className="tags" aria-label={label}>
        {items.map((t) => {
          const ai = aiItems.includes(t);
          return (
            <li key={t} className={`tag${ai ? ' ai' : ''}`}>
              {t}
              {ai && (
                <span className="ai-mark" title="Suggested. Check it before you continue.">
                  Suggested
                </span>
              )}
              <button type="button" aria-label={`Remove ${t}`} onClick={() => remove(t)}>
                <Icon n="x" s={12} />
              </button>
            </li>
          );
        })}
      </ul>
    );
  const addIng = () => {
    const item = ingText.trim();
    const found = newAllergens([item]);
    const added = addTo(
      'ing',
      ingText,
      () => setIngText(''),
      setIngError,
      ingText,
      proposeAllergens(found, [item]),
    );
    if (added)
      setAlgNote(
        [
          found.length
            ? suggestedNote(
                found.map((f) => f.allergen),
                `“${item}”`,
              )
            : '',
          ...(allergenNotes?.([item]) ?? []),
        ]
          .filter(Boolean)
          .join(' '),
      );
  };
  const addAlg = () => {
    if (!algText.trim()) return;
    const mapped = allergenLabel?.(algText);
    if (mapped && 'error' in mapped) {
      setAlgError(mapped.error);
      return;
    }
    setAlgError('');
    addTo('alg', mapped?.value ?? algText, () => setAlgText(''), setAlgError, algText);
  };
  return (
    <form className="s09" onSubmit={submit} noValidate aria-busy={busy}>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <DishFormFrame
          title={orig ? 'Edit dish' : 'Add dish'}
          aside={
            <>
              <section className="card s09-sidecard" aria-labelledby="s09-photo">
                <h2 id="s09-photo" className="s09-req">
                  Photo<span className="pp-visually-hidden"> (required)</span>
                </h2>
                {photo ?? (
                  <>
                    <div className={`s09-photo${imageFor(dr) ? ' has' : ''}`}>
                      {imageFor(dr) ? (
                        <img
                          src={imageFor(dr) ?? undefined}
                          alt={dr.name ? `${dr.name} photo` : 'Dish photo'}
                        />
                      ) : (
                        <span>No photo yet</span>
                      )}
                    </div>
                    <input
                      ref={fileRef}
                      id="f-photo-file"
                      type="file"
                      accept="image/jpeg,image/png"
                      className="sr"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) onSelectPhoto(f);
                      }}
                    />
                    <Btn
                      id="f-photo"
                      kind="outlined"
                      size="md"
                      type="button"
                      aria-describedby={err('f-photo') ? 'f-photo-error' : undefined}
                      onClick={() => fileRef.current?.click()}
                    >
                      {imageFor(dr) ? 'Replace photo' : 'Upload photo'}
                    </Btn>
                  </>
                )}
                {fieldErr('f-photo')}
                {dr.upload && (
                  <div className="pp-field">
                    <label className="s09-check" htmlFor="f-rights">
                      <input
                        id="f-rights"
                        type="checkbox"
                        checked={dr.rights}
                        aria-invalid={err('f-rights') ? true : undefined}
                        aria-describedby={err('f-rights') ? 'f-rights-error' : undefined}
                        onChange={(e) => set({ rights: e.target.checked })}
                      />
                      <span>I have the right to use this photo.</span>
                    </label>
                    {fieldErr('f-rights')}
                  </div>
                )}
              </section>
              <section className="card s09-sidecard s09-sidecard--25d" aria-labelledby="s09-25d">
                <h2 id="s09-25d">2.5D preview</h2>
                {onGeneratePortion && (
                  <p>We generate a three-quarter view from your photo for you to review.</p>
                )}
                {onGeneratePortion && awaitingReview && (
                  <p>To get a different angle, upload a different photo.</p>
                )}
                {onGeneratePortion &&
                  !awaitingReview &&
                  (!portionReview?.approved || !portionReview.surface) && (
                    <>
                      <Btn
                        kind="outlined"
                        size="md"
                        type="button"
                        disabled={
                          busy ||
                          !dr.upload ||
                          !dr.rights ||
                          portionReview?.status === 'uploading' ||
                          portionReview?.status === 'processing'
                        }
                        aria-describedby={showRightsHint ? 'f-rights-hint' : undefined}
                        onClick={() => onGeneratePortion()}
                      >
                        {portionReview?.approved && !portionReview.surface
                          ? 'Generate depth preview'
                          : 'Generate 2.5D preview'}
                      </Btn>
                      {showRightsHint && (
                        <p id="f-rights-hint">
                          Confirm you have the right to use this photo to generate a preview.
                        </p>
                      )}
                    </>
                  )}
                {portionReview?.approvalBlocked && portionReview.status === 'needs_review' && (
                  <p>
                    {onUseGeneratedPortion
                      ? portionReview.approved
                        ? 'This dish still uses its saved alternate photo. Switch to this generated 2.5D preview and save the dish to use it.'
                        : 'This dish still uses its saved alternate photo. Switch to this generated 2.5D preview, save the dish, then reopen to approve it.'
                      : portionReview.approved
                        ? 'Continue to review saves this dish with the generated 2.5D preview.'
                        : 'Continue to review saves this photo and all your dish edits. Then reopen the dish to approve its 2.5D preview.'}
                  </p>
                )}
                {portionReview?.status === 'needs_review' && portionReview.previewUrl ? (
                  <>
                    <div className="s09-photo has">
                      <img
                        src={portionReview.previewUrl}
                        alt={`Review-only 2.5D preview of ${dr.name || 'this dish'}`}
                      />
                    </div>
                    {portionReview.surface && (
                      <PortionSurfacePreview
                        surface={portionReview.surface}
                        onReady={(ready) => setReadySurface(ready ? portionReview.surface! : null)}
                      />
                    )}
                    <span className={`s09-chip${portionReview.approved ? ' good' : ''}`}>
                      {portionReview.approved ? 'Approved for publication review' : 'Needs review'}
                    </span>
                    <p>
                      This generated image remains private until the menu is published with the
                      approved portion assets.
                    </p>
                    {onUseGeneratedPortion && (
                      <Btn
                        kind="outlined"
                        size="md"
                        type="button"
                        onClick={onUseGeneratedPortion}
                        disabled={busy}
                      >
                        Use generated 2.5D preview
                      </Btn>
                    )}
                    {!portionReview.approved && onApprovePortion && (
                      <Btn
                        kind="outlined"
                        size="md"
                        type="button"
                        onClick={onApprovePortion}
                        disabled={
                          busy ||
                          portionReview.approvalBlocked ||
                          (!!portionReview.surface && readySurface !== portionReview.surface)
                        }
                      >
                        Approve 2.5D preview
                      </Btn>
                    )}
                  </>
                ) : (
                  <>
                    <span className="s09-chip">
                      {portionReview?.status === 'uploading'
                        ? 'Uploading photo'
                        : portionReview?.status === 'processing'
                          ? 'Processing'
                          : portionReview?.status === 'loading'
                            ? 'Loading saved preview'
                            : portionReview?.status === 'unavailable'
                              ? 'Preview unavailable'
                              : portionReview?.status === 'failed'
                                ? 'Failed'
                                : 'Not available'}
                    </span>
                    {/* The S07 upload bar (onboarding.css): generation reports no percentage, so it
                        runs while processing and turns red, full width, when it fails. */}
                    {(portionReview?.status === 'uploading' ||
                      portionReview?.status === 'processing' ||
                      portionReview?.status === 'failed') && (
                      <div
                        className={`pp-onboard-progress s09-25d-progress ${
                          portionReview.status === 'failed'
                            ? 's09-25d-progress--failed'
                            : 'pp-onboard-progress--running'
                        }`}
                        role="progressbar"
                        aria-label="2.5D preview processing"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={portionReview.status === 'failed' ? 100 : undefined}
                      >
                        <span className="pp-onboard-progress__fill" />
                      </div>
                    )}
                    <p
                      role={
                        portionReview?.status === 'failed' ||
                        portionReview?.status === 'unavailable'
                          ? 'alert'
                          : 'status'
                      }
                    >
                      {portionReview?.message ??
                        (portionReview?.status === 'uploading'
                          ? 'Uploading your photo for the 2.5D preview. Your dish edits stay here.'
                          : portionReview?.status === 'processing'
                            ? 'Preparing the 2.5D preview from the dish photo.'
                            : portionReview?.status === 'loading'
                              ? 'Loading the saved preview. Your edits stay here.'
                              : 'The original dish photo remains the View Portion fallback until an approved 2.5D preview is published.')}
                    </p>
                    {portionReview?.status === 'unavailable' && onReloadPortion && (
                      <Btn
                        kind="outlined"
                        size="md"
                        type="button"
                        onClick={onReloadPortion}
                        disabled={busy}
                      >
                        Retry loading preview
                      </Btn>
                    )}
                  </>
                )}
              </section>
              {evidence}
            </>
          }
        >
          {sourceNote}
          {(error || suggestionError) && <p role="alert">{error || suggestionError}</p>}
          {showErrs && (
            <div id="errsum" role="alert" className="s09-errmsg">
              <Icon n="warn" s={24} />
              <b>Please correct the highlighted errors</b>
            </div>
          )}
          <TextField
            id="f-name"
            label="Dish name"
            required
            value={dr.name}
            {...errOf('f-name')}
            onChange={(e) => set({ name: e.target.value })}
          />
          <div className="s09-row3">
            <div>
              <CategoryField
                id="f-cat"
                value={dr.cat}
                categories={cats}
                error={err('f-cat')}
                onSelect={(cat) => set({ cat })}
                onAddCategory={(cat) => {
                  setCats((list) => mergeCategories(list, [cat]));
                  onAddCategory?.(cat);
                }}
              />
              {fieldErr('f-cat')}
            </div>
            <TextField
              id="f-price"
              label={`Price (${currency})`}
              required
              inputMode="decimal"
              value={dr.price}
              {...errOf('f-price')}
              onChange={(e) => set({ price: priceInput(e.target.value) })}
            />
            <TextField
              id="f-size"
              label="Serving size (people)"
              hint="How many people this dish serves: 1 for one person, 2 for two."
              placeholder="1 or 2"
              type="number"
              min={1}
              max={100}
              step={1}
              required
              value={dr.size}
              {...errOf('f-size')}
              onChange={(e) => set({ size: e.target.value })}
            />
          </div>
          {portionCalibrationControl}
          <div className="s09-desc">
            <div className="pp-field">
              <label className="pp-field__label" htmlFor="f-desc">
                Description
              </label>
              <textarea
                id="f-desc"
                rows={4}
                className="pp-input s09-textarea"
                placeholder="Add description if available..."
                value={dr.desc}
                onChange={(e) => {
                  setAlgNote('');
                  set({ desc: e.target.value });
                }}
              />
            </div>
            <div className="s09-airow">
              <Btn
                kind="primary"
                size="md"
                type="button"
                className={aiDraft ? 's09-on' : undefined}
                aria-pressed={!!aiDraft}
                disabled={busy || !draftDescription}
                onClick={() => {
                  setSuggestionError('');
                  void draftDescription?.(dr.name, dr.ing)
                    .then((text) => {
                      if (stillCurrent()) setAiDraft(text);
                    })
                    .catch(
                      () =>
                        stillCurrent() &&
                        setSuggestionError(
                          'AI suggestions are unavailable. Your dish has not changed.',
                        ),
                    );
                }}
              >
                {descriptionActionLabel}
              </Btn>
              <span className="s09-hint">
                {draftDescription
                  ? 'AI drafts need your approval'
                  : 'AI suggestions are not connected yet'}
              </span>
            </div>
            {aiDraft && (
              <div className="s09-aibox">
                <span className="s09-chip">AI draft</span>
                <p>{aiDraft}</p>
                <div className="s09-row">
                  <Btn
                    kind="primary"
                    size="md"
                    type="button"
                    onClick={() => {
                      setAi({ desc: aiDraft });
                      setAiDraft(null);
                    }}
                  >
                    Use this draft
                  </Btn>
                  <Btn kind="outlined" size="md" type="button" onClick={() => setAiDraft(null)}>
                    Discard
                  </Btn>
                </div>
              </div>
            )}
          </div>
          <div className="s09-list">
            <div className="s09-inrow">
              <TextField
                id="f-ing"
                label="Ingredients"
                required
                placeholder="Add an ingredient"
                hint="Ingredients are hidden from diners until you approve them"
                value={ingText}
                {...(ingError ? { error: ingError } : errOf('f-ing'))}
                onChange={(e) => {
                  changePendingText('ingText', e.target.value);
                  setIngError('');
                }}
                onKeyDown={onEnter(addIng)}
              />
              <Btn
                kind="outlined"
                size="md"
                type="button"
                disabled={!ingText.trim()}
                onClick={addIng}
                aria-label="Add ingredient"
              >
                Add
              </Btn>
              <Btn
                kind="primary"
                size="md"
                type="button"
                disabled={busy || !(suggestIngredients || ingredientsInDescription)}
                aria-label="Suggest ingredients"
                onClick={() => {
                  setSuggestionError('');
                  void (async () => {
                    // The description split works without the AI service; saved scan
                    // suggestions are added when that service is on.
                    const local = ingredientsInDescription?.(dr.desc, dr.ing) ?? [];
                    let remote: string[] = [];
                    let failed = false;
                    if (suggestIngredients)
                      remote = await suggestIngredients(dr.name).catch(() => {
                        failed = true;
                        return [];
                      });
                    if (!stillCurrent()) return;
                    const s = [...local, ...remote].filter(
                      (x, i, all) =>
                        !dr.ing.some((y) => y.toLowerCase() === x.toLowerCase()) &&
                        all.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i,
                    );
                    if (!s.length) {
                      setSuggestionError(
                        failed
                          ? 'AI suggestions are unavailable, and the description had no other ingredients. Your dish has not changed.'
                          : 'No additional ingredients were found. Your dish has not changed.',
                      );
                      return;
                    }
                    // A failed AI check is reported even when the description split found some.
                    if (failed)
                      setSuggestionError(
                        'AI suggestions are unavailable. Only the description was checked.',
                      );
                    const fromDesc = s.filter(
                      (x) =>
                        local.some((y) => y.toLowerCase() === x.toLowerCase()) &&
                        !remote.some((y) => y.toLowerCase() === x.toLowerCase()),
                    );
                    const found = newAllergens(s);
                    setAi({
                      ing: [...dr.ing, ...s],
                      aiIng: [...dr.aiIng, ...s],
                      descIng: [...(dr.descIng ?? []), ...fromDesc],
                      ...proposeAllergens(found, s),
                    });
                    setAlgNote(
                      [
                        found.length
                          ? suggestedNote(
                              found.map((f) => f.allergen),
                              'the suggested ingredients',
                            )
                          : '',
                        ...(allergenNotes?.(s) ?? []),
                      ]
                        .filter(Boolean)
                        .join(' '),
                    );
                  })();
                }}
              >
                Suggest
              </Btn>
            </div>
            {tags('Ingredients', dr.ing, dr.aiIng, (t) => {
              setAlgNote('');
              set({
                ing: dr.ing.filter((x) => x !== t),
                aiIng: dr.aiIng.filter((x) => x !== t),
                descIng: (dr.descIng ?? []).filter((x) => x !== t),
              });
            })}
          </div>
          <div className="s09-list">
            <div className="s09-inrow">
              <TextField
                id="f-alg"
                label="Allergens"
                placeholder="Add an allergen"
                hint={algNote || 'Allergens are hidden from diners until you approve them'}
                value={algText}
                {...(algError && { error: algError })}
                onChange={(e) => {
                  changePendingText('algText', e.target.value);
                  setAlgError('');
                }}
                onKeyDown={onEnter(addAlg)}
              />
              <Btn
                kind="outlined"
                size="md"
                type="button"
                disabled={!algText.trim()}
                onClick={addAlg}
                aria-label="Add allergen"
              >
                Add
              </Btn>
              <Btn
                kind="primary"
                size="md"
                type="button"
                disabled={busy || !(suggestAllergens || detectAllergens)}
                aria-label="Suggest allergens"
                onClick={() => {
                  setSuggestionError('');
                  setAlgNote('');
                  void (async () => {
                    // Scan visible text without requiring Add. Keep unsubmitted inputs intact;
                    // these are proposals, not confirmed ingredients or allergens.
                    const savedSources = [...dr.ing, dr.desc].filter((text) => text.trim());
                    const inputs = [...savedSources, ingText, algText].filter((text) =>
                      text.trim(),
                    );
                    const local = newAllergens(inputs).map((f) => f.allergen);
                    let remote: string[] = [];
                    let failed = false;
                    if (suggestAllergens)
                      remote = await suggestAllergens(dr.name, dr.ing).catch(() => {
                        failed = true;
                        return [];
                      });
                    if (!stillCurrent()) return;
                    if (
                      pendingText.current.ingText !== ingText ||
                      pendingText.current.algText !== algText
                    )
                      return;
                    setAlgNote((allergenNotes?.(inputs) ?? []).join(' '));
                    const s = [...new Set([...local, ...remote])].filter(
                      (x) => !dr.alg.includes(x),
                    );
                    if (!s.length) {
                      // An empty answer is not an allergen-free claim, and a failed AI check is
                      // always reported.
                      setSuggestionError(
                        failed
                          ? 'AI suggestions are unavailable, and the description and entered text suggested nothing new. This does not mean the dish is allergen-free. Your dish has not changed.'
                          : dr.alg.length
                            ? 'No additional allergens were found. Your dish has not changed.'
                            : 'No allergens were found. This does not mean the dish is allergen-free. Your dish has not changed.',
                      );
                      return;
                    }
                    if (failed)
                      setSuggestionError(
                        'AI suggestions are unavailable. Only the description and entered text were checked.',
                      );
                    // Retain known ingredient support even if the model found the same code.
                    const wordOnly = s.filter((code) => local.includes(code));
                    const algFrom = { ...dr.algFrom, ...sourcesOf(savedSources, wordOnly) };
                    for (const match of detectAllergens?.([ingText, algText]) ?? [])
                      if (wordOnly.includes(match.allergen))
                        pendingAllergens.current.add(match.allergen);

                    setAi({ alg: [...dr.alg, ...s], aiAlg: [...dr.aiAlg, ...s], algFrom });
                    if (wordOnly.length)
                      setAlgNote(
                        [
                          suggestedNote(wordOnly, 'the description or entered text'),
                          ...(allergenNotes?.(inputs) ?? []),
                        ].join(' '),
                      );
                  })();
                }}
              >
                Suggest
              </Btn>
            </div>
            {tags('Allergens', dr.alg, dr.aiAlg, (t) => {
              setAlgNote('');
              set({ alg: dr.alg.filter((x) => x !== t), aiAlg: dr.aiAlg.filter((x) => x !== t) });
            })}
          </div>
          <DietaryField id="f-diet" value={dr.diet} onChange={(diet) => set({ diet })} />
          <div className="pp-field">
            <label
              className={`s09-check${requireReviewBox || dr.aiUsed ? ' s09-req' : ''}`}
              htmlFor="f-ai"
            >
              <input
                id="f-ai"
                type="checkbox"
                checked={dr.aiReviewed}
                aria-required={requireReviewBox || dr.aiUsed}
                aria-invalid={err('f-ai') ? true : undefined}
                aria-describedby={err('f-ai') ? 'f-ai-error' : undefined}
                onChange={(e) => set({ aiReviewed: e.target.checked })}
              />
              <span>
                {/* The checkbox applies to both local suggestions and AI output. */}
                {dr.aiAlg.length
                  ? 'I reviewed the text, ingredients and allergens. They are accurate.'
                  : 'I reviewed the text and ingredients. They are accurate.'}
              </span>
            </label>
            {fieldErr('f-ai')}
          </div>
          <div className="s09-btns">
            <Btn kind="outlined" size="lg" type="button" onClick={cancel}>
              Back
            </Btn>
            <Btn
              kind="primary"
              size="lg"
              type="submit"
              disabled={
                busy || (requireReviewBox && !dr.aiReviewed) || Boolean(dr.upload && !dr.rights)
              }
              aria-disabled={!ready}
              className={ready ? undefined : 's09-off'}
            >
              Continue to review
            </Btn>
          </div>
        </DishFormFrame>
      </fieldset>
    </form>
  );
}
