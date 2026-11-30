// Pure state and scroll helpers for the AI chat UI so behavior can be tested deterministically.

export const AUTO_SCROLL_THRESHOLD_PX = 48;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Returns true when the scroll container is already at or near the bottom,
 * so new messages / streaming updates should keep following the latest output
 * without yanking users who intentionally scrolled up to read earlier messages.
 */
export function isNearBottom(
  metrics: ScrollMetrics,
  threshold = AUTO_SCROLL_THRESHOLD_PX,
): boolean {
  const { scrollTop, scrollHeight, clientHeight } = metrics;
  if (scrollHeight <= clientHeight) return true;
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

export interface SelectedSuggestion {
  key: string;
  text: string;
}

/**
 * Filters out suggestions that have already been submitted in this conversation
 * and applies the compact/expanded limit.
 */
export function visibleSuggestions(
  candidates: readonly string[],
  submittedKeys: ReadonlySet<string>,
  limit: number,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const key of candidates) {
    if (submittedKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Resolves whether the submitted input text corresponds to a preselected
 * suggestion (either via explicit selection or exact trimmed text match against
 * the currently available suggestions).
 */
export function matchSubmittedSuggestion(
  trimmedInput: string,
  selected: SelectedSuggestion | null,
  availableKeys: readonly string[],
  questions: Record<string, string>,
): string | null {
  if (!trimmedInput) return null;
  if (selected && selected.text.trim() === trimmedInput) return selected.key;
  for (const key of availableKeys) {
    if (questions[key]?.trim() === trimmedInput) return key;
  }
  return null;
}

export interface ChatSubmitParams {
  rawInput: string;
  selectedSuggestion: SelectedSuggestion | null;
  availableSuggestionKeys: readonly string[];
  questions: Record<string, string>;
  busy: boolean;
  inFlight: boolean;
  ask: (q: string, isKey?: boolean) => void | Promise<void>;
}

export type ChatSubmitOutcome =
  | { kind: 'ignored' }
  | { kind: 'submitted'; submittedKey: string | null }
  | {
      kind: 'failed';
      restoredInput: string;
      restoredSelection: SelectedSuggestion | null;
    };

/**
 * Runs a single chat submission with empty-input and duplicate-submission guards,
 * returning either the submitted suggestion key (so it can be removed) or the
 * restored input/selection on failure.
 */
export async function executeChatSubmit(params: ChatSubmitParams): Promise<ChatSubmitOutcome> {
  const trimmed = params.rawInput.trim();
  if (!trimmed || params.busy || params.inFlight) return { kind: 'ignored' };

  const matchedKey = matchSubmittedSuggestion(
    trimmed,
    params.selectedSuggestion,
    params.availableSuggestionKeys,
    params.questions,
  );

  try {
    await Promise.resolve(matchedKey ? params.ask(matchedKey, true) : params.ask(trimmed));
    return { kind: 'submitted', submittedKey: matchedKey };
  } catch {
    return {
      kind: 'failed',
      restoredInput: params.rawInput,
      restoredSelection: params.selectedSuggestion,
    };
  }
}
