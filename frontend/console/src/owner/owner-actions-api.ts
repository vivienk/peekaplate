import {
  type CreateOwnerInsightActionRequest,
  CreateOwnerInsightActionRequestSchema,
  type OwnerInsightAction,
  OwnerInsightActionListResponseSchema,
  OwnerInsightActionResponseSchema,
} from '@peekaplate/contracts';
import { readWorkspaceApiBase } from './api-origin';

export type OwnerActionsState =
  | { kind: 'ready'; actions: OwnerInsightAction[] }
  | { kind: 'loading' | 'unavailable' | 'signed_out' | 'denied' };

type OwnerActionOptions = {
  apiBase: string;
  venueId: string;
  getAccessToken: () => Promise<string | null>;
  signal: AbortSignal;
  fetch?: typeof fetch;
};

export async function fetchOwnerActions(options: OwnerActionOptions): Promise<OwnerActionsState> {
  const apiBase = readWorkspaceApiBase(options.apiBase);
  if (!apiBase || !/^[0-9a-f-]{36}$/i.test(options.venueId)) return { kind: 'unavailable' };
  try {
    const token = await options.getAccessToken();
    if (!token) return { kind: 'signed_out' };
    options.signal.throwIfAborted();
    const response = await (options.fetch ?? fetch)(
      `${apiBase}/venues/${encodeURIComponent(options.venueId)}/owner-insight-actions?limit=100`,
      {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(12_000)]),
      },
    );
    if (response.status === 401) return { kind: 'signed_out' };
    if (response.status === 403) return { kind: 'denied' };
    if (!response.ok) return { kind: 'unavailable' };
    const parsed = OwnerInsightActionListResponseSchema.safeParse(await response.json());
    if (
      !parsed.success ||
      parsed.data.actions.some((action) => action.venueId !== options.venueId.toLowerCase())
    )
      return { kind: 'unavailable' };
    return { kind: 'ready', actions: parsed.data.actions };
  } catch {
    return { kind: 'unavailable' };
  }
}

export async function createOwnerAction(
  options: OwnerActionOptions,
  input: CreateOwnerInsightActionRequest,
): Promise<{ kind: 'saved' | 'unavailable' | 'signed_out' | 'denied' | 'changed' }> {
  const apiBase = readWorkspaceApiBase(options.apiBase);
  const request = CreateOwnerInsightActionRequestSchema.safeParse(input);
  if (!apiBase || !/^[0-9a-f-]{36}$/i.test(options.venueId) || !request.success)
    return { kind: 'unavailable' };
  try {
    const token = await options.getAccessToken();
    if (!token) return { kind: 'signed_out' };
    options.signal.throwIfAborted();
    const response = await (options.fetch ?? fetch)(
      `${apiBase}/venues/${encodeURIComponent(options.venueId)}/owner-insight-actions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request.data),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(12_000)]),
      },
    );
    if (response.status === 401) return { kind: 'signed_out' };
    if (response.status === 403) return { kind: 'denied' };
    if (response.status === 404 || response.status === 409 || response.status === 422)
      return { kind: 'changed' };
    if (!response.ok) return { kind: 'unavailable' };
    const receipt = OwnerInsightActionResponseSchema.safeParse(await response.json());
    if (!receipt.success) return { kind: 'unavailable' };
    const { action } = receipt.data;
    const { insightKey, menuId, menuRevisionId, category, note } = request.data;
    return action.venueId === options.venueId.toLowerCase() &&
      action.insightKey === insightKey &&
      action.menuId === menuId &&
      action.menuRevisionId === menuRevisionId &&
      action.category === category &&
      action.note === (note ?? null) &&
      action.version === 1 &&
      action.status === 'planned'
      ? { kind: 'saved' }
      : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}
