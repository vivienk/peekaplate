// Compare picker screen (S3-DIN-02.3, Figma "Compare Dish"). Compare on a dish detail opens it with
// that dish as "Keeping"; the diner selects one other dish (orange border and check), optionally
// after searching. Options come from pickerOptions(), so search reuses the shared menu rules and
// incomplete or already-shown dishes are never offered. Opening, searching, selecting and closing
// make no request, fire no event and never store, log or put the query in the URL.

import { completeDishes } from '../menu/adapter';
import { createDishImageScope, dishPhoto } from '../menu/dishImage';
import { navButtonMarkup } from '../menu/navButton';
import { formatPrice } from '../menu/price';
import { SEARCH_STAFF_LINE, searchEmptyMarkup } from '../menu/searchView';
import type { CompleteDish, Menu } from '../menu/types';
import { isSelectable, type PickerExclusions, pickerOptions, selectOption } from './picker';

export type PickerViewState = {
  options: CompleteDish[];
  // No other complete dish exists on the menu, whatever the query.
  noOptions: boolean;
  // A query is typed and matches none of the options.
  noResults: boolean;
  allergyNotice: boolean;
  // Text for the polite live region; empty while no query is typed.
  announcement: string;
};

export function pickerViewState(
  menu: Menu,
  exclude: PickerExclusions,
  query: string,
): PickerViewState {
  const byId = new Map(completeDishes(menu).map((dish) => [dish.dishId, dish]));
  const toDishes = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const dish = byId.get(id);
      return dish ? [dish] : [];
    });
  const noOptions = pickerOptions(menu, exclude).dishIds.length === 0;
  const result = pickerOptions(menu, exclude, query);
  const options = toDishes(result.dishIds);
  const searching = query.trim() !== '';
  return {
    options,
    noOptions,
    noResults: !noOptions && searching && options.length === 0,
    allergyNotice: result.allergyNotice,
    announcement: !searching
      ? ''
      : options.length === 0
        ? 'No dishes found'
        : `${options.length} ${options.length === 1 ? 'dish' : 'dishes'} found`,
  };
}

export type ComparePickerOptions = {
  menu: Menu;
  // The dish Compare started from, shown as "Keeping".
  keptDishes: readonly CompleteDish[];
  // Dishes that cannot be picked: the kept dish, or both shown dishes when replacing (DIN-02.4).
  exclude?: PickerExclusions;
  onClose(): void;
  onConfirm?: (pickedDishIds: readonly string[]) => void;
  selectionLimit: 1 | 2;
  // "Compare" when starting a comparison, "Replace Dish" when replacing one side (DIN-02.4).
  confirmLabel?: string;
  // Screen title: "Compare Dish", or "Replace Dish" after Replace (Rania, Nov 15; Azoz review #14).
  title?: string;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function thumbMarkup(dish: CompleteDish, className: string): string {
  const image = dishPhoto(dish, 'card');
  return image
    ? `<img class="${className}" src="${escapeHtml(image.url)}" alt="" width="${image.width}" height="${image.height}" loading="lazy" />`
    : `<span class="${className} pp-card__image--missing" aria-hidden="true"></span>`;
}

// The Figma selected-dish card: name, then the heart beside the price, and a round photo. Cards
// alternate sides like the menu list; the selected card gets the orange border and the check on
// the photo. Save is not offered from the picker (no Save surface exists for it), so the heart is
// shown disabled, as on the menu before Save.
// Figma Heart icon (Design/Heart-search-icons), drawn as an outline in the button's colour at
// 16px; the button around it keeps a 44px tap area.
const HEART_OUTLINE_SVG =
  '<svg class="pp-picker__heart-icon" viewBox="-1 1 26 26" width="16" height="16" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" d="M17.5009 3.91699C16.3749 3.93451 15.2734 4.24885 14.3077 4.82826C13.342 5.40768 12.5463 6.23166 12.0009 7.21699C11.4556 6.23166 10.6599 5.40768 9.69417 4.82826C8.72848 4.24885 7.62698 3.93451 6.50094 3.91699C4.70588 3.99498 3.01464 4.78025 1.79672 6.10122C0.578794 7.4222 -0.0668157 9.17152 0.000934853 10.967C0.000934853 15.514 4.78693 20.48 8.80093 23.847C9.69715 24.6001 10.8303 25.013 12.0009 25.013C13.1716 25.013 14.3047 24.6001 15.2009 23.847C19.2149 20.48 24.0009 15.514 24.0009 10.967C24.0687 9.17152 23.4231 7.4222 22.2052 6.10122C20.9872 4.78025 19.296 3.99498 17.5009 3.91699Z"/></svg>';

// Figma check icon inside the 50px badge.
const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function optionMarkup(dish: CompleteDish, selected: boolean): string {
  const name = escapeHtml(dish.name);
  return `
    <article class="pp-picker__option${selected ? ' pp-picker__option--selected' : ''}" data-dish-id="${escapeHtml(dish.dishId)}">
      <div class="pp-picker__option-body">
        <h2 class="pp-picker__option-name"><button type="button" class="pp-picker__choose" data-pick-dish-id="${escapeHtml(dish.dishId)}" aria-pressed="${selected}" aria-label="Compare with ${name}"><span class="pp-card__name-text">${name}</span></button></h2>
        <div class="pp-picker__option-meta">
          <button class="pp-picker__option-heart" type="button" aria-label="Save ${name} (not available here)" disabled>${HEART_OUTLINE_SVG}</button>
          <p class="pp-picker__option-price">${escapeHtml(formatPrice(dish.price))}</p>
        </div>
      </div>
      <div class="pp-picker__option-media">
        ${thumbMarkup(dish, 'pp-picker__option-image')}
        <span class="pp-picker__check" aria-hidden="true">${CHECK_SVG}</span>
      </div>
    </article>
  `;
}

export function renderComparePicker(
  container: HTMLElement,
  options: ComparePickerOptions,
): () => void {
  const { menu, keptDishes, onClose, onConfirm, selectionLimit } = options;
  const confirmLabel = options.confirmLabel ?? 'Compare';
  const exclude = options.exclude ?? keptDishes.map((dish) => dish.dishId);
  let query = '';
  let selectedIds: string[] = [];
  const initial = pickerViewState(menu, exclude, query);

  container.innerHTML = `
    <div class="pp-picker">
      <header class="pp-detail__topbar pp-picker__topbar">
        ${navButtonMarkup('close', 'pp-detail__back pp-picker__close', 'Close compare')}
        <h1 class="pp-detail__title" tabindex="-1">${escapeHtml(options.title ?? 'Compare Dish')}</h1>
        <span class="pp-picker__spacer" aria-hidden="true"></span>
      </header>

      <section class="pp-picker__keeping" aria-labelledby="pp-picker-keeping-label">
        <p class="pp-picker__label" id="pp-picker-keeping-label">Keeping</p>
        ${keptDishes
          .map(
            (dish) => `
          <div class="pp-picker__kept">
            ${thumbMarkup(dish, 'pp-picker__kept-image')}
            <p class="pp-picker__kept-name">${escapeHtml(dish.name)}</p>
          </div>
        `,
          )
          .join('')}
      </section>

      <section class="pp-picker__choose-section" aria-labelledby="pp-picker-choose-label">
        <p class="pp-picker__label" id="pp-picker-choose-label">${selectionLimit === 1 ? 'Choose a dish to compare' : 'Choose up to two dishes to compare'}</p>
        ${
          initial.noOptions
            ? `<p class="pp-picker__none">There are no other dishes to compare on this menu yet.</p>`
            : `
              <p class="pp-picker__hint">${selectionLimit === 1 ? 'Select another dish from the menu to compare side by side.' : 'Select one or two dishes to compare side by side.'}</p>
              <form class="pp-search-bar pp-picker__search" role="search" aria-label="Search dishes to compare">
                <span class="pp-picker__search-icon" aria-hidden="true"></span>
                <label class="pp-sr-only" for="pp-picker-search-input">Search dishes or ingredients</label>
                <input class="pp-search-input" id="pp-picker-search-input" type="search" placeholder="Search here" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" />
              </form>
              <p class="pp-search-staff" hidden>${SEARCH_STAFF_LINE}</p>
              <p class="pp-sr-only" id="pp-picker-status" role="status" aria-live="polite"></p>
              <p class="pp-picker__hint" id="pp-picker-limit" role="status" hidden>Two dishes selected. Deselect one to change your choices.</p>
              <div class="pp-picker__list" role="group" aria-labelledby="pp-picker-choose-label"></div>
              ${searchEmptyMarkup()}
            `
        }
      </section>

      <div class="pp-picker__footer">
        <button class="pp-btn pp-btn--primary pp-picker__confirm" type="button" disabled>${escapeHtml(confirmLabel)}</button>
        ${onConfirm ? '' : '<p class="pp-notice">Compare results are not available yet.</p>'}
      </div>
    </div>
  `;

  const title = container.querySelector<HTMLElement>('.pp-detail__title');
  container
    .querySelector<HTMLButtonElement>('.pp-picker__close')
    ?.addEventListener('click', onClose);
  const confirm = container.querySelector<HTMLButtonElement>('.pp-picker__confirm');
  confirm?.addEventListener('click', () => {
    if (selectedIds.length && onConfirm) onConfirm(selectedIds);
  });
  container.querySelector<HTMLElement>('.pp-picker')?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  });
  title?.focus();

  const keptImages = createDishImageScope();
  const keptSlots = container.querySelectorAll<HTMLElement>('.pp-picker__kept-image');
  for (const [index, dish] of keptDishes.entries())
    keptImages.mount(keptSlots[index] ?? null, dish, { decorative: true });
  let optionImages = createDishImageScope();
  const stopImages = () => {
    keptImages.stop();
    optionImages.stop();
  };

  const form = container.querySelector<HTMLFormElement>('.pp-picker__search');
  const input = container.querySelector<HTMLInputElement>('#pp-picker-search-input');
  const list = container.querySelector<HTMLElement>('.pp-picker__list');
  const staff = container.querySelector<HTMLElement>('.pp-search-staff');
  const status = container.querySelector<HTMLElement>('#pp-picker-status');
  const limit = container.querySelector<HTMLElement>('#pp-picker-limit');
  const empty = container.querySelector<HTMLElement>('.pp-search-empty');
  const clear = container.querySelector<HTMLButtonElement>('.pp-search-empty__clear');
  if (!form || !input || !list || !staff || !status || !empty || !clear) return stopImages;

  const updateConfirm = () => {
    if (confirm) confirm.disabled = selectedIds.length === 0 || !onConfirm;
    const full = selectionLimit === 2 && selectedIds.length === selectionLimit;
    if (limit) limit.hidden = !full;
    for (const card of list.querySelectorAll<HTMLElement>('.pp-picker__option')) {
      const selected =
        card.dataset.dishId !== undefined && selectedIds.includes(card.dataset.dishId);
      const button = card.querySelector<HTMLButtonElement>('.pp-picker__choose');
      card.classList.toggle('pp-picker__option--selected', selected);
      button?.setAttribute('aria-pressed', String(selected));
      button?.setAttribute('aria-disabled', String(full && !selected));
    }
  };

  const renderOptions = () => {
    const state = pickerViewState(menu, exclude, query);
    // Clear choices hidden by search, so Compare only confirms visible dishes.
    selectedIds = selectedIds.filter((id) => state.options.some((dish) => dish.dishId === id));
    optionImages.stop();
    optionImages = createDishImageScope();
    list.innerHTML = state.options
      .map((dish) => optionMarkup(dish, selectedIds.includes(dish.dishId)))
      .join('');
    list.hidden = state.options.length === 0;
    const slots = list.querySelectorAll<HTMLElement>('.pp-picker__option-image');
    for (const [index, dish] of state.options.entries())
      optionImages.mount(slots[index] ?? null, dish, { decorative: true });
    empty.hidden = !state.noResults;
    staff.hidden = !state.allergyNotice;
    status.textContent = state.announcement;
    updateConfirm();
  };

  const select = (dishId: string) => {
    if (selectionLimit === 1) {
      const selectedId = selectOption(menu, exclude, selectedIds[0] ?? null, dishId);
      selectedIds = selectedId ? [selectedId] : [];
    } else if (selectedIds.includes(dishId)) {
      selectedIds = selectedIds.filter((id) => id !== dishId);
    } else if (selectedIds.length < selectionLimit && isSelectable(menu, exclude, dishId)) {
      selectedIds = [...selectedIds, dishId];
    }
    updateConfirm();
  };

  // One listener for the whole list, since search re-renders the cards. The heart is ignored.
  list.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('.pp-picker__option-heart')) return;
    const card = target.closest<HTMLElement>('.pp-picker__option');
    if (card?.dataset.dishId) select(card.dataset.dishId);
  });

  input.addEventListener('input', () => {
    query = input.value;
    renderOptions();
  });

  // Enter only closes the on-screen keyboard; a submitted form would reload the page.
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    input.blur();
  });

  // Escape in a search with text clears it first; an empty search lets Escape close the picker.
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value !== '') {
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      query = '';
      renderOptions();
    }
  });

  clear.addEventListener('click', () => {
    input.value = '';
    query = '';
    renderOptions();
    input.focus();
  });

  renderOptions();
  return stopImages;
}
