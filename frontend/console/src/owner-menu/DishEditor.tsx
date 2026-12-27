import type { PortionSurface } from '@peekaplate/ui/portion-surface';
// Live values and evidence on #172's authored Screen 9; demo providers stay in menu.tsx.

import {
  OwnerDishDietarySchema,
  PublicMenuAllergenCodeSchema,
  parseServingCountInput,
} from '@peekaplate/contracts';
import { type ReactNode, useState } from 'react';
import { DIETARY_LABELS } from '../owner-dashboard/category-field';
import { DishFormView } from '../owner-dashboard/DishFormView';
import type { MenuItem } from '../owner-dashboard/data';
import {
  allergenFromLabel,
  allergenOutcome,
  allergensFromIngredients,
  type DishForm,
  ingredientsFromDescription,
  invalidateChangedCalibration,
  pilotPriceCurrency,
  pruneStaleAllergens,
  STAFF_ALLERGY_LINE,
  unsupportedAllergenMessage,
  unsupportedAllergenNotes,
} from './dishForm';
import type { EvidenceExcerpt } from './evidence';
import { PortionCalibrationEditor } from './PortionCalibrationEditor';
import type { CalibrationPhoto } from './portionCalibration';
import { servingCountText } from './servingCount';
import './dishEditor.css';

export type DishEditorProps = {
  value: DishForm;
  photo?: ReactNode;
  photoUrl?: string | null;
  calibrationPhoto?: CalibrationPhoto;
  photoPending?: boolean;
  calibrationPhotoUnavailable?: boolean;
  /** Private generated portion preview; never grants publication authority. */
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
  existing?: boolean;
  categories?: string[];
  onAddCategory?: (category: string) => void;
  onChange: (next: DishForm) => void;
  onSave: () => void;
  onVerify?: () => void;
  onCancel: () => void;
  busy?: boolean;
  error?: string | null;
  /** No longer shown: the raw OCR excerpt was removed from the editor. Kept so callers still compile. */
  evidence?: readonly EvidenceExcerpt[];
  saveLabel?: string;
  cancelLabel?: string;
  reviewConfirmed?: boolean;
  onReviewConfirmedChange?: (confirmed: boolean) => void;
  licenseConfirmed?: boolean;
  onLicenseConfirmedChange?: (confirmed: boolean) => void;
  suggestIngredients?: (name: string) => Promise<string[]>;
  suggestAllergens?: (name: string, ingredients: string[]) => Promise<string[]>;
  draftDescription?: (name: string, ingredients: string[]) => Promise<string>;
};

export function DishEditor({
  value,
  photo,
  photoUrl,
  calibrationPhoto,
  photoPending = false,
  calibrationPhotoUnavailable = false,
  portionReview,
  onApprovePortion,
  onGeneratePortion,
  onReloadPortion,
  onUseGeneratedPortion,
  existing = false,
  categories = [],
  onAddCategory,
  onChange,
  onSave,
  onCancel,
  busy = false,
  error,
  reviewConfirmed = false,
  onReviewConfirmedChange,
  licenseConfirmed = false,
  onLicenseConfirmedChange,
  suggestIngredients,
  suggestAllergens,
  draftDescription,
}: DishEditorProps) {
  const [fieldError, setFieldError] = useState('');
  const change = (next: DishForm) => onChange(invalidateChangedCalibration(value, next));
  const measuredPhoto =
    !photoPending && calibrationPhoto?.photoId === value.photoId ? calibrationPhoto : undefined;
  const countText =
    value.servingCount ?? servingCountText(undefined, value.servingSize, value.portionCalibration);
  const countError = parseServingCountInput(countText) === undefined;
  const menu: MenuItem = {
    id: existing ? (value.source?.candidateId ?? 'saved-draft') : null,
    name: value.name,
    cat: value.category,
    price: value.priceAmount,
    size: countText,
    desc: value.description,
    ing: value.ingredients.items,
    alg: value.allergens.items,
    aiIng: value.aiIng ?? [],
    aiAlg: value.aiAlg ?? [],
    descIng: value.descriptionIngredients ?? [],
    algFrom: value.allergenSources ?? {},
    diet: (value.dietary ?? []).map((code) => DIETARY_LABELS[code]),
    upload: photoUrl ?? (value.photoId ? 'private-photo' : null),
    rights: licenseConfirmed,
    aiUsed: value.aiUsed || value.origin === 'extracted',
    aiReviewed: reviewConfirmed,
    has25: false,
    status: 'draft',
    photoId: value.photoId,
  };
  const allergy = allergenOutcome(value);
  return (
    <div className="owner-menu-design">
      <DishFormView
        descriptionActionLabel="Shorten description with AI"
        allergenLabel={(text) => {
          const code = allergenFromLabel(text);
          return code ? { value: code } : { error: unsupportedAllergenMessage(text) };
        }}
        ed={{ step: 'form', draft: menu, origId: menu.id }}
        orig={menu.id ? menu : null}
        setEd={(next, pendingAllergenCodes = []) => {
          if (busy || (next.step !== 'form' && next.step !== 'review')) return;
          const dish = next.draft;
          const parsed = PublicMenuAllergenCodeSchema.array().safeParse(dish.alg);
          if (!parsed.success) {
            setFieldError(
              'Use a supported allergen: milk, egg, fish, crustacean shellfish, nuts, peanut, wheat, soy or sesame. Do not infer allergens from ingredients.',
            );
            return;
          }
          const dietary = OwnerDishDietarySchema.safeParse(
            dish.diet.map((label) => label.toLowerCase()),
          );
          if (!dietary.success) {
            setFieldError('Select up to two supported dietary options.');
            return;
          }
          setFieldError('');
          if (dish.aiReviewed !== reviewConfirmed && dish.aiReviewed) {
            // Ticking the review box confirms what the owner reviewed: AI ingredients and,
            // when AI suggested any, the allergens list shown above it.
            const confirmAllergens = value.allergens.status === 'proposed';
            if (value.ingredients.items.length || confirmAllergens)
              change({
                ...value,
                ...(value.ingredients.items.length && {
                  aiIng: [],
                  ingredients: { ...value.ingredients, status: 'confirmed' as const },
                }),
                ...(confirmAllergens && {
                  aiAlg: [],
                  allergenSources: {},
                  allergens: { ...value.allergens, status: 'confirmed' as const },
                }),
              });
            onReviewConfirmedChange?.(dish.aiReviewed);
            return;
          }
          if (dish.rights !== licenseConfirmed) {
            onLicenseConfirmedChange?.(dish.rights);
            return;
          }
          const descriptionChanged = dish.desc !== value.description;
          const fromDescription = dish.descIng ?? value.descriptionIngredients ?? [];
          const discarded = descriptionChanged
            ? fromDescription.filter((item) => dish.aiIng.includes(item))
            : [];
          const ingredients = dish.ing.filter((item) => !discarded.includes(item));
          const aiIng = dish.aiIng.filter((item) => ingredients.includes(item));
          const allergenSources = dish.algFrom ?? value.allergenSources ?? {};
          const evidenceChanged =
            descriptionChanged ||
            dish.name !== value.name ||
            JSON.stringify(ingredients) !== JSON.stringify(value.ingredients.items);
          // If the inputs change, discard proposals with no saved or pending text support.
          const stale = new Set(
            evidenceChanged
              ? dish.aiAlg.filter(
                  (code) =>
                    value.aiAlg?.includes(code) &&
                    !allergenSources[code] &&
                    !pendingAllergenCodes.includes(code),
                )
              : [],
          );
          const kept = pruneStaleAllergens(
            {
              alg: dish.alg.filter((code) => !stale.has(code)),
              aiAlg: dish.aiAlg.filter((code) => dish.alg.includes(code) && !stale.has(code)),
              sources: allergenSources,
            },
            [...ingredients, dish.desc].filter((text) => text.trim()),
            pendingAllergenCodes,
          );
          const aiAlg = kept.aiAlg;
          const keptAllergens = parsed.data.filter((code) => kept.alg.includes(code));
          const descriptionIngredients = descriptionChanged
            ? []
            : fromDescription.filter((item) => aiIng.includes(item));
          change({
            ...value,
            name: dish.name,
            category: dish.cat,
            description: dish.desc,
            priceAmount: String(dish.price),
            // One visible people field writes both the canonical count and legacy count text.
            // Unrelated edits keep any old descriptive serving text unchanged.
            ...(dish.size !== countText ? { servingSize: dish.size, servingCount: dish.size } : {}),
            aiIng,
            descriptionIngredients,
            aiAlg,
            allergenSources: kept.sources,
            aiUsed: dish.aiUsed,
            ...((dietary.data.length > 0 || value.dietary !== undefined) && {
              dietary: dietary.data,
            }),
            ingredients: aiIng.length
              ? { status: 'proposed', items: ingredients }
              : JSON.stringify(ingredients) === JSON.stringify(value.ingredients.items)
                ? value.ingredients
                : { status: ingredients.length ? 'confirmed' : 'unknown', items: ingredients },
            allergens: aiAlg.length
              ? { status: 'proposed', items: keptAllergens }
              : JSON.stringify(keptAllergens) === JSON.stringify(value.allergens.items)
                ? value.allergens
                : {
                    status: keptAllergens.length ? 'confirmed' : 'unknown',
                    items: keptAllergens,
                  },
          });
          if (dish.aiReviewed !== reviewConfirmed) onReviewConfirmedChange?.(dish.aiReviewed);
        }}
        {...(suggestIngredients && { suggestIngredients })}
        {...(suggestAllergens && { suggestAllergens })}
        detectAllergens={allergensFromIngredients}
        ingredientsInDescription={ingredientsFromDescription}
        allergenNotes={unsupportedAllergenNotes}
        {...(draftDescription && { draftDescription })}
        categories={categories}
        {...(onAddCategory && { onAddCategory })}
        {...(portionReview ? { portionReview } : {})}
        {...(onApprovePortion ? { onApprovePortion } : {})}
        {...(onReloadPortion ? { onReloadPortion } : {})}
        {...(onUseGeneratedPortion ? { onUseGeneratedPortion } : {})}
        {...(onGeneratePortion
          ? {
              onGeneratePortion: () => {
                if (busy || (onLicenseConfirmedChange && !licenseConfirmed)) return;
                onGeneratePortion();
              },
            }
          : {})}
        portionCalibrationControl={
          <PortionCalibrationEditor
            key={
              measuredPhoto ? `${measuredPhoto.photoId}:${measuredPhoto.source_sha256}` : 'no-photo'
            }
            value={value.portionCalibration}
            photo={measuredPhoto}
            photoPending={photoPending}
            photoUnavailable={calibrationPhotoUnavailable}
            busy={busy}
            onChange={(portionCalibration) => change({ ...value, portionCalibration })}
          />
        }
        imageFor={() => photoUrl ?? (value.photoId ? 'private-photo' : null)}
        onSelectPhoto={() => {}}
        photo={photo}
        currency={pilotPriceCurrency(value.priceCurrency)}
        allowZeroPrice
        requireReviewBox={Boolean(onReviewConfirmedChange)}
        busy={busy}
        error={error || fieldError}
        sourceNote={
          <>
            {value.source?.priceText && (
              <p>
                {value.source.priceTextEdited
                  ? 'Owner-edited price text: '
                  : value.source.readByAi
                    ? 'Read by AI from your menu photo: '
                    : 'Printed on the menu: '}
                {value.source.priceText}
              </p>
            )}
            {value.source?.readByAi && (
              <p role="status">
                Check the name, price, description and ingredients against your menu before
                approving.
              </p>
            )}
            {value.source?.currencyDefaulted && (
              <p role="status">
                Currency was not read from the menu. Prices use the USD pilot default.
              </p>
            )}
            <p className="pp-field__hint">
              Diners will see: {allergy.label}. {STAFF_ALLERGY_LINE}
            </p>
          </>
        }
        cancel={onCancel}
        toReview={() => {
          if (busy || fieldError || countError || (onLicenseConfirmedChange && !licenseConfirmed))
            return;
          onSave();
        }}
      />
    </div>
  );
}
