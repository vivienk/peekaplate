import { describe, expect, it } from 'vitest';
import { type MenuJob, OwnerMenuApiError } from './api';
import {
  cancelOutcomeMessage,
  errorMessage,
  menuProcessingState,
  portionFailureMessage,
  portionProcessingFailureMessage,
} from './jobs';

const job = (id: string, overrides: Partial<MenuJob> = {}): MenuJob => ({
  id,
  source_type: 'photo',
  status: 'queued',
  attempt_count: 0,
  max_attempts: 3,
  error_code: null,
  draft_count: 0,
  upload_index: Number(id.slice(1)),
  source_uploaded: true,
  created_at: '2026-11-12T10:00:00Z',
  started_at: null,
  finished_at: null,
  ...overrides,
});

describe('menuProcessingState', () => {
  it('waits for every file before processing', () => {
    const state = menuProcessingState([job('j0'), job('j1', { source_uploaded: false })]);
    expect(state).toMatchObject({ phase: 'uploading', total: 2, uploaded: 1 });
  });

  it('is processing while any job is queued or running', () => {
    const state = menuProcessingState([
      job('j0', { status: 'complete', draft_count: 4 }),
      job('j1', { status: 'running' }),
    ]);
    expect(state).toMatchObject({ phase: 'processing', finished: 1, draftCount: 4 });
  });

  it('reports ready, partial, empty and failed results distinctly', () => {
    expect(menuProcessingState([job('j0', { status: 'complete', draft_count: 3 })]).phase).toBe(
      'ready',
    );
    const partial = menuProcessingState([
      job('j0', { status: 'complete', draft_count: 3 }),
      job('j1', { status: 'failed', attempt_count: 1, error_code: 'provider_timeout' }),
    ]);
    expect(partial).toMatchObject({
      phase: 'partial',
      reviewable: ['j0'],
      retryable: ['j1'],
      errorCodes: ['provider_timeout'],
    });
    expect(menuProcessingState([job('j0', { status: 'complete', draft_count: 0 })]).phase).toBe(
      'empty',
    );
    expect(menuProcessingState([job('j0', { status: 'failed', attempt_count: 3 })])).toMatchObject({
      phase: 'failed',
      retryable: [],
    });
  });

  it('waits for missing job reads and preserves failures with no dishes', () => {
    expect(menuProcessingState([]).phase).toBe('processing');
    expect(
      menuProcessingState([
        job('j0', { status: 'complete' }),
        job('j1', { status: 'failed', error_code: 'extraction_failed' }),
      ]).phase,
    ).toBe('failed');
    expect(menuProcessingState([job('j0', { status: 'incomplete' })]).phase).toBe('failed');
  });

  it('ignores cancelled members and reports a fully cancelled menu', () => {
    expect(
      menuProcessingState([
        job('j0', { status: 'cancelled', source_uploaded: false }),
        job('j1', { status: 'complete', draft_count: 2 }),
      ]),
    ).toMatchObject({ phase: 'ready', total: 1 });
    expect(menuProcessingState([job('j0', { status: 'cancelled' })]).phase).toBe('cancelled');
  });
});

describe('errorMessage', () => {
  it('distinguishes extraction recovery from an exhausted provider allowance', () => {
    expect(errorMessage('extraction_failed')).toBe(
      'The source could not be fully extracted. Try another source or add dishes manually.',
    );
    expect(errorMessage('provider_call_budget_exhausted')).toBe(
      'The extraction limit has been reached. Add dishes manually or contact your administrator.',
    );
  });

  it('explains known codes and never shows a raw code', () => {
    expect(errorMessage('menu_file_link_required')).toContain('direct link');
    expect(errorMessage('ssrf_destination_prohibited')).toContain('public restaurant website');
    expect(errorMessage('invalid_source_url')).toContain('http:// or https://');
    expect(errorMessage('url_access_denied')).toContain('public');
    expect(errorMessage('url_fetch_timeout')).toContain('too long');
    expect(errorMessage('url_fetch_failed')).toContain('could not load');
    expect(errorMessage('url_source_too_large')).toContain('page or file');
    expect(errorMessage('invalid_upload_format')).toContain('PDF, JPEG, or PNG');
    expect(errorMessage('body_too_large')).toContain('12 MB');
    expect(errorMessage('something_new')).not.toContain('something_new');
  });
});

describe('portionFailureMessage', () => {
  it('reports client timeouts honestly as still processing and retryable', () => {
    const msg = portionFailureMessage(new OwnerMenuApiError(0, 'timeout'));
    expect(msg).toContain('still processing');
    expect(msg.toLowerCase()).toContain('try again');
    expect(msg).toContain('original photo is retained');
  });

  it('distinguishes preview reads from uncertain generation requests', () => {
    const error = new OwnerMenuApiError(503, 'portion_processing_unavailable');
    expect(portionFailureMessage(error, 'load')).toContain('could not load');
    expect(portionFailureMessage(error, 'load')).not.toContain('processing failed');
    expect(portionFailureMessage(error, 'generate')).toContain('could not confirm');
  });

  it('explains stale references without blaming the photo or discarding edits', () => {
    const message = portionFailureMessage(new OwnerMenuApiError(409, 'version_conflict'), 'load');
    expect(message).toContain('saved preview changed');
    expect(message).toContain('edits are still here');
    expect(message).not.toContain('another photo');
  });

  it('does not label a read timeout as ongoing generation', () => {
    const message = portionFailureMessage(new OwnerMenuApiError(0, 'timeout'), 'load');
    expect(message).toContain('could not load');
    expect(message).not.toContain('still processing');
  });
});

it.each([
  ['angle_normalization_unavailable', 'angle-generation step'],
  ['automatic_cutout_unavailable', 'remove the background'],
  ['invalid_mask', 'unusable mask'],
  ['composition_subject_clipped', 'touches an image edge'],
  ['cutout_requires_visible_subject_and_transparent_background', 'transparent background'],
  ['depth_estimation_unavailable', 'estimate its depth'],
  ['delivery_budget_exceeded', 'supported asset size'],
  ['angle_budget_exhausted', 'Daily 2.5D limit reached'],
  ['angle_retry_limit', 'Retry limit reached for this photo today'],
  ['angle_attempt_unavailable', 'avoid a second charge'],
  ['processor_busy', 'stayed busy'],
  ['processing_timeout', '5-minute limit'],
  ['processing_interrupted', 'page was closed or reloaded'],
  ['service_unavailable', 'service is unavailable'],
  [undefined, 'specific reason was not recorded'],
  ['PRIVATE_PROVIDER_DETAIL', 'specific reason was not recorded'],
])('explains processor failure %s without guessing or disclosing raw details', (reason, copy) => {
  const message = portionProcessingFailureMessage(reason);
  expect(message).toMatch(/^Last attempt failed: /);
  expect(message).toContain(copy);
  expect(message).toContain('Your original photo is retained');
  expect(message).toContain('Your unsaved edits are still here');
  expect(message).not.toContain('PRIVATE_PROVIDER_DETAIL');
});

it.each([
  [2, 0, false, 'Processing cancelled. Previously saved dishes remain available.'],
  [
    0,
    1,
    true,
    'Processing finished before it could be cancelled. The dishes it found are saved as drafts for your review.',
  ],
  [0, 1, false, 'Processing finished before it could be cancelled. No dishes were added.'],
  [
    1,
    1,
    true,
    'Processing cancelled, but part of your menu had already finished. The dishes it found are saved as drafts for your review.',
  ],
])(
  'reports the cancel outcome: %i cancelled, %i finished first, dishes %s',
  (cancelled, finished, dishes, copy) => {
    expect(cancelOutcomeMessage(cancelled, finished, dishes)).toBe(copy);
  },
);
