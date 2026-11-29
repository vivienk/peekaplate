import sadIcon from '../assets/icons/ui/sad-01.svg';
import { saveHeartMarkup, toastAreaMarkup } from '../save/screens';
import { selectDishImage } from './dishImage';
import { allergenIcon, dietaryIcon, ingredientIcon } from './icons';
import { navButtonMarkup } from './navButton';
import { bindPortionPreview } from './portionPreview';
import { formatPrice } from './price';
import type { CompleteDish } from './types';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Original PR145 decoration; labels remain the source of accessible information.
function iconMarkup(src: string | null): string {
  return src
    ? `<img class="pp-chip__icon" src="${escapeHtml(src)}" alt="" aria-hidden="true" width="16" height="16" />`
    : '';
}

export function allergenChips(dish: CompleteDish): string {
  if (dish.allergens.length === 0) return '';
  return dish.allergens
    .map(
      (value) => `
        <span class="pp-chip" aria-label="Contains ${escapeHtml(value)}">
          ${iconMarkup(allergenIcon(value))}
          <span class="pp-chip__text">${escapeHtml(value)}</span>
        </span>
      `,
    )
    .join('');
}

export function dietaryChips(dish: CompleteDish): string {
  if (dish.dietary.length === 0) return '';
  return dish.dietary
    .map(
      (value) => `
        <span class="pp-chip" aria-label="Dietary info: ${escapeHtml(value)}">
          ${iconMarkup(dietaryIcon(value))}
          <span class="pp-chip__text">${escapeHtml(value)}</span>
        </span>
      `,
    )
    .join('');
}

function ingredientTiles(dish: CompleteDish): string {
  return dish.ingredients
    .map((ingredient) => {
      const icon = ingredientIcon(ingredient.name);
      return `
        <div class="pp-ingredient" role="group" aria-label="${escapeHtml(ingredient.name)}">
          ${icon ? `<img class="pp-ingredient__icon" src="${escapeHtml(icon)}" alt="" aria-hidden="true" width="36" height="36" />` : ''}
          <p class="pp-ingredient__name">${escapeHtml(ingredient.name)}</p>
        </div>
      `;
    })
    .join('');
}

export function renderDishOpenFailed(
  container: HTMLElement,
  dishName: string,
  onBack: () => void,
  onRetry: () => void,
  backLabel = 'Back to menu',
  notice: string | null = null,
): void {
  // Figma DishDetail_OpenFailed: back button and the dish name, no heart; a 150px sad picture, the
  // message 32px below it, then a full-width Try again button 24px below the message.
  container.innerHTML = `
    <div class="pp-detail pp-detail--failed">
      <header class="pp-detail__topbar">
        ${navButtonMarkup('back', 'pp-detail__back', backLabel)}
        <h1 class="pp-detail__title" tabindex="-1">${escapeHtml(dishName)}</h1>
      </header>
      ${notice ? `<p class="pp-notice">${escapeHtml(notice)}</p>` : ''}
      <div class="pp-open-failed" role="alert">
        <img class="pp-open-failed__image" src="${escapeHtml(sadIcon)}" alt="" aria-hidden="true" width="150" height="150" />
        <p class="pp-open-failed__text">Something went wrong! Please try again</p>
        <button class="pp-btn pp-btn--primary pp-open-failed__retry" type="button">Try again</button>
      </div>
    </div>
  `;
  container.querySelector<HTMLButtonElement>('.pp-detail__back')?.addEventListener('click', onBack);
  container
    .querySelector<HTMLButtonElement>('.pp-open-failed__retry')
    ?.addEventListener('click', onRetry);
  container.querySelector<HTMLElement>('.pp-detail__title')?.focus();
}

export function renderDishDetail(
  container: HTMLElement,
  dish: CompleteDish,
  onBack: () => void,
  notice: string | null = null,
  // Opens the Compare picker (DIN-02.3); without it the Compare button stays disabled.
  onCompare?: () => void,
  // Detail opened from a Compare result (DIN-02.4): Back returns to that result, and the Compare
  // button is hidden because the diner is already comparing.
  fromCompare = false,
  onPortionShown?: () => void,
): () => void {
  const image = dish.images?.detail ?? dish.images?.card;
  const imageMarkup = image
    ? `<img class="pp-detail__image" src="${escapeHtml(image.url)}" alt="${escapeHtml(image.alt)}" width="${image.width}" height="${image.height}" />`
    : `<div class="pp-detail__image pp-detail__image--missing" aria-hidden="true"></div>`;
  // The hero shows an approved cutout beside the unchanged photo, which View Portion keeps using
  // for loading, Show original photo and fallback. CSS hides the photo only outside the preview.
  const hero = selectDishImage(dish, 'detail');
  const cutout = hero?.kind === 'cutout' ? hero : null;
  const cutoutMarkup = cutout
    ? `<img class="pp-detail__cutout pp-dish-image--cutout" src="${escapeHtml(cutout.src)}" alt="${escapeHtml(cutout.alt)}" width="${cutout.width}" height="${cutout.height}" />`
    : '';

  const hasAllergens = dish.allergens.length > 0;
  const hasDietary = dish.dietary.length > 0;
  const allergyNote = `<p class="pp-allergy-note">For allergy questions, please ask the restaurant staff.</p>`;

  container.innerHTML = `
    <div class="pp-detail">
      <header class="pp-detail__topbar">
        ${navButtonMarkup('back', 'pp-detail__back', fromCompare ? 'Back to compare' : 'Back to menu')}
        <h1 class="pp-detail__title" tabindex="-1">Dish details</h1>
        ${saveHeartMarkup(dish, 'pp-detail__save')}
      </header>
      ${toastAreaMarkup()}
      ${notice ? `<p class="pp-notice">${escapeHtml(notice)}</p>` : ''}

      <div class="pp-detail__image-wrap${cutout ? ' pp-detail__image-wrap--cutout pp-detail__image-wrap--cutout-pending' : ''}">
        ${cutoutMarkup}${imageMarkup}
      </div>

      <p class="pp-portion__status pp-notice" role="status" hidden></p>
      <section class="pp-detail__section">
        <div class="pp-detail__text">
          <p class="pp-detail__category">${escapeHtml(dish.categoryName)}</p>
          <div class="pp-detail__name-row">
            <h2 class="pp-detail__name">${escapeHtml(dish.name)}</h2>
            <p class="pp-detail__price">${escapeHtml(formatPrice(dish.price))}</p>
          </div>
          ${dish.servingCount ? `<p class="pp-detail__servings">Serves ${dish.servingCount} ${dish.servingCount === 1 ? 'person' : 'people'}</p>` : ''}
          <p class="pp-detail__description">${escapeHtml(dish.description)}</p>
        </div>

        <div class="pp-allergen-section">
          <p class="pp-allergen-section__title">Allergens &amp; dietary info</p>
          ${
            hasAllergens
              ? `
                <div class="pp-allergen-row">
                  <span class="pp-allergen-row__label">Contains</span>
                  <div class="pp-chip-group">${allergenChips(dish)}</div>
                </div>
              `
              : `
                <div class="pp-allergen-row">
                  <span class="pp-allergen-row__label">Contains</span>
                  ${allergyNote}
                </div>
              `
          }
          ${
            hasDietary
              ? `
                <div class="pp-allergen-row">
                  <span class="pp-allergen-row__label">Dietary info</span>
                  <div class="pp-chip-group">${dietaryChips(dish)}</div>
                </div>
              `
              : ''
          }
          ${hasAllergens ? allergyNote : ''}
        </div>

        <div class="pp-ingredients">
          <p class="pp-ingredients__title">Ingredients</p>
          <div class="pp-ingredient-list">${ingredientTiles(dish)}</div>
        </div>

        <div class="pp-detail__actions">
          <button class="pp-btn pp-btn--primary pp-detail__portion" type="button">View Portion</button>
          ${fromCompare ? '' : `<button class="pp-btn pp-btn--outlined pp-detail__compare" type="button"${onCompare ? '' : ' disabled'}>Compare <span aria-hidden="true">→</span></button>`}
        </div>
        ${onCompare || fromCompare ? '' : '<p class="pp-notice">Compare is not available yet.</p>'}
      </section>
    </div>
  `;

  const backButton = container.querySelector<HTMLButtonElement>('.pp-detail__back');
  // A failed decoration never replaces or hides its ingredient label.
  container.querySelectorAll<HTMLImageElement>('img.pp-ingredient__icon').forEach((icon) => {
    icon.addEventListener('error', () => icon.remove());
    if (icon.complete && icon.naturalWidth === 0) icon.remove();
  });
  backButton?.addEventListener('click', onBack);
  if (onCompare) {
    container
      .querySelector<HTMLButtonElement>('.pp-detail__compare')
      ?.addEventListener('click', onCompare);
  }
  container.querySelector<HTMLElement>('.pp-detail__title')?.focus();

  const imageWrap = container.querySelector<HTMLElement>('.pp-detail__image-wrap');
  const detailImg = imageWrap?.querySelector<HTMLImageElement>('img.pp-detail__image');
  if (imageWrap && detailImg) {
    // Dish data and controls are ready while the photo is still loading.
    const startLoading = () => {
      imageWrap.setAttribute('aria-busy', 'true');
    };
    const finishLoading = () => {
      imageWrap.removeAttribute('aria-busy');
    };
    let triedCard = false;
    const handleFailure = () => {
      finishLoading();
      const cardFallback = dish.images?.card;
      if (!triedCard && cardFallback && detailImg.getAttribute('src') !== cardFallback.url) {
        triedCard = true;
        detailImg.src = cardFallback.url;
        detailImg.alt = cardFallback.alt;
        return;
      }
      const missing = document.createElement('div');
      missing.className = 'pp-detail__image pp-detail__image--missing';
      missing.setAttribute('aria-hidden', 'true');
      detailImg.replaceWith(missing);
    };
    detailImg.addEventListener('load', finishLoading, { once: true });
    detailImg.addEventListener('error', handleFailure);
    if (!detailImg.complete) {
      startLoading();
    } else if (detailImg.naturalWidth === 0) {
      handleFailure();
    }
  }
  const cutoutImg = imageWrap?.querySelector<HTMLImageElement>('img.pp-detail__cutout');
  if (imageWrap && cutoutImg) {
    // The skeleton stays until the visible cutout loads; the hidden photo then no longer keeps the
    // hero busy. View Portion owns aria-busy while it is open.
    const cutoutLoaded = () => {
      imageWrap.classList.remove('pp-detail__image-wrap--cutout-pending');
      if (!imageWrap.closest('.pp-detail--preview')) imageWrap.removeAttribute('aria-busy');
    };
    // A cutout that cannot load reveals the photo (or its missing placeholder) as before.
    const dropCutout = () => {
      imageWrap.classList.remove(
        'pp-detail__image-wrap--cutout',
        'pp-detail__image-wrap--cutout-pending',
      );
      cutoutImg.remove();
    };
    cutoutImg.addEventListener('load', cutoutLoaded, { once: true });
    cutoutImg.addEventListener('error', dropCutout, { once: true });
    if (cutoutImg.complete) (cutoutImg.naturalWidth === 0 ? dropCutout : cutoutLoaded)();
  }
  return bindPortionPreview(container, dish, onPortionShown);
}
