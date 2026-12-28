import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import type { OwnerDishFields, OwnerInsightAction, RestaurantProfile } from '@peekaplate/contracts';
import { type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';
import { UNEEZA_REPORT } from '../../frontend/console/src/owner-dashboard/uneeza-report';
import type { DishDraft, MenuJob } from '../../frontend/console/src/owner-menu/api';
import { JOB, reviewSession } from '../../frontend/console/src/owner-menu/fixtures.test-helpers';
import { CreateOwnerInsightActionRequestSchema } from '../../packages/contracts/src/owner-actions';
import {
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
  OwnerDishReportSchema,
} from '../../packages/contracts/src/owner-report';

const origin = 'http://127.0.0.1:5174';
// Keep the approved auth origin while routing this harness to an isolated local server.
test.beforeEach(async ({ context }) => {
  const port = process.env.PEEKAPLATE_WORKSPACE_PORT;
  if (port && port !== '5174')
    await context.route(`${origin}/**`, async (route) => {
      const response = await route.fetch({
        url: route.request().url().replace(origin, `http://127.0.0.1:${port}`),
      });
      await route.fulfill({ response });
    });
});
// Narrow main releases omit preview-only demo entries; runtime journeys still always run.
const authoredDemoAvailable = existsSync(
  new URL('../../frontend/console/owner-onboarding.html', import.meta.url),
);
test.afterEach(async ({ page }, testInfo) => {
  await page.screenshot({ path: testInfo.outputPath('tested-state.png'), fullPage: true });
});
const api = 'https://peekaplate-api-staging.vxkong.workers.dev';
const ownerId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const venue = {
  venueId: '00000000-0000-4000-8000-000000000123',
  name: 'Synthetic Bridge Cafe',
  permission: 'owner',
};
const otherVenue = {
  venueId: '33333333-3333-4333-8333-333333333333',
  name: 'Other Synthetic Cafe',
  permission: 'owner',
};
const user = (id = ownerId) => ({
  id,
  aud: 'authenticated',
  role: 'authenticated',
  email: id === ownerId ? 'owner@example.test' : 'other@example.test',
  email_confirmed_at: '2026-11-11T00:00:00Z',
  app_metadata: {},
  user_metadata: {},
  created_at: '2026-11-11T00:00:00Z',
});
const token = (id: string, version = 0) =>
  `${Buffer.from('{"alg":"ES256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: id, exp: Math.floor(Date.now() / 1000) + 3600, version })).toString('base64url')}.c3ludGhldGlj`;
const session = (id: string, version = 0) => ({
  access_token: token(id, version),
  refresh_token: `synthetic-refresh-${id}`,
  token_type: 'bearer',
  expires_in: 3600,
  user: user(id),
});

function claims(authorization: string | undefined): { sub?: string; version?: number } {
  try {
    return JSON.parse(
      Buffer.from(
        authorization?.replace(/^Bearer /i, '').split('.')[1] ?? '',
        'base64url',
      ).toString(),
    );
  } catch {
    return {};
  }
}

const reportReference = (actor: string, venueId: string, revision = 0) =>
  `synthetic-report-reference.${actor}.${venueId}.${revision}`;

const soupQuestion = 'What was the open rate for Soup?';
const chartQuestion = 'Show me a chart of open rates by dish';
const weeklyQuestion = 'Which dish had the most visits this week?';
async function askReportQuestion(panel: Locator, question = soupQuestion) {
  await panel.getByRole('textbox', { name: 'Ask a report question' }).fill(question);
  await panel.getByRole('button', { name: 'Send question' }).click();
}

function latestChatTurn(panel: Locator) {
  return panel.locator('[data-chat-turn]').last();
}

async function fixture(context: BrowserContext, reportReady = false) {
  const state = {
    venues: [venue],
    reportStatus: 200,
    csvExports: [] as string[],
    reportRevision: 0,
    reportHasReference: true,
    reportFirstDishName: UNEEZA_REPORT.dishes[0]!.name,
    reportWindow: {
      start_time: UNEEZA_REPORT.report_metadata.date_window.start_time as string,
      end_time: UNEEZA_REPORT.report_metadata.date_window.end_time as string,
      duration_hours: 24,
    },
    denyIdentity: false,
    delayIdentity: false,
    releaseIdentity: () => {},
    identityRequests: 0,
    tokenVersion: 0,
    invalidActor: false,
    drafts: {} as Record<string, DishDraft[]>,
    profiles: {} as Record<string, RestaurantProfile>,
    afterVerification: null as ((draft: DishDraft) => void) | null,
    profileStatus: 200,
    delayProfileSave: false,
    profileSaveStarted: false,
    releaseProfileSave: () => {},
    setupStatus: 200,
    published: () => false,
    delaySetup: false,
    releaseSetup: () => {},
    delayProfilePhoto: false,
    releaseProfilePhoto: () => {},
    jobs: {} as Record<string, MenuJob[]>,
    groups: new Map<string, { jobs: MenuJob[]; hashes: string[] }>(),
    photos: new Map<string, Buffer>(),
    unavailableDraftPhoto: null as string | null,
    receipts: new Map<string, unknown>(),
    conflictSave: false,
    verificationStatus: 200,
    verificationCommands: [] as string[],
    menuStatus: 200,
    review: { ...reviewSession(), venueId: venue.venueId },
    correctionIds: [] as string[],
    delayUrl: false,
    urlStarted: false,
    releaseUrl: () => {},
    delayJobs: false,
    jobsReads: 0,
    releaseJobs: () => {},
    delayRemoval: false,
    removalRequests: 0,
    removalStatus: 200,
    // The next N removal commands are saved, then their responses are lost (connection reset).
    loseRemovalResponses: 0,
    releaseRemoval: () => {},
    delayReview: false,
    reviewStarted: false,
    reviewServiceStatus: 200,
    releaseReview: () => {},
    delayMembership: false,
    releaseMembership: () => {},
    delayReport: false,
    releaseReport: () => {},
    apiCalls: [] as Array<{ path: string; actor: string; version: number }>,
    analyses: [] as Array<{ venueId: string; actor: string; body: unknown; reference?: string }>,
    analysisStatus: 200,
    recordedMetricPoints: null as Array<{ label: string; value: number }> | null,
    weeklyPoints: null as Array<{ label: string; value: number }> | null,
    delayAnalysis: false,
    releaseAnalysis: () => {},
    // The analysis snapshot period; by default the same as the report on screen (UNEEZA_REPORT).
    analysisWindow: { start: '2026-10-19T07:00:00Z', end: '2026-10-20T07:00:00Z' },
  };
  // Reporting journeys start with saved, verified dishes. Empty/unverified setup tests keep
  // the default fixture; verification does not imply approval or publication.
  if (reportReady) {
    for (const restaurant of [venue, otherVenue]) {
      const id = crypto.randomUUID();
      const photoId = crypto.randomUUID();
      state.photos.set(
        photoId,
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
          'base64',
        ),
      );
      state.drafts[restaurant.venueId] = [
        {
          id,
          draft_id: id,
          job_id: null,
          origin: 'manual',
          draft_version: 1,
          name: 'Fictional Lentil Soup',
          category: 'Soup',
          description: 'Slow cooked lentil soup with herbs.',
          price_amount: '9.50',
          price_currency: 'USD',
          ingredients: ['lentils'],
          source_text: null,
          review_warnings: [],
          review_status: 'pending',
          verification_status: 'verified',
          manual_fields: {
            name: 'Fictional Lentil Soup',
            category: 'Soup',
            description: 'Slow cooked lentil soup with herbs.',
            priceAmount: '9.50',
            priceCurrency: 'USD',
            servingSize: '1 bowl',
            servingCount: 1,
            ingredients: { status: 'confirmed', items: ['lentils'] },
            allergens: { status: 'confirmed', items: [] },
            photoId,
          },
        },
      ];
    }
  }
  await context.route('https://auth-fixture.supabase.co/auth/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split('/').at(-1);
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': '*' },
      });
    let actor = claims(request.headers().authorization).sub || ownerId;
    if (path === 'token' && request.postDataJSON()?.email === 'other@example.test') actor = otherId;
    if (path === 'token' && typeof request.postDataJSON()?.refresh_token === 'string')
      actor = request.postDataJSON().refresh_token.replace('synthetic-refresh-', '');
    if (path === 'user') {
      state.identityRequests++;
      if (state.delayIdentity)
        await new Promise<void>((resolve) => {
          state.releaseIdentity = resolve;
        });
    }
    const status = path === 'user' && state.denyIdentity ? 401 : 200;
    await route.fulfill({
      status,
      json:
        status === 401
          ? { code: 'bad_jwt', message: 'Synthetic expired identity' }
          : path === 'token'
            ? session(actor, ++state.tokenVersion)
            : path === 'user'
              ? user(actor)
              : {},
      headers: { 'Access-Control-Allow-Origin': origin, 'X-Supabase-Api-Version': '2024-01-01' },
    });
  });
  await context.route(`${api}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': '*' },
      });
    const actor = claims(request.headers().authorization).sub ?? '';
    state.apiCalls.push({
      path: url.pathname,
      actor,
      version: claims(request.headers().authorization).version ?? 0,
    });
    const analysis = url.pathname.match(/^\/api\/v1\/venues\/([0-9a-f-]{36})\/ai\/questions$/);
    if (analysis && request.method() === 'POST') {
      const body = request.postDataJSON();
      state.analyses.push({
        venueId: analysis[1] ?? '',
        actor,
        body,
        reference: request.headers()['x-owner-report-ref'],
      });
      const analysisStatus = state.analysisStatus;
      if (state.delayAnalysis)
        await new Promise<void>((resolve) => {
          state.releaseAnalysis = resolve;
        });
      if (analysisStatus !== 200)
        return route.fulfill({
          status: analysisStatus,
          json: { error: analysisStatus === 409 ? 'report_reference_unavailable' : 'denied' },
          headers: { 'Access-Control-Allow-Origin': origin },
        });
      const selectedDishes = UNEEZA_REPORT.dishes.filter((dish) =>
        body.question === chartQuestion ? true : dish.name === 'Soup',
      );
      const evidence =
        body.question === weeklyQuestion && state.weeklyPoints
          ? {
              status: 'reported',
              requested_period: 'this_week',
              metric: 'active_sessions',
              points: state.weeklyPoints,
              chart: false,
            }
          : body.question === 'What was the engagement rate for Bowl?'
            ? { status: 'abstained', reason: 'unusable_evidence' }
            : body.question === 'How much revenue did we earn?'
              ? { status: 'abstained', reason: 'unsupported_question' }
              : {
                  status: state.recordedMetricPoints ? 'reported_metric' : 'answered',
                  metric: 'open_rate',
                  points:
                    state.recordedMetricPoints ??
                    selectedDishes.map((dish) => ({
                      label: dish.name,
                      value: dish.metrics.open_rate.value,
                    })),
                  chart: body.question === chartQuestion,
                };
      return route.fulfill({
        json: {
          schemaVersion: 'owner-report-question.v1',
          venueId: analysis[1],
          source: 'synthetic',
          reportSnapshot: 'a'.repeat(64),
          timeWindow: state.analysisWindow,
          ...evidence,
        },
        headers: { 'Access-Control-Allow-Origin': origin },
      });
    }
    if (url.pathname === '/staff/venues') {
      const body = {
        actorId: state.invalidActor ? otherId : actor,
        venues: actor === otherId ? [otherVenue] : state.venues,
      };
      if (state.delayMembership)
        await new Promise<void>((resolve) => {
          state.releaseMembership = resolve;
        });
      await route
        .fulfill({ json: body, headers: { 'Access-Control-Allow-Origin': origin } })
        .catch(() => {});
    } else if (url.pathname.startsWith('/venues/')) {
      const id = url.pathname.split('/')[2]!;
      const path = url.pathname.split('/').slice(3).join('/');
      const headers = { 'Access-Control-Allow-Origin': origin };
      if (state.menuStatus !== 200)
        return route.fulfill({ status: state.menuStatus, json: { error: 'forbidden' }, headers });
      if (path === 'profile') {
        if (state.profileStatus !== 200)
          return route.fulfill({
            status: state.profileStatus,
            json: { error: 'unavailable' },
            headers,
          });
        if (request.method() === 'PUT') {
          state.profileSaveStarted = true;
          if (state.delayProfileSave)
            await new Promise<void>((resolve) => {
              state.releaseProfileSave = resolve;
            });
          const input = request.postDataJSON();
          if ((state.profiles[id]?.version ?? 0) !== input.expectedVersion)
            return route.fulfill({ status: 409, json: { error: 'version_conflict' }, headers });
          state.profiles[id] = {
            version: input.expectedVersion + 1,
            fields: input.fields,
            status: 'submitted',
          };
        }
        return route.fulfill({ json: { profile: state.profiles[id] ?? null }, headers });
      }
      if (path === 'setup') {
        if (state.delaySetup)
          await new Promise<void>((resolve) => {
            state.releaseSetup = resolve;
          });
        if (state.setupStatus !== 200)
          return route.fulfill({
            status: state.setupStatus,
            json: { error: 'forbidden' },
            headers,
          });
        const active = (state.drafts[id] ?? []).filter(
          (draft) => !draft.removed_at && !['rejected', 'superseded'].includes(draft.review_status),
        );
        return route.fulfill({
          json: {
            venueId: id,
            restaurantName:
              state.profiles[id]?.fields.name ??
              state.venues.find((venue) => venue.venueId === id)?.name ??
              otherVenue.name,
            detailsStatus: state.profiles[id]?.status ?? 'missing',
            menuAdded: active.length > 0,
            menuVerified:
              active.length > 0 &&
              active.every((draft) => draft.verification_status === 'verified'),
            published: state.published(),
          },
          headers,
        });
      }
      if (path === 'menus/jobs') {
        state.jobsReads++;
        if (state.delayJobs)
          await new Promise<void>((resolve) => {
            state.releaseJobs = resolve;
          });
        return route.fulfill({ json: { jobs: state.jobs[id] ?? [] }, headers });
      }
      if (path === 'profile/photos') {
        const photoId = crypto.randomUUID();
        state.photos.set(photoId, request.postDataBuffer()!);
        return route.fulfill({ status: 201, json: { id: photoId }, headers });
      }
      if (/^profile\/photos\/[^/]+$/.test(path)) {
        if (state.delayProfilePhoto)
          await new Promise<void>((resolve) => {
            state.releaseProfilePhoto = resolve;
          });
        return route.fulfill({
          body: state.photos.get(path.split('/')[2]!)!,
          contentType: 'image/png',
          headers,
        });
      }
      if (path === 'menus/upload-groups') {
        const input = request.postDataJSON();
        const groupId = crypto.randomUUID();
        const jobs: MenuJob[] = input.files.map(
          (file: { sourceType: 'pdf' | 'photo' }, index: number) => ({
            id: crypto.randomUUID(),
            source_type: file.sourceType,
            upload_group_id: groupId,
            upload_index: index,
            source_uploaded: false,
            status: 'queued',
            attempt_count: 0,
            max_attempts: 3,
            error_code: null,
            draft_count: 0,
            created_at: '2026-11-15T00:00:00Z',
            started_at: null,
            finished_at: null,
          }),
        );
        state.groups.set(groupId, {
          jobs,
          hashes: input.files.map((file: { sourceHash: string }) => file.sourceHash),
        });
        state.jobs[id] = [...(state.jobs[id] ?? []), ...jobs];
        return route.fulfill({ status: 202, json: { group: { id: groupId, jobs } }, headers });
      }
      if (/^menus\/upload-groups\/[^/]+\/files\/\d$/.test(path)) {
        const groupId = path.split('/')[2]!;
        const index = Number(path.split('/')[4]);
        const group = state.groups.get(groupId)!;
        expect(createHash('sha256').update(request.postDataBuffer()!).digest('hex')).toBe(
          group.hashes[index],
        );
        group.jobs[index]!.source_uploaded = true;
        return route.fulfill({
          status: 202,
          json: {
            group: {
              id: groupId,
              jobs: group.jobs,
              ready: group.jobs.every((job) => job.source_uploaded),
            },
          },
          headers,
        });
      }
      if (/^menus\/upload-groups\/[^/]+\/cancel$/.test(path)) {
        const groupId = path.split('/')[2]!;
        const group = state.groups.get(groupId)!;
        for (const job of group.jobs) job.status = 'cancelled';
        return route.fulfill({ json: { group: { id: groupId, jobs: group.jobs } }, headers });
      }
      if (/^menus\/jobs\/[^/]+\/review-session$/.test(path)) {
        state.reviewStarted = true;
        const job = state.jobs[id]?.find((value) => value.id === path.split('/')[2]);
        if (job && !['complete', 'incomplete'].includes(job.status))
          return route.fulfill({ status: 409, json: { error: 'review_not_ready' }, headers });
        if (state.reviewServiceStatus !== 200)
          return route.fulfill({
            status: state.reviewServiceStatus,
            json: { error: 'artifact_unavailable' },
            headers,
          });
        if (state.delayReview)
          await new Promise<void>((resolve) => {
            state.releaseReview = resolve;
          });
        return route.fulfill({ json: state.review, headers });
      }
      if (/^menus\/jobs\/[^/]+\/(retry|cancel)$/.test(path)) {
        const job = state.jobs[id]!.find((value) => value.id === path.split('/')[2])!;
        job.status = path.endsWith('/retry') ? 'queued' : 'cancelled';
        if (path.endsWith('/retry')) {
          job.max_attempts = Math.max(job.max_attempts, job.attempt_count + 3);
          job.error_code = null;
        }
        return route.fulfill({ json: { job }, headers });
      }
      if (/^extractions\/[^/]+\/candidates\/[^/]+\/review$/.test(path)) {
        const input = request.postDataJSON();
        const candidateId = decodeURIComponent(path.split('/')[3]!);
        const identity = `${path}:${JSON.stringify(input.corrected)}`;
        if (state.receipts.has(input.commandId) && state.receipts.get(input.commandId) !== identity)
          return route.fulfill({ status: 409, json: { error: 'command_conflict' }, headers });
        state.receipts.set(input.commandId, identity);
        state.correctionIds.push(input.commandId);
        const item = state.review.items.find(
          (value) => value.candidate.candidate_id === candidateId,
        )!;
        item.effective = { ...item.effective, ...input.corrected };
        item.review = {
          ...item.review,
          version: item.review.version + 1,
          corrected: input.corrected,
          editedFields: Object.keys(input.corrected) as typeof item.review.editedFields,
          reviewStatus: 'corrected',
        };
        const linked = state.drafts[id]?.find((draft) => draft.candidate_id === candidateId);
        if (linked && linked.review_status === 'pending') {
          linked.draft_version = (linked.draft_version ?? 0) + 1;
          linked.verification_status = 'not_verified';
        }
        return route.fulfill({ json: item, headers });
      }
      if (path === 'drafts')
        return route.fulfill({ json: { drafts: state.drafts[id] ?? [] }, headers });
      if (/^drafts\/[^/]+\/removal$/.test(path)) {
        state.removalRequests++;
        if (state.delayRemoval)
          await new Promise<void>((resolve) => {
            state.releaseRemoval = resolve;
          });
        if (state.removalStatus !== 200)
          return route.fulfill({
            status: state.removalStatus,
            json: { error: 'version_conflict' },
            headers,
          });
        const input = request.postDataJSON();
        const draft = state.drafts[id]?.find((row) => row.id === path.split('/')[1]);
        if (
          !draft ||
          draft.draft_version !== input.expectedDraftVersion ||
          (draft.removal_version ?? 0) !== input.expectedRemovalVersion
        )
          return route.fulfill({ status: 409, json: { error: 'version_conflict' }, headers });
        draft.removal_version = input.expectedRemovalVersion + 1;
        draft.removed_at = input.removed ? new Date().toISOString() : null;
        if (state.loseRemovalResponses > 0) {
          state.loseRemovalResponses--;
          return route.abort('connectionreset');
        }
        return route.fulfill({ json: { draft }, headers });
      }
      if (/^drafts\/[^/]+\/verify$/.test(path)) {
        const input = request.postDataJSON();
        state.verificationCommands.push(input.commandId);
        const draft = state.drafts[id]?.find((draft) => draft.id === path.split('/')[1]);
        if (state.verificationStatus !== 200)
          return route.fulfill({
            status: state.verificationStatus,
            json: { error: 'version_conflict' },
            headers,
          });
        if (!draft || draft.draft_version !== input.expectedVersion)
          return route.fulfill({ status: 409, json: { error: 'version_conflict' }, headers });
        draft.verification_status = 'verified';
        state.afterVerification?.(draft);
        return route.fulfill({ json: { draft }, headers });
      }
      if (/^drafts\/[^/]+\/photos\/[^/]+\/approve$/.test(path)) {
        const photoId = path.split('/')[3]!;
        return route.fulfill({
          json: {
            photo: {
              id: photoId,
              draftId: path.split('/')[1],
              contentType: 'image/png',
              sizeBytes: 4,
              sha256: 'a'.repeat(64),
              verificationStatus: 'verified',
              storageKey: 'synthetic/approved.png',
            },
          },
          headers,
        });
      }
      if (/^drafts\/[^/]+$/.test(path) && request.method() === 'PUT') {
        const draftId = path.split('/')[1]!;
        const input = request.postDataJSON();
        const rows = state.drafts[id] ?? [];
        const old = rows.find((draft) => draft.id === draftId);
        if (state.conflictSave || (old?.draft_version ?? 0) !== input.expectedVersion)
          return route.fulfill({ status: 409, json: { error: 'version_conflict' }, headers });
        const fields = input.fields;
        const draft: DishDraft = {
          id: draftId,
          draft_id: draftId,
          job_id: null,
          origin: 'manual',
          draft_version: input.expectedVersion + 1,
          name: fields.name,
          category: fields.category,
          description: fields.description,
          price_amount: fields.priceAmount,
          price_currency: fields.priceCurrency,
          source_text: null,
          ingredients: fields.ingredients.items,
          review_warnings: [],
          review_status: 'pending',
          manual_fields: fields,
        };
        state.drafts[id] = [...rows.filter((row) => row.id !== draftId), draft];
        return route.fulfill({ json: { draft }, headers });
      }
      if (/^drafts\/[^/]+\/photos$/.test(path)) {
        const bytes = request.postDataBuffer()!;
        const photoId = crypto.randomUUID();
        state.photos.set(photoId, bytes);
        return route.fulfill({
          status: 201,
          json: {
            photo: {
              id: photoId,
              draftId: path.split('/')[1],
              contentType: 'image/png',
              sizeBytes: bytes.length,
              sha256: createHash('sha256').update(bytes).digest('hex'),
              verificationStatus: 'not_verified',
              storageKey: 'synthetic/private.png',
            },
          },
          headers,
        });
      }
      if (/^drafts\/[^/]+\/photos\/[^/]+$/.test(path)) {
        const photoId = path.split('/')[3]!;
        if (photoId === state.unavailableDraftPhoto)
          return route.fulfill({ status: 503, json: { error: 'unavailable' }, headers });
        return route.fulfill({
          body: state.photos.get(photoId)!,
          contentType: 'image/png',
          headers,
        });
      }
      if (path === 'menus/url') {
        state.urlStarted = true;
        if (state.delayUrl)
          await new Promise<void>((resolve) => {
            state.releaseUrl = resolve;
          });
        const job: MenuJob = {
          id: crypto.randomUUID(),
          source_type: 'url',
          status: 'queued',
          attempt_count: 0,
          max_attempts: 3,
          error_code: null,
          draft_count: 0,
          source_uploaded: true,
          created_at: '2026-11-15T00:00:00Z',
          started_at: null,
          finished_at: null,
        };
        state.jobs[id] = [...(state.jobs[id] ?? []), job];
        return route.fulfill({
          status: 202,
          json: { group: { id: crypto.randomUUID(), jobs: [job] } },
          headers,
        });
      }
      if (request.method() === 'GET' && /^drafts\/[^/]+\/photos\/[^/]+\/portion$/.test(path))
        return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
      return route.fulfill({ status: 404, json: { error: 'synthetic_not_found' }, headers });
    } else {
      if (url.pathname.endsWith('/analytics/dishes/export')) {
        state.csvExports.push(request.headers().authorization ?? '');
        return route.fulfill({
          status: state.reportStatus,
          body:
            state.reportStatus === 200
              ? 'dish_id,dish_name\nsynthetic,Fictional Lentil Soup\n'
              : '',
          contentType: 'text/csv; charset=utf-8',
          headers: { 'Access-Control-Allow-Origin': origin },
        });
      }
      if (state.delayReport)
        await new Promise<void>((resolve) => {
          state.releaseReport = resolve;
        });
      await route.fulfill({
        status: state.reportStatus,
        json:
          state.reportStatus === 200
            ? {
                ...UNEEZA_REPORT,
                venue_id: url.pathname.split('/')[4],
                dishes: UNEEZA_REPORT.dishes.map((dish, index) =>
                  index === 0 ? { ...dish, name: state.reportFirstDishName } : dish,
                ),
                report_metadata: {
                  ...UNEEZA_REPORT.report_metadata,
                  date_window: state.reportWindow,
                },
              }
            : { error: 'synthetic_denial' },
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Expose-Headers': 'X-Owner-Report-Ref',
          ...(state.reportHasReference && {
            'X-Owner-Report-Ref': reportReference(
              actor,
              url.pathname.split('/')[4]!,
              state.reportRevision,
            ),
          }),
        },
      });
    }
  });
  return state;
}

async function acknowledgeDish(page: Page) {
  const review = page.getByRole('checkbox', {
    name: /I reviewed the text/,
  });
  if (await review.isVisible()) await review.check();
  const license = page.getByRole('checkbox', {
    name: 'I have the right to use this photo.',
  });
  if (await license.isVisible()) await license.check();
}

// Fill the additional fields required by the authored S09, without replacing values under test.
async function completeRequiredDish(page: Page) {
  const serving = page.getByRole('spinbutton', { name: 'Serving size (people)', exact: true });
  if (!(await serving.inputValue())) await serving.fill('1');
  const price = page.getByRole('textbox', { name: /^Price/ });
  if (!(await price.inputValue())) await price.fill('9.50');
  const category = page.getByRole('combobox', { name: 'Category' });
  if ((await category.innerText()).includes('Select category')) await addCategory(page, 'Soup');
  if (!(await page.getByRole('list', { name: 'Ingredients', exact: true }).count())) {
    await page.getByRole('textbox', { name: /^Ingredients/ }).fill('Lentils');
    await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  }
  if (!(await page.getByRole('img', { name: 'Private draft dish' }).count())) {
    await page.getByLabel('Dish photo', { exact: true }).setInputFiles({
      name: 'synthetic.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
  }
  await acknowledgeDish(page);
}

async function signIn(page: Page, email = 'owner@example.test', openMenu = true) {
  await page.goto(`${origin}/owner-auth.html`);
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Password', { exact: true }).fill('synthetic-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  if (openMenu) {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
  }
}

test('staging workspace does not resume a production deep link after sign-in', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await page.goto(`${origin}/dish-performance`);
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page).toHaveURL(`${origin}/dish-performance`);
  await page.getByLabel('Email address').fill('owner@example.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Password', { exact: true }).fill('synthetic-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', {
      name: 'Restaurant Setup',
    }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(`${origin}/dish-performance`);
  expect(state.apiCalls.some((call) => call.path.endsWith('/analytics/dishes'))).toBe(false);
});

async function addCategory(page: Page, category: string) {
  await page.getByRole('combobox', { name: 'Category' }).click();
  const option = page.getByRole('option', { name: category, exact: true });
  if (await option.count()) await option.click();
  else {
    await page.getByRole('option', { name: 'Add category', exact: true }).click();
    await page.getByRole('textbox', { name: 'New category name', exact: true }).fill(category);
    await page.locator('.s09-cat__new').getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('option', { name: category, exact: true }).click();
  }
}

async function openAccount(page: Page) {
  const menu = page.locator('details.pp-onboard__account-menu');
  if ((await menu.count()) && (await menu.getAttribute('open')) === null)
    await menu.locator('summary').click();
}

async function preparedPublication(
  context: BrowserContext,
  privatePhotos = false,
  privateVisuals: boolean | 'cutout' = false,
) {
  const id = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
  const menu = {
    venueId: venue.venueId,
    menuId: id(1),
    menuRevisionId: id(2),
    contentApprovalId: id(3),
    assetApprovalId: id(4),
    contentHash: 'a'.repeat(64),
    assetManifestHash: 'b'.repeat(64),
    bundleUrl: 'https://68d424e7.peekaplate-diner-staging.pages.dev/fixtures/synthetic.json',
    reviewVersion: 0,
    publicationVersion: 0,
    publishedRevisionId: null,
  };
  const photo = {
    url: privatePhotos
      ? `${api}/public/prepared-assets/${venue.venueId}/${id(6)}/${'c'.repeat(64)}`
      : 'https://68d424e7.peekaplate-diner-staging.pages.dev/fixtures/synthetic.webp',
    width: 480,
    height: 480,
    alt: 'Labelled synthetic test image',
  };
  const visualPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC',
    'base64',
  );
  const visualHash = createHash('sha256').update(visualPng).digest('hex');
  const content = {
    schema_version: 1,
    venue_id: venue.venueId,
    menu_id: menu.menuId,
    menu_revision_id: menu.menuRevisionId,
    restaurant: {
      name: 'Synthetic Bridge Cafe',
      logo: privateVisuals
        ? {
            url: `${api}/public/prepared-assets/${venue.venueId}/logo/${visualHash}.png`,
            width: 32,
            height: 32,
            alt: 'Synthetic restaurant logo',
          }
        : null,
    },
    categories: [
      {
        category_id: id(5),
        name: 'Lunch',
        dishes: [
          {
            dish_id: id(6),
            dish_revision_id: id(7),
            complete: true,
            name: 'Synthetic Garden Soup',
            description: 'Fictional soup used only for testing.',
            price: { amount: '8.50', currency: 'CAD' },
            ingredients: [{ ingredient_id: id(9), name: 'Coconut', description: null }],
            allergens: null,
            dietary: [],
            images: { card: photo, detail: photo },
            ...(privateVisuals === 'cutout'
              ? {
                  portion: {
                    schema_version: 1,
                    dish_id: id(6),
                    dish_revision_id: id(7),
                    width: 32,
                    height: 32,
                    layers: [0, 1].map((depth) => ({
                      url: `${api}/public/prepared-assets/${venue.venueId}/${id(14 + depth)}/${visualHash}`,
                      sha256: visualHash,
                      size_bytes: visualPng.length,
                      depth,
                    })),
                  },
                }
              : {}),
            ...(privateVisuals === true
              ? {
                  portion_angle: {
                    schema_version: 1,
                    dish_id: id(6),
                    dish_revision_id: id(7),
                    source_photo_sha256: 'c'.repeat(64),
                    owner_approval_id: id(12),
                    url: `${api}/public/prepared-assets/${venue.venueId}/${id(11)}/${visualHash}`,
                    sha256: visualHash,
                    size_bytes: visualPng.length,
                    width: 32,
                    height: 32,
                    angle: 'three_quarter',
                    geometry_is_estimated: false,
                    mime_type: 'image/png',
                    captured_photo_id: id(11),
                    source_photo_id: id(6),
                  },
                }
              : {}),
          },
        ],
      },
    ],
  };
  const state = {
    approvals: [] as Record<string, unknown>[],
    publishes: [] as Record<string, unknown>[],
    publicationVersion: 0,
    approvalTimeout: false,
    conflict: false,
    denied: false,
    linkFailure: false,
    prepares: 0,
    previewPhotoReads: 0,
    missingPortionLayer: false,
    previewPhotoAuth: [] as string[],
    publicPhotoReads: 0,
    prepareFailure: false as false | 'unavailable' | 'menu_not_verified' | 'not_found',
    historicalFirst: false,
    preparedMatch: 'exact' as 'exact' | 'missing' | 'ambiguous',
    previewRequests: [] as string[],
    preparedMenu: menu,
  };
  const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': '*' };
  await context.route('**/venues/*/prepared-menus**', async (route) => {
    if (state.denied) return route.fulfill({ status: 403, json: { error: 'forbidden' }, headers });
    if (privatePhotos && new URL(route.request().url()).pathname.includes('/assets/')) {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({
          status: 204,
          headers: {
            ...headers,
            'Access-Control-Allow-Methods': 'GET',
            'Access-Control-Allow-Headers': 'Authorization',
          },
        });
      state.previewPhotoReads += 1;
      state.previewPhotoAuth.push(route.request().headers().authorization ?? '');
      if (state.missingPortionLayer && new URL(route.request().url()).pathname.includes(id(14)))
        return route.fulfill({ headers, status: 404, json: { error: 'not_found' } });
      return route.fulfill({
        headers,
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC',
          'base64',
        ),
      });
    }
    // Part A: opening S13 (and Prepare again) prepares first; preparing never publishes.
    if (new URL(route.request().url()).pathname.endsWith('/prepared-menus/prepare')) {
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({
          status: 204,
          headers: { ...headers, 'Access-Control-Allow-Methods': 'POST' },
        });
      state.prepares += 1;
      return state.prepareFailure
        ? route.fulfill({
            status:
              state.prepareFailure === 'menu_not_verified'
                ? 409
                : state.prepareFailure === 'not_found'
                  ? 404
                  : 503,
            json: { error: state.prepareFailure },
            headers,
          })
        : route.fulfill({
            json: {
              menuId: menu.menuId,
              menuRevisionId: menu.menuRevisionId,
              completeDishes: 1,
              diagnostics: [],
              status: 'already_present',
            },
            headers,
          });
    }
    const liveMenu = {
      ...menu,
      publicationVersion: state.publicationVersion,
      publishedRevisionId: state.publicationVersion ? menu.menuRevisionId : null,
    };
    const historical = {
      ...menu,
      menuRevisionId: id(8),
      publishedRevisionId: id(8),
      publicationVersion: 1,
    };
    const menus =
      state.preparedMatch === 'missing'
        ? [historical]
        : state.preparedMatch === 'ambiguous'
          ? [liveMenu, { ...liveMenu }]
          : state.historicalFirst
            ? [historical, liveMenu]
            : [liveMenu];
    if (!new URL(route.request().url()).pathname.endsWith('prepared-menus')) {
      const path = new URL(route.request().url()).pathname;
      state.previewRequests.push(path);
      const selected = menus.find((item) =>
        path.endsWith(`/${item.menuId}/${item.menuRevisionId}`),
      );
      if (!selected) return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
      return route.fulfill({
        json: {
          menu: selected,
          content: {
            ...content,
            menu_id: selected.menuId,
            menu_revision_id: selected.menuRevisionId,
          },
        },
        headers,
      });
    }
    return route.fulfill({
      json: { menus },
      headers,
    });
  });
  await context.route(`**/menus/${menu.menuId}/*`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/diner-link'))
      return route.fulfill({
        status: state.linkFailure ? 503 : 200,
        json: state.linkFailure
          ? { error: 'service_unavailable' }
          : {
              path: '/diner/synthetic-bridge-cafe',
              url: 'https://routing-staging.peekaplate-diner-staging.pages.dev/diner/synthetic-bridge-cafe',
            },
        headers,
      });
    const input = route.request().postDataJSON();
    if (path.endsWith('/approvals')) {
      state.approvals.push(input);
      if (state.approvalTimeout) {
        state.approvalTimeout = false;
        return route.abort('failed');
      }
      return route.fulfill({
        json: {
          menuId: menu.menuId,
          approvalId: id(8),
          version: 1,
          menuRevisionId: menu.menuRevisionId,
          contentApprovalId: menu.contentApprovalId,
          assetApprovalId: menu.assetApprovalId,
          contentHash: menu.contentHash,
          assetManifestHash: menu.assetManifestHash,
          status: 'approved',
        },
        headers,
      });
    }
    state.publishes.push(input);
    if (state.conflict)
      return route.fulfill({ status: 409, json: { error: 'version_conflict' }, headers });
    state.publicationVersion = 1;
    return route.fulfill({
      json: {
        menuId: menu.menuId,
        approvalId: id(8),
        publicationId: id(9),
        version: 1,
        publicationHash: 'c'.repeat(64),
        availabilityVersion: 1,
        status: 'published',
      },
      headers,
    });
  });
  await context.route(photo.url, (route) => {
    if (privatePhotos) {
      state.publicPhotoReads += 1;
      return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
    }
    return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC',
        'base64',
      ),
    });
  });
  // After publishing, the S13 phone frames the returned diner page; answer it locally.
  await context.route('https://routing-staging.peekaplate-diner-staging.pages.dev/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Diner</title><h1>Synthetic Bridge Cafe diner menu</h1>',
    }),
  );
  return state;
}

test('private prepared photos use owner-authenticated blobs and are revoked on leaving preview', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context, true);
  await page.addInitScript(() => {
    const old = URL.revokeObjectURL;
    (window as unknown as { revokedPhotos: string[] }).revokedPhotos = [];
    URL.revokeObjectURL = (url) => {
      (window as unknown as { revokedPhotos: string[] }).revokedPhotos.push(url);
      old.call(URL, url);
    };
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Preview your menu', exact: true })).toBeVisible();
  const image = page
    .frameLocator('iframe[title="Draft diner menu"]')
    .getByRole('img', { name: 'Labelled synthetic test image' });
  await expect(image).toBeVisible();
  const blob = await image.getAttribute('src');
  expect(blob).toMatch(/^blob:/);
  expect(state.previewPhotoReads).toBe(1);
  expect(state.previewPhotoAuth.every((value) => value.startsWith('Bearer '))).toBe(true);
  expect(state.publicPhotoReads).toBe(0);
  expect(state.approvals).toHaveLength(0);
  expect(state.publishes).toHaveLength(0);
  await page.getByRole('button', { name: 'Back to Edit', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        (url) => (window as unknown as { revokedPhotos: string[] }).revokedPhotos.includes(url!),
        blob,
      ),
    )
    .toBe(true);
});

test('private preview loads the logo and original for legacy angle-only menus', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context, true, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
  const diner = page.frameLocator('iframe[title="Draft diner menu"]');
  await expect(
    diner.getByRole('img', { name: 'Synthetic Bridge Cafe', exact: true }),
  ).toBeVisible();
  await expect(diner.getByRole('img', { name: 'Labelled synthetic test image' })).toBeVisible();
  await expect(diner.locator('.pp-card:visible img[data-dish-image="angle"]')).toHaveCount(0);
  expect(state.previewPhotoReads).toBe(3);
  expect(state.previewPhotoAuth.every((value) => value.startsWith('Bearer '))).toBe(true);
  expect(state.publicPhotoReads).toBe(0);
  expect(state.publishes).toHaveLength(0);
});

test('private draft ingredients display bundled artwork without public artwork requests', async ({
  context,
  page,
}) => {
  await fixture(context);
  await preparedPublication(context, true);
  const artworkRequests: string[] = [];
  await context.route('**/public/venues/*/ingredient-icons**', async (route) => {
    artworkRequests.push(route.request().url());
    await route.abort();
  });

  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
  const diner = page.frameLocator('iframe[title="Draft diner menu"]');
  await diner.getByRole('button', { name: 'Open Synthetic Garden Soup' }).click();
  const ingredient = diner.getByRole('group', { name: 'Coconut', exact: true });
  await expect(ingredient.getByText('Coconut', { exact: true })).toBeVisible();
  const icon = ingredient.locator('img');
  await expect(icon).toBeVisible();
  await expect.poll(() => icon.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  expect(artworkRequests).toEqual([]);
});

test('private cutout-only preview opens the same interactive renderer without public asset reads', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context, true, 'cutout');
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
  const diner = page.frameLocator('iframe[title="Draft diner menu"]');
  await expect(diner.locator('.pp-card:visible img[data-dish-image="cutout"]')).toBeVisible();
  await diner.getByRole('button', { name: 'Open Synthetic Garden Soup' }).click();
  await diner.getByRole('button', { name: 'View Portion', exact: true }).click();
  await expect(diner.locator('.pp-portion__css')).toBeVisible();
  await expect(diner.locator('.pp-portion__status')).toContainText('Drag to tilt');
  expect(state.previewPhotoReads).toBe(4);
  expect(state.publicPhotoReads).toBe(0);
});

test('private preview keeps the original when a reviewed portion layer is unavailable', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context, true, 'cutout');
  state.missingPortionLayer = true;
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
  const diner = page.frameLocator('iframe[title="Draft diner menu"]');
  await expect(diner.getByRole('img', { name: 'Labelled synthetic test image' })).toBeVisible();
  await expect(page.getByText(/A portion preview could not be verified/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish Menu', exact: true })).toBeDisabled();
  expect(state.publicPhotoReads).toBe(0);
  expect(state.publishes).toHaveLength(0);
});

for (const width of [1440, 390]) {
  test(`prepared owner menu publishes only after confirmation and exposes the returned URL at ${width}px`, async ({
    context,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1052 });
    const workspace = await fixture(context);
    const state = await preparedPublication(context);
    workspace.published = () => state.publicationVersion > 0;
    await signIn(page);
    const question = page.getByRole('textbox', { name: 'Ask a report question' });
    const expectAiAvailable = async () => {
      if (width <= 900) await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
      await expect(question).toBeEnabled();
      if (width <= 900) await page.keyboard.press('Escape');
    };
    await expect(question).toHaveCount(0);
    await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Preview your menu', exact: true }),
    ).toBeVisible();
    const diner = page.frameLocator('iframe[title="Draft diner menu"]');
    await expect(diner.locator('.pp-card:visible')).toHaveCount(1);
    await expect(diner.getByRole('heading', { name: 'Synthetic Garden Soup' })).toBeVisible();
    await expect(diner.locator('.pp-card:visible').getByText('CA$8.50')).toBeVisible();
    await diner.getByRole('button', { name: 'Open Synthetic Garden Soup' }).click();
    await expect(
      diner.getByText('Fictional soup used only for testing.', { exact: true }),
    ).toBeVisible();
    await expect(diner.locator('.pp-ingredient').first()).toBeVisible();
    await expect(diner.locator('.pp-allergy-note')).toBeVisible();
    expect(state.approvals).toHaveLength(0);
    expect(state.publishes).toHaveLength(0);
    await page.locator('.pp-menu-preview__screen').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({
      path: testInfo.outputPath('s13-prepared-preview.png'),
      fullPage: true,
    });
    expect(
      (await new AxeBuilder({ page }).include('.pp-menu-preview').analyze()).violations,
    ).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'Publish Menu', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('s13-publish-confirmation.png'),
      fullPage: true,
    });
    await page.getByRole('dialog').getByRole('button', { name: 'Publish Menu' }).click();
    await expect(page.getByRole('heading', { name: 'Your menu is live' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Menu link' })).toHaveValue(
      'https://routing-staging.peekaplate-diner-staging.pages.dev/diner/synthetic-bridge-cafe',
    );
    // The phone now shows the real diner page at the returned link.
    await expect(page.locator('iframe.pp-menu-preview__frame')).toHaveAttribute(
      'src',
      'https://routing-staging.peekaplate-diner-staging.pages.dev/diner/synthetic-bridge-cafe',
    );
    expect(state.approvals).toHaveLength(1);
    expect(state.publishes).toHaveLength(1);
    await page.screenshot({ path: testInfo.outputPath('s13-published-link.png'), fullPage: true });
    // Figma S13: after publishing, the only action is Go to dashboard.
    await page.getByRole('button', { name: 'Go to dashboard' }).click();
    await expect(page.getByRole('heading', { name: 'Your menu is live' })).toHaveCount(0);
    await expectAiAvailable();
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expectAiAvailable();
    await page.getByRole('button', { name: 'Review and publish' }).click();
    await expect(page.getByRole('heading', { name: 'Your menu is live' })).toBeVisible();
    expect(state.publishes).toHaveLength(1);
  });
}

test('preparation opens its exact snapshot after an older published entry without a chooser or publication', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context);
  state.historicalFirst = true;
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Preview your menu', exact: true })).toBeVisible();
  const draftMenu = page.frameLocator('iframe[title="Draft diner menu"]');
  await expect(draftMenu.getByRole('heading', { name: 'Synthetic Garden Soup' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Preview prepared menu/ })).toHaveCount(0);
  expect(state.previewRequests).toEqual([
    `/venues/${venue.venueId}/prepared-menus/${state.preparedMenu.menuId}/${state.preparedMenu.menuRevisionId}`,
  ]);
  expect(state.prepares).toBe(1);
  expect(state.approvals).toEqual([]);
  expect(state.publishes).toEqual([]);
});

for (const outcome of ['not_found', 'missing', 'ambiguous'] as const) {
  test(`preparation preserves explicit selection when its result is ${outcome}`, async ({
    context,
    page,
  }) => {
    await fixture(context);
    const state = await preparedPublication(context);
    if (outcome === 'not_found') state.prepareFailure = outcome;
    else state.preparedMatch = outcome;
    await signIn(page);
    await page.getByRole('button', { name: 'Review and publish', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Prepared menus' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Preview prepared menu/ }).first()).toBeVisible();
    await expect(page.locator('.pp-menu-preview__phone')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Publish Menu', exact: true })).toHaveCount(0);
    expect(state.previewRequests).toEqual([]);
    expect(state.approvals).toEqual([]);
    expect(state.publishes).toEqual([]);
  });
}

test('prepared publication retries the same command and a failed link read never republishes', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context);
  state.approvalTimeout = true;
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish' }).click();
  await expect(page.getByRole('heading', { name: 'Preview your menu', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Publish Menu', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish Menu' }).click();
  await expect(page.getByRole('alert')).toContainText('We couldn’t publish your menu');
  state.linkFailure = true;
  await page.getByRole('button', { name: 'Publish Menu', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish Menu' }).click();
  await expect(page.getByRole('button', { name: 'Get diner link' })).toBeVisible();
  expect(state.approvals[1]).toEqual(state.approvals[0]);
  state.linkFailure = false;
  await page.getByRole('button', { name: 'Get diner link' }).click();
  await expect(page.getByRole('textbox', { name: 'Menu link' })).toHaveValue(/routing-staging/);
  expect(state.publishes).toHaveLength(1);
});

test('prepared publication conflict requires a fresh preview and denied access clears the screen', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context);
  state.conflict = true;
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish' }).click();
  await expect(page.getByRole('heading', { name: 'Preview your menu', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Publish Menu', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish Menu' }).click();
  await expect(
    page.getByText('The menu changed. Prepare again and review it again before publishing.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish Menu', exact: true })).toHaveCount(0);
  state.denied = true;
  await page.getByRole('button', { name: 'Prepare again' }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic Garden Soup' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Menu link' })).toHaveCount(0);
});

for (const width of [1171, 1440]) {
  test(`desktop panels stay in place at ${width}px while the middle scrolls, with account actions tucked away`, async ({
    context,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 650 });
    await fixture(context);
    await signIn(page, undefined, false);
    await expect(page.locator('.owner-progress')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh access', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeHidden();
    const left = await page.locator('.owner-sidebar').boundingBox();
    const right = await page.locator('.owner-ai').boundingBox();
    const middle = await page.locator('.owner-main').boundingBox();
    expect(left!.width).toBe(width <= 1200 ? 76 : 260);
    expect(right!.width).toBe(width <= 1200 ? 320 : 360);
    expect(right!.y).toBe(0);
    expect(right!.x).toBeGreaterThanOrEqual(middle!.x + middle!.width - 1);
    expect(right!.x + right!.width).toBeLessThanOrEqual(width);
    await expect(page.locator('.owner-ai input')).toBeInViewport();
    const heading = page.getByRole('heading', { name: 'Welcome to PeekaPlate' });
    const before = await heading.boundingBox();
    await page.locator('.owner-main').evaluate((element) => element.scrollTo(0, 500));
    await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThan(before!.y);
    expect(await page.locator('.owner-sidebar').boundingBox()).toEqual(left);
    expect(await page.locator('.owner-ai').boundingBox()).toEqual(right);
    await page.screenshot({
      path: testInfo.outputPath('desktop-middle-scrolled.png'),
      fullPage: true,
    });
    await page.locator('.owner-main').evaluate((element) => element.scrollTo(0, 0));
    await openAccount(page);
    await expect(page.getByRole('button', { name: 'Refresh access', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('desktop-account-menu.png'),
      fullPage: true,
    });
  });
}

test('long restaurant names fit the dashboard and onboarding account menu', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(context);
  state.venues = [
    { ...venue, name: 'RES-02 SYNTHETIC VERIFICATION 2026-11-01 A - not a restaurant' },
  ];
  await signIn(page, undefined, false);
  await expect(page.locator('.owner-progress')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.locator('summary[aria-label="Owner account"]').click();
  await expect(page.getByLabel('Restaurant', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('saved dish photos replace the menu icon in the menu table, read as private blobs', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  const drafts = state.drafts[venue.venueId]!;
  const original = drafts[0]!;
  const firstPhoto = original.manual_fields!.photoId!;
  const lastPhoto = crypto.randomUUID();
  state.photos.set(lastPhoto, state.photos.get(firstPhoto)!);
  state.unavailableDraftPhoto = firstPhoto;
  for (let index = 0; index < 20; index++) {
    const id = crypto.randomUUID();
    const name = index === 19 ? 'Fictional Dessert' : `Fictional Salad ${index + 1}`;
    drafts.push({
      ...original,
      id,
      draft_id: id,
      name,
      manual_fields: { ...original.manual_fields!, name, photoId: index === 19 ? lastPhoto : null },
    });
  }
  const photoReads = () => state.apiCalls.filter((call) => /\/photos\/[^/]+$/.test(call.path));
  await signIn(page, undefined, false);
  await expect(page.getByRole('heading', { name: 'Welcome to PeekaPlate' })).toBeVisible();
  expect(photoReads()).toHaveLength(0);
  const failedPhoto = page.waitForResponse(
    (response) => response.url().endsWith(`/photos/${firstPhoto}`) && response.status() === 503,
  );
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const withPhoto = page.locator('.mrow').filter({ hasText: 'Fictional Lentil Soup' });
  await failedPhoto;
  await expect(withPhoto.locator('.thumb .ic')).toBeVisible();
  state.unavailableDraftPhoto = null;
  await page.getByRole('button', { name: 'Reload saved work', exact: true }).click();
  const photo = withPhoto.locator('.thumb img');
  await expect(photo).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  const noPhoto = page
    .locator('.mrow')
    .filter({ has: page.getByRole('button', { name: 'Edit Fictional Salad 1', exact: true }) });
  await expect(noPhoto.locator('.thumb .ic')).toBeVisible();
  const belowFold = page.locator('.mrow').filter({ hasText: 'Fictional Dessert' });
  await expect(belowFold).not.toBeInViewport();
  expect(photoReads()).toHaveLength(2);
  expect(photoReads()[0]?.actor).toBe(ownerId);
  await belowFold.scrollIntoViewIfNeeded();
  await expect(belowFold.locator('.thumb img')).toHaveAttribute('src', /^blob:/);
});

test('saved 2.5D composition supplies menu thumbnails without generation or approval', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  const draft = state.drafts[venue.venueId]![0]!;
  const photoId = draft.manual_fields!.photoId!;
  const requests: string[] = [];
  let previewAvailable = true;
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${draft.id}/photos/${photoId}/portion**`,
    async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      requests.push(route.request().method());
      if (new URL(route.request().url()).pathname.endsWith('/image')) {
        if (!previewAvailable)
          return route.fulfill({ headers, contentType: 'image/svg+xml', body: '<not-an-image>' });
        expect(new URL(route.request().url()).searchParams.get('review')).toBe('b'.repeat(64));
        return route.fulfill({
          headers,
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><ellipse cx="40" cy="30" rx="35" ry="20" fill="orange"/></svg>',
        });
      }
      return route.fulfill({
        headers,
        json: {
          portionReview: {
            status: 'needs_review',
            dish_id: draft.id,
            draft_revision_id: photoId,
            reviewToken: 'b'.repeat(64),
            approved: true,
          },
        },
      });
    },
  );
  await signIn(page);
  const thumbnail = page
    .locator('.mrow')
    .filter({ hasText: 'Fictional Lentil Soup' })
    .locator('.thumb img');
  await expect(thumbnail).toHaveAttribute('src', /^blob:/);
  await expect
    .poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(80);
  expect(requests).toEqual(['GET', 'GET']);
  expect(state.apiCalls.some(({ path }) => path.endsWith(`/photos/${photoId}`))).toBe(false);
  previewAvailable = false;
  await page.getByRole('button', { name: 'Reload saved work', exact: true }).click();
  await expect
    .poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(1);
  expect(requests.every((method) => method === 'GET')).toBe(true);
});

test('menu typography and locked-page copy keep the authored live boundary', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toHaveCSS(
    'font-size',
    '28px',
  );
  await expect(page.locator('.owner-nav-hint')).toHaveText(
    'Verify every saved dish to open the dashboard. Publication remains a separate step.',
  );
  state.venues = [{ ...venue, permission: 'editor' }];
  await openAccount(page);
  await page.getByRole('button', { name: 'Refresh access', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Dish performance', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expect(page.locator('.owner-nav-hint')).not.toContainText('after you publish');
});

test('live image source previews decode and release their blobs on replace, remove and sign-out', async ({
  context,
  page,
}) => {
  await fixture(context);
  await page.addInitScript(() => {
    const original = URL.revokeObjectURL.bind(URL);
    (window as unknown as { revokedSourceUrls: string[] }).revokedSourceUrls = [];
    URL.revokeObjectURL = (url) => {
      (window as unknown as { revokedSourceUrls: string[] }).revokedSourceUrls.push(url);
      original(url);
    };
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Upload photos/PDF', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const image = {
    name: 'source.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
      'base64',
    ),
  };
  const upload = async (name: string) => {
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ ...image, name });
    const preview = page.getByRole('img', { name: `Preview of ${name}`, exact: true });
    await expect(preview).toBeVisible();
    await expect
      .poll(() => preview.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    return (await preview.getAttribute('src'))!;
  };
  const revoked = (url: string) =>
    page.evaluate(
      (value) =>
        (window as unknown as { revokedSourceUrls: string[] }).revokedSourceUrls.includes(value),
      url,
    );
  const first = await upload('source.png');
  expect(first).toMatch(/^blob:/);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Replace source.png', exact: true }).click(),
  ]);
  await chooser.setFiles({ ...image, name: 'replacement.png' });
  const replacement = page.getByRole('img', { name: 'Preview of replacement.png', exact: true });
  await expect(replacement).toBeVisible();
  await expect.poll(() => revoked(first)).toBe(true);
  const second = (await replacement.getAttribute('src'))!;
  await page.getByRole('button', { name: 'Remove replacement.png', exact: true }).click();
  await expect(replacement).toHaveCount(0);
  await expect.poll(() => revoked(second)).toBe(true);
  const last = await upload('final.png');
  await openAccount(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => revoked(last)).toBe(true);
});

test('leaving an image selection ignores delayed group creation', async ({ context, page }) => {
  const state = await fixture(context);
  let started = false;
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let finished = false;
  await page.route('**/upload-groups', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    started = true;
    await waiting;
    await route.fallback();
    finished = true;
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Upload photos/PDF', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  try {
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'pending.png',
        mimeType: 'image/png',
        buffer: Buffer.from('synthetic pending source'),
      });
    await expect.poll(() => started).toBe(true);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Choose how to add your menu', exact: true }),
    ).toBeVisible();
  } finally {
    release();
  }
  await expect.poll(() => finished).toBe(true);
  await expect.poll(() => state.jobs[venue.venueId]?.length).toBe(1);
  expect(state.jobs[venue.venueId]?.[0]?.source_uploaded).toBe(false);
  await expect(page.locator('.pp-onboard-preview__image')).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Choose how to add your menu', exact: true }),
  ).toBeVisible();
});

test('a browser file with no MIME keeps original bytes and a declared PDF upload', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Upload photos/PDF', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const original = Buffer.from('%PDF-1.7 synthetic empty MIME fixture');
  const sent: Array<{ type: string | undefined; body: Buffer | null }> = [];
  page.on('request', (request) => {
    if (/\/upload-groups\/[^/]+\/files\/0$/.test(new URL(request.url()).pathname))
      sent.push({ type: request.headers()['content-type'], body: request.postDataBuffer() });
  });
  // Playwright infers a MIME for file payloads; emulate the browser's actual empty-type File.
  await page
    .locator('input[type=file]')
    .first()
    .evaluate((input) => {
      const files = new DataTransfer();
      files.items.add(
        new File(['%PDF-1.7 synthetic empty MIME fixture'], 'synthetic.pdf', { type: '' }),
      );
      (input as HTMLInputElement).files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  await expect.poll(() => state.jobs[venue.venueId]?.[0]?.source_uploaded).toBe(true);
  expect(sent).toEqual([{ type: 'application/pdf', body: original }]);
});

test('the live dish approval describes the category validation error', async ({ page }) => {
  test.skip(!authoredDemoAvailable, 'Preview-only fixture entry is absent from this release.');
  await page.route('**/src/onboarding/demo.tsx*', async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const react = source.match(/from ["']([^"']*\/react\.js[^"']*)["']/)?.[1];
    const dom = source.match(/from ["']([^"']*\/react-dom_client\.js[^"']*)["']/)?.[1];
    expect(react).toBeDefined();
    expect(dom).toBeDefined();
    await route.fulfill({
      response,
      body: `import React from ${JSON.stringify(react)};
      import ReactDOM from ${JSON.stringify(dom)};
      import {DishEditor} from '/src/owner-menu/DishEditor.tsx';
      import {emptyManualDish} from '/src/owner-menu/dishForm.ts';
      import {OnboardingLayout} from '/src/onboarding/OnboardingLayout.tsx';
      function Case(){const [value,set]=React.useState(emptyManualDish());return React.createElement(OnboardingLayout,{bare:true},React.createElement(DishEditor,{value,onChange:set,onSave(){},onVerify(){},onCancel(){}}));}
      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Case));`,
    });
  });
  await page.goto(`${origin}/owner-onboarding.html`);
  await page.getByRole('textbox', { name: /^Dish name/ }).press('Enter');
  const category = page.getByRole('combobox', { name: /Category/ });
  await expect(category).toHaveAttribute('aria-describedby', 'f-cat-error');
  await expect(page.locator('#f-cat-error')).toHaveText('Error: Select a category');
});

for (const width of [1440, 390]) {
  test(`records original regression demo pages at ${width}px`, async ({ page }, testInfo) => {
    test.skip(!authoredDemoAvailable, 'Preview-only demo entries are absent from this release.');
    await page.setViewportSize({ width, height: 1052 });
    await page.goto(`${origin}/owner-onboarding.html`);
    await expect(page.getByLabel('Restaurant name')).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('demo-only-restaurant-details.png'),
      fullPage: true,
    });
    await page.goto(`${origin}/first-dashboard.html`);
    await page.getByLabel('Setup state').selectOption('details');
    await page.screenshot({
      path: testInfo.outputPath('demo-only-first-dashboard.png'),
      fullPage: true,
    });
    await page.goto(`${origin}/owner-dashboard.html`);
    await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
    await page.screenshot({ path: testInfo.outputPath('demo-only-menu-list.png'), fullPage: true });
    await page
      .getByRole('button', { name: /Add dish/ })
      .first()
      .click();
    await page.screenshot({ path: testInfo.outputPath('demo-only-dish-form.png'), fullPage: true });
  });
}

for (const width of [1440, 390]) {
  test(`records every connected owner page at ${width}px`, async ({ context, page }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: width === 1440 ? 1052 : 844 });
    const state = await fixture(context);
    let shot = 0;
    const capture = async (name: string) => {
      await page.screenshot({
        path: testInfo.outputPath(`${String(++shot).padStart(2, '0')}-${name}.png`),
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    };
    await page.goto(`${origin}/owner-auth.html`);
    await capture('email-entry');
    await page.getByLabel('Email address').fill('owner@example.test');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await capture('sign-in');
    await page.getByLabel('Password', { exact: true }).fill('synthetic-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.owner-progress')).toBeVisible();
    await capture('first-dashboard');
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
    await capture('menu-empty');
    await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
    await capture('source-choice');
    await page.getByText('Paste URL', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await capture('menu-link');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByText('Upload photos/PDF', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await capture('menu-upload');
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'synthetic.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
          'base64',
        ),
      });
    await expect.poll(() => state.jobs[venue.venueId]?.[0]?.source_uploaded).toBe(true);
    await capture('upload-preview');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByText('Queued for processing', { exact: true })).toBeVisible();
    await capture('menu-processing');
    // The synthetic worker finishes without extracted dishes; the owner adds a manual dish next.
    // Pending extraction must never be used to unlock reporting.
    state.jobs[venue.venueId] = state.jobs[venue.venueId]!.map((job) => ({
      ...job,
      status: 'complete',
      started_at: '2026-11-15T00:00:01Z',
      finished_at: '2026-11-15T00:00:02Z',
    }));
    await page.getByRole('button', { name: 'View saved dishes', exact: true }).click();
    await page.getByRole('button', { name: 'Add dish', exact: true }).click();
    await capture('dish-empty');
    await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional soup');
    await addCategory(page, 'Soup');
    await page.getByRole('textbox', { name: /^Price/ }).fill('9.50');
    await expect(page.getByRole('textbox', { name: /^Price \(USD\)/ })).toBeVisible();
    await acknowledgeDish(page);
    await completeRequiredDish(page);
    // Private upload must finish, but dish text remains unsaved until Continue.
    await expect.poll(() => state.photos.size).toBe(1);
    await expect(
      page.getByRole('button', { name: 'Continue to review', exact: true }),
    ).toBeEnabled();
    expect(state.drafts[venue.venueId]?.length ?? 0).toBe(0);
    await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
    await expect(
      page.getByText('Draft saved. This has not approved or published your menu.'),
    ).toBeVisible();
    await capture('dish-saved');
    expect(state.verificationCommands).toEqual([]);
    await page.getByRole('button', { name: 'Complete verification', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Menu verified' })).toBeVisible();
    await page.getByRole('button', { name: 'Go to dashboard', exact: true }).click();
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await capture('menu-saved');
    expect(state.apiCalls.some((call) => /publications|\/approvals$/.test(call.path))).toBe(false);
    await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
    await expect(page.getByRole('table')).toBeVisible();

    const scatter = page.locator('.scatter-svg');
    await expect(scatter).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'X-axis', exact: true })).toHaveValue(
      'active_sessions',
    );
    await expect(page.getByRole('combobox', { name: 'Y-axis', exact: true })).toHaveValue(
      'open_rate',
    );

    await scatter.focus();
    await expect(scatter).toBeFocused();
    await expect(page.locator('.scatter-detail')).toContainText('Open rate');

    await scatter.press('ArrowRight');
    await expect(page.locator('.scatter-detail')).toContainText('Visits');

    const detail = page.locator('.scatter-detail');
    const beforeNavigation = await detail.innerText();

    await scatter.press('ArrowRight');
    await expect(detail).not.toHaveText(beforeNavigation);

    const dots = scatter.locator('.scatter-dot');
    await expect(dots).toHaveCount(3);

    const overlapping = dots.last();
    const cx = await overlapping.getAttribute('cx');
    const cy = await overlapping.getAttribute('cy');

    const samePosition = scatter.locator(`.scatter-dot[cx="${cx}"][cy="${cy}"]`);
    await expect(samePosition).toHaveCount(2);

    await samePosition.last().click({ force: true });
    const firstSelection = await detail.innerText();

    await samePosition.last().click({ force: true });
    await expect(detail).not.toHaveText(firstSelection);
    await expect(detail).toContainText('Open rate 50%');

    await capture('owner-report');

    await page.getByRole('button', { name: 'View as table', exact: true }).click();
    await expect(scatter).toHaveCount(0);
    await capture('owner-report-table');

    await page.getByRole('button', { name: 'Show chart', exact: true }).click();
    await expect(scatter).toBeVisible();
    if (process.env.PEEKAPLATE_TEST_OWNER_AI !== 'false') {
      if (width <= 900) await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
      const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
      await askReportQuestion(panel);
      await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
      await capture('ai-report-synthetic-http');
      if (width <= 900) await page.keyboard.press('Escape');
    }
    state.reportStatus = 403;
    state.venues = [];
    await page.getByRole('button', { name: 'Restaurant Setup', exact: true }).click();
    await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
    await capture('access-denied');
  });
}

test('profile save reloads authenticated details and never verifies an owner submission', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page, undefined, false);
  await page.getByRole('button', { name: 'Start: Restaurant details', exact: true }).click();
  await page.getByRole('textbox', { name: /^Restaurant name/ }).fill('Ember & Stone');
  await page.getByRole('textbox', { name: /^City/ }).fill('San Francisco');
  await page.getByRole('textbox', { name: /^Street address/ }).fill('100 Fictional Street');
  await page.getByRole('textbox', { name: /^Phone number/ }).fill('(555) 234-5678');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => state.profiles[venue.venueId]?.version).toBe(1);
  expect(state.profiles[venue.venueId]?.status).toBe('submitted');
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', exact: true }),
  ).toBeVisible();
  await openAccount(page);
  await page.getByRole('button', { name: 'Restaurant details', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^Street address/ })).toHaveValue(
    '100 Fictional Street',
  );
  await page.getByRole('textbox', { name: /^Street address/ }).fill('101 Fictional Street');
  await openAccount(page);
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^Street address/ })).toHaveValue(
    '101 Fictional Street',
  );
  expect(state.profiles[venue.venueId]?.fields.street).toBe('100 Fictional Street');
  await openAccount(page);
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Restaurant details', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^Street address/ })).toHaveValue(
    '101 Fictional Street',
  );
  await openAccount(page);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Restaurant details', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^Street address/ })).toHaveValue(
    '100 Fictional Street',
  );
});

test('a delayed profile save preserves navigation back to the dashboard', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  state.delayProfileSave = true;
  await signIn(page, undefined, false);
  await page.getByRole('button', { name: 'Start: Restaurant details', exact: true }).click();
  await page.getByRole('textbox', { name: /^Restaurant name/ }).fill('Ember & Stone');
  await page.getByRole('textbox', { name: /^City/ }).fill('San Francisco');
  await page.getByRole('textbox', { name: /^Street address/ }).fill('100 Fictional Street');
  await page.getByRole('textbox', { name: /^Phone number/ }).fill('(555) 234-5678');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => state.profileSaveStarted).toBe(true);
  await page.getByRole('button', { name: 'Go to dashboard', exact: true }).click();
  state.releaseProfileSave();
  await expect(
    page.getByText(
      'Restaurant details saved and submitted for team verification. This does not publish your menu.',
    ),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', exact: true }),
  ).toBeVisible();
  expect(state.profiles[venue.venueId]?.version).toBe(1);
});

test('a delayed restaurant photo does not reset unsaved restaurant details', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const photoId = crypto.randomUUID();
  state.profiles[venue.venueId] = {
    version: 1,
    status: 'submitted',
    fields: {
      name: 'Ember & Stone',
      city: 'San Francisco',
      street: '100 Fictional Street',
      line2: '',
      phone: '5552345678',
      email: '',
      photoId,
    },
  };
  state.photos.set(
    photoId,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
  state.delayProfilePhoto = true;
  await signIn(page, undefined, false);
  await page.getByRole('button', { name: 'Edit: Restaurant details', exact: true }).click();
  await page.getByRole('textbox', { name: /^Street address/ }).fill('101 Fictional Street');
  await expect
    .poll(() => state.apiCalls.some((call) => call.path.endsWith(`/profile/photos/${photoId}`)))
    .toBe(true);
  state.releaseProfilePhoto();
  await expect(page.getByRole('img', { name: 'Restaurant logo', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: /^Street address/ })).toHaveValue(
    '101 Fictional Street',
  );
});

test('metadata outage preserves menu work but a later sibling auth denial clears it', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  state.profileStatus = 503;
  state.setupStatus = 503;
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
  await expect(
    page.getByText(
      'Restaurant details and setup status are temporarily unavailable. Saved menu work remains available.',
    ),
  ).toBeVisible();
  state.setupStatus = 403;
  state.delaySetup = true;
  const before = state.apiCalls.filter((call) => call.path.endsWith('/setup')).length;
  await page.reload();
  await expect
    .poll(() => state.apiCalls.filter((call) => call.path.endsWith('/setup')).length)
    .toBeGreaterThan(before);
  state.venues = [];
  state.releaseSetup();
  await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
});

test('restores the authored first dashboard instead of the wiring list', async ({
  context,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1052 });
  await fixture(context);
  await signIn(page, 'owner@example.test', false);
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.owner-progress')).toBeVisible();
  await expect(page.locator('.owner-step')).toHaveCount(3);
  await expect(page.locator('.owner-verify')).toBeVisible();
  await expect(page.getByText('Not published', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('0 of 3 steps complete', { exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('authored-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.screenshot({ path: testInfo.outputPath('authored-mobile.png'), fullPage: true });
});

test('keeps the authored onboarding frame and Screen 9 cards when connected', async ({
  context,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1358 });
  await fixture(context);
  await signIn(page, 'owner@example.test', false);
  await page.getByRole('button', { name: 'Start: Add your menu', exact: true }).click();
  await expect(page.locator('.pp-onboard')).toBeVisible();
  await expect(page.locator('.pp-onboard__nav')).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
  await expect(page.locator('.pp-onboard-option')).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath('source-choice-desktop.png'), fullPage: true });
  await page.getByText('Upload photos/PDF', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('upload-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByText('Add manually', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.locator('.s09-grid')).toBeVisible();
  await expect(page.locator('.s09-card')).toBeVisible();
  await expect(page.locator('.s09-sidecard').first()).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('authored-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.screenshot({ path: testInfo.outputPath('authored-mobile.png'), fullPage: true });
});

// Rania's #213 review: the live S09 opened from S06 returns to S06 (not the Menu list or S10),
// and each screen change moves focus to the new heading.
test('live Screen 9 opened from S06 goes Back to S06 and focus follows each screen', async ({
  context,
  page,
}) => {
  await fixture(context);
  await signIn(page, 'owner@example.test', false);
  await page.getByRole('button', { name: 'Start: Add your menu', exact: true }).click();
  const s06 = page.getByRole('heading', { level: 1, name: 'Choose how to add your menu' });
  await expect(s06).toBeFocused();
  await page.getByText('Add manually', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.locator('.s09-grid')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Add dish' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Continue to review', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(s06).toBeVisible();
  await expect(s06).toBeFocused();
});

test('editing a legacy manual dish preserves an absent dietary field', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  expect(state.drafts[venue.venueId]![0]!.manual_fields).not.toHaveProperty('dietary');
  await signIn(page);
  await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
  await expect(page.getByRole('combobox', { name: /^Dietary Info/ })).toHaveText(
    'Select dietary info',
  );
  await page.getByRole('textbox', { name: /^Price/ }).fill('12.50');
  await acknowledgeDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  const saved = state.drafts[venue.venueId]![0]!.manual_fields;
  expect(saved).toMatchObject({ priceAmount: '12.50' });
  expect(saved).not.toHaveProperty('dietary');
});

test('manual dish and original private photo survive save and reload', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional Lentil Soup');
  await addCategory(page, 'Soup');
  await page.getByRole('textbox', { name: /^Price/ }).fill('9.50');
  await expect(page.getByRole('textbox', { name: /^Price \(USD\)/ })).toBeVisible();
  const dietary = page.getByRole('combobox', { name: /^Dietary Info/ });
  await page.mouse.move(0, 0);
  await dietary.press('Enter');
  await dietary.press('Enter');
  await expect(page.getByRole('option', { name: 'Vegan', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await dietary.press('End');
  await dietary.press('Enter');
  await expect(page.getByRole('option', { name: 'Vegetarian', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await dietary.press('Escape');
  await expect(dietary).toHaveText('Vegan, Gluten-free');
  const original = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  await page
    .getByLabel('Dish photo', { exact: true })
    .setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: original });
  await acknowledgeDish(page);
  await completeRequiredDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  expect([...state.photos.values()][0]).toEqual(original);
  expect(state.drafts[venue.venueId]?.[0]?.manual_fields).toMatchObject({
    allergens: { status: 'unknown', items: [] },
    dietary: ['vegan', 'gluten-free'],
    servingSize: '1',
    servingCount: 1,
  });
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^Price/ })).toHaveValue('9.50');
  await expect(dietary).toHaveText('Vegan, Gluten-free');
  await dietary.click();
  await page.getByRole('option', { name: 'Vegan', exact: true }).click();
  await page.getByRole('option', { name: 'Gluten-free', exact: true }).click();
  await dietary.press('Escape');
  await page.getByRole('spinbutton', { name: 'Serving size (people)', exact: true }).fill('2');
  await acknowledgeDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  expect(state.drafts[venue.venueId]?.[0]?.manual_fields).toMatchObject({
    servingSize: '2',
    servingCount: 2,
    dietary: [],
  });
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
  await expect(dietary).toHaveText('Select dietary info');
  await expect(
    page.getByRole('spinbutton', { name: 'Serving size (people)', exact: true }),
  ).toHaveValue('2');
  // Serving size is the only portion input; there is no separate people-served count.
  await expect(page.getByRole('spinbutton', { name: 'People served', exact: true })).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'Private draft dish' })).toBeVisible();
  const license = page.getByRole('checkbox', {
    name: 'I have the right to use this photo.',
  });
  const reviewed = page.getByRole('checkbox', {
    name: /I reviewed the text/,
  });
  await expect(license).not.toBeChecked();
  await expect(reviewed).not.toBeChecked();
  await acknowledgeDish(page);
  await page
    .getByLabel('Dish photo', { exact: true })
    .setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: original });
  await expect(license).not.toBeChecked();
  await reviewed.check();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Changed fictional soup');
  await expect(reviewed).not.toBeChecked();
  expect(state.apiCalls.some((call) => /approve|publications/.test(call.path))).toBe(false);
});

test('URL and manual sources share saved work and queued status is not a fake success', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Paste URL', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Paste URL' })).toBeChecked();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const menuUrl = page.getByLabel('Menu URL');
  await menuUrl.fill('https://restaurant.example/menu.pdf');
  await expect(menuUrl).toHaveCSS('padding-left', '44px');
  await expect(menuUrl).toHaveCSS('padding-right', '44px');
  await page.getByRole('button', { name: 'Import menu', exact: true }).click();
  await expect(page.getByText('Queued for processing', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View saved dishes', exact: true }).click();
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Add dish', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional side salad');
  await acknowledgeDish(page);
  await completeRequiredDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Save and Exit', exact: true }).click();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByText('Saved sources (1)', { exact: true }).click();
  await expect(page.getByText('URL source — queued; 0 dishes.')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Edit Fictional side salad', exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Edit Fictional side salad', exact: true }),
  ).toBeVisible();
  expect(state.jobs[venue.venueId]).toHaveLength(1);
});

test('a stale draft save leaves the current edit visible instead of reporting success', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Unsaved fictional soup');
  state.conflictSave = true;
  await acknowledgeDish(page);
  await completeRequiredDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Saved data changed' })).toContainText(
    'Saved data changed',
  );
  await expect(page.getByRole('textbox', { name: /^Dish name/ })).toHaveValue(
    'Unsaved fictional soup',
  );
  expect(state.drafts[venue.venueId]).toBeUndefined();
});

test('photo replacement cancels its immutable group and PDF stays a separate source in the same workspace', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Upload photos/PDF', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: image });
  await expect.poll(() => state.jobs[venue.venueId]?.[0]?.source_uploaded).toBe(true);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Replace first.png', exact: true }).click();
  await (await chooser).setFiles({
    name: 'replacement.png',
    mimeType: 'image/png',
    buffer: Buffer.concat([image, Buffer.from([0])]),
  });
  await expect.poll(() => state.jobs[venue.venueId]?.length).toBe(2);
  expect(state.jobs[venue.venueId]?.[0]?.status).toBe('cancelled');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'View saved dishes', exact: true }).click();
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Upload photos/PDF', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'synthetic.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7 synthetic HTTP fixture only'),
    });
  await expect.poll(() => state.jobs[venue.venueId]?.length).toBe(3);
  await expect.poll(() => state.jobs[venue.venueId]?.[2]?.source_uploaded).toBe(true);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText('Queued for processing', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View saved dishes', exact: true }).click();
  await page.getByText('Saved sources (3)', { exact: true }).click();
  await expect(page.getByText('PHOTO source — queued; 0 dishes.')).toBeVisible();
  await expect(page.getByText('PDF source — queued; 0 dishes.')).toBeVisible();
});

test('revoked menu access removes saved private state and reloads memberships', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await expect(page.getByRole('button', { name: 'Reload saved work', exact: true })).toBeVisible();
  // Revoke on the reload request itself. Background artwork reads may otherwise
  // detect revocation and remove the button before Playwright can click it.
  await context.route(`${api}/venues/${venue.venueId}/menus/jobs`, async (route) => {
    state.menuStatus = 403;
    state.venues = [];
    await route.fallback();
  });
  await page.getByRole('button', { name: 'Reload saved work', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
  await expect(page.getByRole('heading', { name: venue.name })).toHaveCount(0);
});

test('a delayed URL import cannot reopen a screen the owner left', async ({ context, page }) => {
  const state = await fixture(context);
  state.delayUrl = true;
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Paste URL', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Menu URL').fill('https://restaurant.example/menu.pdf');
  await page.getByRole('button', { name: 'Import menu', exact: true }).click();
  await expect.poll(() => state.urlStarted).toBe(true);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  state.releaseUrl();
  await expect.poll(() => state.jobs[venue.venueId]?.length).toBe(1);
  await expect(page.getByRole('heading', { name: 'Choose how to add your menu' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Add dish', exact: true })).toHaveCount(0);
});

test('processing waits for a slow status read instead of invalidating it with another poll', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  state.jobs[venue.venueId] = [
    {
      id: JOB,
      source_type: 'pdf',
      status: 'queued',
      attempt_count: 0,
      max_attempts: 3,
      error_code: null,
      draft_count: 0,
      source_uploaded: true,
      created_at: '2026-11-15T00:00:00Z',
      started_at: null,
      finished_at: null,
    },
  ];
  await page.clock.install();
  await signIn(page);
  await page.getByText('Saved sources (1)', { exact: true }).click();
  await page.getByRole('button', { name: 'View processing', exact: true }).click();
  state.delayJobs = true;
  state.jobsReads = 0;
  await page.clock.runFor(5000);
  await expect.poll(() => state.jobsReads).toBe(1);
  await page.clock.runFor(5000);
  expect(state.jobsReads).toBe(1);
  state.jobs[venue.venueId]![0]!.status = 'complete';
  state.releaseJobs();
  await expect(page.getByRole('heading', { name: 'No dishes found', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View saved dishes', exact: true }).click();
  await page.getByText('Saved sources (1)', { exact: true }).click();
  await expect(page.getByText('PDF source — complete; 0 dishes.')).toBeVisible();
});

test('identical corrections on separate extracted candidates get separate command identities', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const candidates = state.review.items.slice(0, 2);
  state.drafts[venue.venueId] = candidates.map((item) => ({
    id: crypto.randomUUID(),
    draft_id: crypto.randomUUID(),
    job_id: JOB,
    candidate_id: item.candidate.candidate_id,
    origin: 'extracted',
    draft_version: 1,
    name: item.effective.name,
    category: item.effective.category ?? null,
    description: item.effective.description ?? null,
    price_amount: item.effective.price_amount ?? null,
    price_currency: item.effective.price_currency ?? null,
    ingredients: item.effective.ingredients ?? null,
    source_text: 'Synthetic source',
    review_warnings: [],
    review_status: 'pending',
  }));
  await signIn(page);
  for (const item of candidates) {
    await page.getByRole('button', { name: `Edit ${item.effective.name}`, exact: true }).click();
    await addCategory(page, 'Sides');
    await acknowledgeDish(page);
    await completeRequiredDish(page);
    await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
    await expect(
      page.getByText('Draft saved. This has not approved or published your menu.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Save and Exit', exact: true }).click();
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
  }
  expect(state.correctionIds).toHaveLength(2);
  expect(new Set(state.correctionIds).size).toBe(2);
});

test('a delayed review session cannot reopen an editor after shell navigation', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  state.drafts[venue.venueId] = [
    {
      id: crypto.randomUUID(),
      draft_id: crypto.randomUUID(),
      job_id: JOB,
      candidate_id: item.candidate.candidate_id,
      origin: 'extracted',
      draft_version: 1,
      name: item.effective.name,
      category: item.effective.category ?? null,
      description: item.effective.description ?? null,
      price_amount: item.effective.price_amount ?? null,
      price_currency: item.effective.price_currency ?? null,
      ingredients: item.effective.ingredients ?? null,
      source_text: 'Synthetic source',
      review_warnings: [],
      review_status: 'pending',
    },
  ];
  await signIn(page);
  await expect(
    page.getByRole('button', { name: `Edit ${item.effective.name}`, exact: true }),
  ).toBeVisible();
  state.reviewStarted = false;
  state.delayReview = true;
  await page.getByRole('button', { name: `Edit ${item.effective.name}`, exact: true }).click();
  await expect.poll(() => state.reviewStarted).toBe(true);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  state.releaseReview();
  await expect(page.locator('.owner-menu-workspace')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
  await expect(page.getByLabel('Category', { exact: true })).toHaveCount(0);
});

test('real SDK sign-in opens the server restaurant shell and authenticated report', async ({
  context,
  page,
}, testInfo) => {
  const state = await fixture(context, true);
  await signIn(page);
  await expect(page.locator('.owner-identity__name')).toHaveText(venue.name);
  await expect(page.getByRole('heading', { name: 'Your dishes' })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('owner-workspace-desktop.png'),
    fullPage: true,
  });
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'AI Insight Report', exact: true }),
  ).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect(
    page.getByText('Synthetic test data from the report API. Not real diners.'),
  ).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'PeekaPlate AI' })).toHaveCount(
    process.env.PEEKAPLATE_TEST_OWNER_AI === 'false' ? 0 : 1,
  );
  expect(state.apiCalls.every((call) => call.actor === ownerId)).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.locator('.owner-identity__name')).toHaveText(venue.name);
  await openAccount(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to PeekaPlate' })).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
});

test('new accounts without restaurant membership see an honest empty state', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  state.venues = [];
  await signIn(page, undefined, false);
  await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
  expect(state.apiCalls.map((call) => call.path)).toEqual(['/staff/venues']);
});

test('multiple restaurants require selection and a switch removes the old report', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.venues = [venue, otherVenue];
  await signIn(page, undefined, false);
  await expect(page.getByRole('heading', { name: 'Choose a restaurant' })).toBeVisible();
  await openAccount(page);
  await page.getByLabel('Restaurant', { exact: true }).selectOption(venue.venueId);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await openAccount(page);
  await page.getByLabel('Restaurant', { exact: true }).selectOption(otherVenue.venueId);
  await expect(page.locator('.owner-identity__name')).toHaveText(otherVenue.name);
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('created categories stay with their restaurant during a signed-in visit', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.venues = [venue, otherVenue];
  await signIn(page, undefined, false);
  const openDish = async (restaurant: typeof venue) => {
    await openAccount(page);
    await page.getByLabel('Restaurant', { exact: true }).selectOption(restaurant.venueId);
    await expect(page.locator('.owner-identity__name')).toHaveText(restaurant.name);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  };
  const back = async () => {
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Back', exact: true }).click();
  };
  const category = 'Only in restaurant A';
  const option = page.getByRole('option', { name: category, exact: true });
  await openDish(venue);
  await addCategory(page, category);
  await back();
  await openDish(otherVenue);
  await page.getByRole('combobox', { name: 'Category' }).click();
  await expect(option).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Category' }).press('Escape');
  await back();
  await openDish(venue);
  await page.getByRole('combobox', { name: 'Category' }).click();
  await expect(option).toHaveCount(1);
});

test('editor access does not enable owner-only reports or publication', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.venues = [{ ...venue, permission: 'editor' }];
  await signIn(page, undefined, false);
  await expect(page.locator('.owner-identity__name')).toHaveText(venue.name);
  await expect(page.getByRole('button', { name: 'Dish performance', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your dishes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review and publish' })).toHaveCount(0);
  expect(
    state.apiCalls.filter((call) => /prepared-menus|approvals|publications/.test(call.path)),
  ).toEqual([]);
});

test('a response for another actor never opens its restaurant', async ({ context, page }) => {
  const state = await fixture(context);
  state.invalidActor = true;
  await signIn(page, undefined, false);
  await expect(
    page.getByRole('heading', { name: 'Restaurant workspace unavailable' }),
  ).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
});

test('report revocation refreshes membership and clears private state', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await expect(page.locator('.owner-shell')).toBeVisible();
  state.reportStatus = 403;
  state.venues = [];
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

for (const permission of ['editor', 'revoked'] as const) {
  test(`a delayed background report denial rechecks menu access after an owner becomes ${permission}`, async ({
    context,
    page,
  }) => {
    const state = await fixture(context, true);
    state.published = () => true;
    state.delayReport = true;
    await signIn(page);
    await expect
      .poll(() => state.apiCalls.some((call) => call.path.endsWith('/analytics/dishes')))
      .toBe(true);
    await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
    const draftName = page.getByRole('textbox', { name: /^Dish name/ });
    await draftName.fill('Unsaved soup rename');

    state.venues = permission === 'editor' ? [{ ...venue, permission }] : [];
    state.reportStatus = 403;
    state.releaseReport();
    await expect(page.getByRole('complementary', { name: 'PeekaPlate AI' })).toHaveCount(0);
    if (permission === 'revoked') {
      await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
      await expect(draftName).toHaveCount(0);
      return;
    }

    await expect(
      page.getByRole('button', { name: 'Dish performance', exact: true }),
    ).toHaveAttribute('aria-disabled', 'true');
    await expect(draftName).toHaveValue('Unsaved soup rename');
    await acknowledgeDish(page);
    await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
    await expect(
      page.getByText('Draft saved. This has not approved or published your menu.'),
    ).toBeVisible();
    expect(state.drafts[venue.venueId]?.[0]?.name).toBe('Unsaved soup rename');
  });
}

test('sign-in and dashboard refresh each ask the provider about the owner once', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await expect(page.locator('.owner-shell')).toBeVisible();
  expect(state.identityRequests).toBe(1);
  const identityBefore = state.identityRequests;
  const apiBefore = state.apiCalls.length;
  await page.reload();
  await expect(page.locator('.owner-identity__name')).toHaveText(venue.name);
  await expect.poll(() => state.apiCalls.length).toBeGreaterThan(apiBefore + 1);
  await page.waitForLoadState('networkidle');
  // One check that the session is still valid; every API request after it reuses that token.
  expect(state.identityRequests - identityBefore).toBe(1);
});

test('once the token reuse window has passed, an expired identity removes the shell before an API request can use it', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await page.clock.install();
  await signIn(page);
  await expect(page.locator('.owner-shell')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload saved work', exact: true })).toBeVisible();
  const draft = state.drafts[venue.venueId]![0]!;
  const thumbnailPath = `/venues/${venue.venueId}/drafts/${draft.id}/photos/${draft.manual_fields!.photoId}`;
  // The saved dish's lazy thumbnail is part of the valid session's initial reads.
  await expect.poll(() => state.apiCalls.some(({ path }) => path === thumbnailPath)).toBe(true);
  const beforeExpiry = [...state.apiCalls];
  state.denyIdentity = true;
  // A token the provider confirmed is reused for five minutes (Sai, 28 Nov); after that the next
  // request asks the provider again and a denial still stops it.
  await page.clock.setSystemTime(Date.now() + 5 * 60_000 + 1_000);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to PeekaPlate' })).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
  expect(state.apiCalls).toEqual(beforeExpiry);
});

test('sign-out while membership is pending cannot restore a late restaurant response', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  state.delayMembership = true;
  await signIn(page, undefined, false);
  await expect.poll(() => state.apiCalls.length).toBeGreaterThan(0);
  await openAccount(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  state.releaseMembership();
  await expect(page.getByRole('heading', { name: 'Welcome to PeekaPlate' })).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
});

test('a different account signing in in another tab replaces old state and a late report', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await expect(page.locator('.owner-identity__name')).toHaveText(venue.name);
  state.delayReport = true;
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect
    .poll(() => state.apiCalls.some((call) => call.path.endsWith('/analytics/dishes')))
    .toBe(true);
  const other = await context.newPage();
  await other.goto(origin);
  expect(
    await other.evaluate(async () => {
      const path = '/src/auth/supabase-auth.ts';
      const { connectOwnerAuth } = await import(path);
      const auth = connectOwnerAuth({
        url: 'https://auth-fixture.supabase.co',
        publishableKey: 'sb_publishable_synthetic_fixture_only',
        confirmationUrl: `${location.origin}/auth-confirm.html`,
      });
      return (
        await auth.service.signIn({ email: 'other@example.test', password: 'synthetic-password' })
      ).kind;
    }),
  ).toBe('signed_in');
  await expect(page.locator('.owner-identity__name')).toHaveText(otherVenue.name);
  state.releaseReport();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: venue.name })).toHaveCount(0);
});

test('SDK refresh supplies the new actor-bound token without keeping expired access', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await expect(page.locator('.owner-shell')).toBeVisible();
  const before = state.tokenVersion;
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.endsWith('-auth-token'));
    if (!key) throw new Error('Synthetic SDK session missing');
    const stored = JSON.parse(localStorage.getItem(key)!);
    stored.expires_at = Math.floor(Date.now() / 1000) - 120;
    localStorage.setItem(key, JSON.stringify(stored));
  });
  await openAccount(page);
  await page.getByRole('button', { name: 'Refresh access', exact: true }).click();
  await expect.poll(() => state.tokenVersion).toBeGreaterThan(before);
  await expect(page.locator('.owner-identity__name')).toHaveText(venue.name);
  expect(state.apiCalls.at(-1)?.version).toBe(state.tokenVersion);
});

test('late identity restoration cannot reopen a workspace after another tab signs out', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page);
  await expect(page.locator('.owner-shell')).toBeVisible();
  const before = state.identityRequests;
  state.delayIdentity = true;
  await page.reload();
  await expect.poll(() => state.identityRequests).toBeGreaterThan(before);
  const other = await context.newPage();
  await other.goto(origin);
  expect(
    await other.evaluate(async () => {
      const path = '/src/auth/supabase-auth.ts';
      const { connectOwnerAuth } = await import(path);
      const auth = connectOwnerAuth({
        url: 'https://auth-fixture.supabase.co',
        publishableKey: 'sb_publishable_synthetic_fixture_only',
        confirmationUrl: `${location.origin}/auth-confirm.html`,
      });
      return await auth.signOut();
    }),
  ).toBe(true);
  state.delayIdentity = false;
  state.releaseIdentity();
  await expect(page.getByRole('heading', { name: 'Welcome to PeekaPlate' })).toBeVisible();
  await expect(page.locator('.owner-shell')).toHaveCount(0);
});

test('phone workspace keeps every keyboard-focused tab and its outline inside the scroller', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(context);
  await signIn(page, 'owner@example.test', false);
  await expect(
    page.getByRole('button', { name: 'Start: Add your menu', exact: true }),
  ).toBeVisible();
  const tabs = page.getByRole('navigation', { name: 'Workspace' }).getByRole('button');
  const count = await tabs.count();
  expect(count).toBeGreaterThan(1);
  await tabs.first().focus();
  for (let i = 0; i < count; i++) {
    if (i > 0) await page.keyboard.press('Tab');
    const tab = tabs.nth(i);
    await expect(tab).toBeFocused();
    await expect
      .poll(() =>
        tab.evaluate((button) => {
          const item = button.getBoundingClientRect();
          const strip = button.closest('ul')!.getBoundingClientRect();
          const style = getComputedStyle(button);
          const outline = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
          return Math.round(
            Math.min(
              item.left - strip.left,
              strip.right - item.right,
              item.top - strip.top,
              strip.bottom - item.bottom,
            ) - outline,
          );
        }),
      )
      .toBeGreaterThanOrEqual(0);
  }
});

test('workspace supports keyboard, narrow screens and accessible labels', async ({
  context,
  page,
}, testInfo) => {
  await fixture(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(page.locator('.owner-shell')).toBeVisible();
  // WCAG 1.4.3 exempts logotypes; retain the authored orange wordmark.
  const axe = await new AxeBuilder({ page }).exclude('.owner-brand__name').analyze();
  expect(axe.violations).toEqual([]);
  await openAccount(page);
  await page.getByLabel('Restaurant', { exact: true }).focus();
  await expect(page.getByLabel('Restaurant', { exact: true })).toBeFocused();
  await page.screenshot({
    path: testInfo.outputPath('owner-workspace-mobile.png'),
    fullPage: true,
  });
  const overflow = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    elements: [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth)
      .map((element) => element.className)
      .slice(0, 12),
  }));
  expect(overflow.width, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewport);
});

test('the AI panel opens beside the live report and uses only the signed-in owner and restaurant', async ({
  context,
  page,
}, testInfo) => {
  const state = await fixture(context, true);
  await signIn(page);
  await expect(page.locator('.owner-identity__name')).toHaveText(venue.name);
  await expect(page.getByRole('complementary', { name: 'PeekaPlate AI' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('combobox')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Send question' })).toBeDisabled();
  await askReportQuestion(panel);
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
  await expect(panel.getByText('50%', { exact: true })).toBeVisible();
  await expect(panel.getByRole('figure')).toHaveCount(0);
  expect(state.analyses).toEqual([
    {
      venueId: venue.venueId,
      actor: ownerId,
      body: { question: soupQuestion },
      reference: reportReference(ownerId, venue.venueId),
    },
  ]);
  const axe = await new AxeBuilder({ page }).exclude('.owner-brand__name').analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('owner-workspace-ai.png'), fullPage: true });
  await page.getByRole('button', { name: 'Restaurant Setup', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'PeekaPlate AI' })).toHaveCount(0);
});

test('live chat uses reference question bubbles, answer cards and evidence for the selected restaurant', async ({
  context,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1171, height: 800 });
  const state = await fixture(context, true);
  state.venues = [venue, otherVenue];
  state.published = () => true;
  await signIn(page, undefined, false);
  await page.getByRole('combobox', { name: 'Restaurant', exact: true }).selectOption(venue.venueId);
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.locator('.owner-overview .kpi').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('reference-live-overview.png') });
  await page
    .getByRole('navigation', { name: 'Workspace' })
    .getByRole('button', { name: 'Dish performance', exact: true })
    .click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await expect(panel.locator('.owner-chips')).toContainText(venue.name);
  await expect(panel).not.toContainText('Simple & Quick');
  await expect(panel.getByRole('button', { name: chartQuestion, exact: true })).toBeVisible();
  await panel.getByRole('button', { name: chartQuestion, exact: true }).click();
  const log = panel.getByRole('log', { name: 'Conversation with PeekaPlate AI' });
  await expect(log.locator('.owner-chat__question')).toHaveText(chartQuestion);
  await expect(log.getByRole('figure', { name: 'Open rate chart' })).toBeVisible();
  await expect(log.getByText('Matches report', { exact: true })).toBeVisible();
  await expect(log.getByText('Source: Synthetic test report')).toBeHidden();
  await log.getByText('Show evidence', { exact: true }).click();
  await expect(log.getByText('Source: Synthetic test report')).toBeVisible();
  await expect(
    log.getByText(`Values checked against the authorized report for ${venue.name}.`),
  ).toBeVisible();
  expect(state.analyses).toHaveLength(1);
  expect(state.analyses[0]?.body).toEqual({ question: chartQuestion });
  await expect(panel.getByText('Suggested questions', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Show more questions' }).click();
  const suggestedAction = panel.getByRole('button', {
    name: 'What is the suggested action?',
    exact: true,
  });
  await expect(suggestedAction).toBeVisible();
  const input = panel.getByRole('textbox', { name: 'Ask a report question' });
  await input.fill('An unsent draft');
  await suggestedAction.click();
  await expect(log.getByRole('heading', { name: 'Suggested action', exact: true })).toBeVisible();
  await expect(input).toHaveValue('An unsent draft');
  await expect(log.locator('.owner-chat__question')).toHaveText([
    chartQuestion,
    'What is the suggested action?',
  ]);
  await expect(log.getByRole('figure', { name: 'Open rate chart' })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('reference-live-chat.png'), fullPage: true });
  expect(state.analyses).toHaveLength(1);
  await openAccount(page);
  await page
    .getByRole('combobox', { name: 'Restaurant', exact: true })
    .selectOption(otherVenue.venueId);
  await expect(page.locator('.owner-chat__question')).toHaveCount(0);
  await expect(page.locator('.owner-chat__answer')).toHaveCount(0);
});

test('switching restaurant clears the AI result and asks only for the new restaurant', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.venues = [venue, otherVenue];
  await signIn(page, undefined, false);
  await openAccount(page);
  await page.getByLabel('Restaurant', { exact: true }).selectOption(venue.venueId);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await askReportQuestion(panel);
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
  await openAccount(page);
  await page.getByLabel('Restaurant', { exact: true }).selectOption(otherVenue.venueId);
  await expect(page.getByRole('heading', { name: 'Open rate', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect(panel.getByText(otherVenue.name)).toBeVisible();
  await askReportQuestion(panel);
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
  expect(state.analyses.map((call) => call.venueId)).toEqual([venue.venueId, otherVenue.venueId]);
});

test('editor access shows no AI panel', async ({ context, page }) => {
  const state = await fixture(context, true);
  state.venues = [{ ...venue, permission: 'editor' }];
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Your dishes' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'PeekaPlate AI' })).toHaveCount(0);
  expect(state.analyses).toEqual([]);
});

test('the AI answer and requested chart use the displayed report values, including valid zero', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await page.getByRole('button', { name: 'View as table', exact: true }).click();
  await askReportQuestion(panel, chartQuestion);
  const chart = panel.getByRole('figure', { name: 'Open rate chart', exact: true });
  await expect(chart).toBeVisible();
  for (const [dish, value] of [
    ['Bowl', '0%'],
    ['Soup', '50%'],
    ['Salad', '50%'],
  ]) {
    const reportRow = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: 'Dish performance', exact: true }) })
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: dish, exact: true }) });

    await expect(reportRow.getByRole('cell').nth(2)).toHaveText(value);
    const item = chart.getByRole('listitem').filter({ hasText: dish });
    await expect(item.getByText(dish, { exact: true })).toBeVisible();
    await expect(item.getByText(value, { exact: true })).toBeVisible();
  }
  await expect(panel.getByText(/Answer period:.*Oct 19\s*–\s*20, 2026/)).toBeVisible();
  expect(state.analyses[0]).toMatchObject({
    venueId: venue.venueId,
    reference: reportReference(ownerId, venue.venueId),
    body: { question: chartQuestion },
  });

  await askReportQuestion(panel, 'What was the engagement rate for Bowl?');
  await expect(panel.getByText(/There is not enough verified evidence/)).toBeVisible();
  await expect(panel.getByText('Unknown', { exact: true })).toBeVisible();
  await expect(latestChatTurn(panel).getByText('Matches report', { exact: true })).toHaveCount(0);
  await expect(latestChatTurn(panel).getByText(/Values checked against/)).toHaveCount(0);
  await expect(chart).toHaveCount(1);
  await expect(latestChatTurn(panel).getByText('0%', { exact: true })).toHaveCount(0);

  await askReportQuestion(panel, 'How much revenue did we earn?');
  await expect(panel.getByText(/This report cannot answer that question/)).toBeVisible();
});

test('the AI panel shows the report period and an honest error when the review fails', async ({
  context,
  page,
}) => {
  await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await expect(panel.getByText(/Ask about this report/)).toBeVisible();
  await expect(panel.getByText(/Oct 19\s*–\s*20, 2026/)).toBeVisible();
  await context.route(`${api}/api/v1/venues/*/ai/questions`, (route) =>
    route.fulfill({
      status: 503,
      json: { error: 'unavailable' },
      headers: { 'Access-Control-Allow-Origin': origin },
    }),
  );
  await askReportQuestion(panel);
  await expect(panel.getByRole('alert')).toHaveText(
    'The report question could not be answered. Check your session or try again later.',
  );
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toHaveCount(0);
});

test('the AI chart shows recorded dish values with unknown freshness and rejects a changed point', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  const points = [
    { label: 'Bowl', value: 0 },
    { label: 'Soup', value: 0.5 },
    { label: 'Salad', value: 0.5 },
  ];
  state.recordedMetricPoints = points;
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await page.getByRole('button', { name: 'View as table', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await askReportQuestion(panel, chartQuestion);
  const chart = panel.getByRole('figure', { name: 'Open rate chart', exact: true });
  await expect(chart.getByRole('listitem').filter({ hasText: 'Bowl' })).toContainText('0%');
  const bowlRow = page
    .locator('section.card')
    .filter({ has: page.getByRole('heading', { name: 'Dish performance', exact: true }) })
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'Bowl', exact: true }) });

  await expect(bowlRow.getByRole('cell').nth(2)).toHaveText('0%');
  await expect(
    panel.getByText(
      'These values were recorded in this report. Report freshness hasn’t been verified.',
    ),
  ).toBeVisible();
  expect(state.analyses[0]).toMatchObject({
    reference: reportReference(ownerId, venue.venueId),
    body: { question: chartQuestion },
  });

  state.recordedMetricPoints = points.map((point) =>
    point.label === 'Bowl' ? { ...point, value: 0.25 } : point,
  );
  await askReportQuestion(panel, chartQuestion);
  await expect(panel.getByText(/There is not enough verified evidence/)).toBeVisible();
  await expect(panel.getByText('Unknown', { exact: true })).toBeVisible();
  await expect(latestChatTurn(panel).getByText('Matches report', { exact: true })).toHaveCount(0);
  await expect(latestChatTurn(panel).getByText(/Values checked against/)).toHaveCount(0);
  await expect(chart).toHaveCount(1);
});

test('an answer for a different period than the report on screen shows no answer or chart', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  // Deliberately different UTC start and end from the report on screen (Oct 19 07:00 – Oct 20 07:00).
  state.analysisWindow = { start: '2026-11-11T12:00:00Z', end: '2026-11-12T12:00:00Z' };
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await askReportQuestion(panel, chartQuestion);
  await expect(panel.getByRole('heading', { name: 'Different report period' })).toBeVisible();
  await expect(panel.getByText(/Nov 11\s*–\s*12, 2026/)).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toHaveCount(0);
  await expect(panel.locator('.owner-chat__answer').getByText(/open rate/i)).toHaveCount(0);
  await expect(panel.getByText('Matches report', { exact: true })).toHaveCount(0);
  await expect(panel.getByRole('figure')).toHaveCount(0);

  // Only the start differs: still no suggestion.
  state.analysisWindow = { start: '2026-10-19T06:00:00Z', end: '2026-10-20T07:00:00Z' };
  await askReportQuestion(panel);
  await expect(
    latestChatTurn(panel).getByRole('heading', { name: 'Different report period' }),
  ).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toHaveCount(0);

  // The real path: report and analysis each compute a rolling window from their own request time,
  // so an analysis requested 25 seconds later covers a shifted window. Still no suggestion, and
  // the message names both periods with exact times because their dates read the same.
  state.analysisWindow = { start: '2026-10-19T07:00:25Z', end: '2026-10-20T07:00:25Z' };
  await askReportQuestion(panel);
  await expect(
    latestChatTurn(panel).getByRole('heading', { name: 'Different report period' }),
  ).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toHaveCount(0);
  await expect(panel.getByText(/Oct 19, 7:00:25\s*AM UTC/)).toBeVisible();
  await expect(latestChatTurn(panel).getByText(/Oct 19, 7:00:00\s*AM UTC/)).toBeVisible();

  // The same instants written differently (".000Z") count as the same period.
  state.analysisWindow = { start: '2026-10-19T07:00:00.000Z', end: '2026-10-20T07:00:00.000Z' };
  await askReportQuestion(panel);
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
});

test('analysis denial clears the private report and refreshes restaurant access', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await expect(panel).toBeVisible();
  state.analysisStatus = 403;
  state.venues = [];
  await askReportQuestion(panel);
  await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('the panel identifies its matching signed report period', async ({ context, page }) => {
  await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await askReportQuestion(panel);
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
  await expect(panel.getByText(/Dish Performance period:.*Oct 19\s*–\s*20, 2026/)).toBeVisible();
  await expect(panel.getByText(/Answer period:.*Oct 19\s*–\s*20, 2026/)).toBeVisible();
});

test('renewing the same report reference preserves the draft, chart, and pending question', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  const draft = panel.getByRole('textbox', { name: 'Ask a report question' });
  const chart = panel.getByRole('figure', { name: 'Open rate chart' });
  const refresh = page.getByRole('button', { name: 'Refresh report', exact: true });
  await askReportQuestion(panel, chartQuestion);
  await expect(chart).toBeVisible();

  state.reportRevision++;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(chart).toBeVisible();
  await expect(draft).toHaveValue('');

  state.delayAnalysis = true;
  await askReportQuestion(panel);
  await expect.poll(() => state.analyses.length).toBe(2);
  await draft.fill('Unsent follow-up');
  expect(state.analyses[1]?.reference).toBe(reportReference(ownerId, venue.venueId, 1));
  state.reportRevision++;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(panel.getByRole('status')).toHaveText('Checking the report…');
  await expect(draft).toHaveValue('Unsent follow-up');
  state.releaseAnalysis();
  await expect(
    latestChatTurn(panel).getByRole('heading', { name: 'Open rate', exact: true }),
  ).toBeVisible();

  state.delayAnalysis = false;
  await askReportQuestion(panel, chartQuestion);
  await expect(chart).toHaveCount(2);
  expect(state.analyses[2]?.reference).toBe(reportReference(ownerId, venue.venueId, 2));

  state.reportHasReference = false;
  await refresh.click();
  await expect(
    panel.getByText('Reload the report to ask a question about this period.'),
  ).toBeVisible();
  await expect(chart).toHaveCount(0);
  await expect(page.getByRole('table')).toBeVisible();
  await expect(draft).toHaveValue('');
  await expect(draft).toBeEditable();
});

test('the AI draft, answer, and pending question follow the published restaurant across pages', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.published = () => true;
  await signIn(page);
  const navigation = page.getByRole('navigation', { name: 'Workspace' });
  async function open(name: string) {
    const button = navigation.getByRole('button', { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-current', 'page');
  }
  await open('Overview');
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  const draft = panel.getByRole('textbox', { name: 'Ask a report question' });
  const chart = panel.getByRole('figure', { name: 'Open rate chart' });
  await askReportQuestion(panel, chartQuestion);
  await expect(chart).toBeVisible();
  const reportReads = () =>
    state.apiCalls.filter((call) => call.path.endsWith('/analytics/dishes'));
  const reads = reportReads().length;

  for (const name of [
    'Dish performance',
    'AI Insight Report',
    'Menu',
    'Actions',
    'Restaurant Setup',
  ]) {
    await open(name);
    await expect(chart).toBeVisible();
    await expect(draft).toHaveValue('');
  }

  await draft.fill(soupQuestion);
  await open('Dish performance');
  await expect(draft).toHaveValue(soupQuestion);
  state.delayAnalysis = true;
  try {
    await panel.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => state.analyses.length).toBe(2);
    await expect(draft).toHaveValue('');
    await draft.fill('Another unsent question');
    await open('Actions');
    await expect(panel.getByText('Checking the report…')).toBeVisible();
    await expect(draft).toHaveValue('Another unsent question');
    await open('Menu');
    await expect(panel.getByText('Checking the report…')).toBeVisible();
    state.releaseAnalysis();
    await expect(
      latestChatTurn(panel).getByRole('heading', { name: 'Open rate', exact: true }),
    ).toBeVisible();
    await open('Overview');
    await expect(latestChatTurn(panel).getByText('50%', { exact: true })).toBeVisible();
    await expect(chart).toBeVisible();
    await expect(panel.locator('[data-chat-turn]')).toHaveCount(2);
    await expect(draft).toHaveValue('Another unsent question');
    expect(state.analyses).toHaveLength(2);
    expect(reportReads()).toHaveLength(reads);
  } finally {
    state.releaseAnalysis();
  }
});

test('the AI composer answers greetings and keeps a draft while acquiring a signed report', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.reportHasReference = false;
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  const draft = panel.getByRole('textbox', { name: 'Ask a report question' });
  const send = panel.getByRole('button', { name: 'Send question' });
  await expect(
    panel.getByText('Reload the report to ask a question about this period.'),
  ).toBeVisible();
  await expect(draft).toBeEditable();
  await askReportQuestion(panel, 'Hi, PeekaPlate!');
  await expect(panel.getByText(/^Hi! Ask about this report/)).toBeVisible();
  expect(state.analyses).toEqual([]);

  const reads = state.apiCalls.filter(({ path }) => path.endsWith('/analytics/dishes')).length;
  state.reportHasReference = true;
  state.reportRevision++;
  state.delayReport = true;
  const question = `Hi, ${soupQuestion}`;
  await askReportQuestion(panel, question);
  await expect
    .poll(() => state.apiCalls.filter(({ path }) => path.endsWith('/analytics/dishes')).length)
    .toBe(reads + 1);
  await expect(draft).toBeEditable();
  await expect(draft).toHaveValue(question);
  await expect(send).toBeDisabled();
  expect(state.analyses).toEqual([]);
  state.delayReport = false;
  state.releaseReport();
  await expect(send).toBeEnabled();
  await send.click();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
  expect(state.analyses.map(({ reference }) => reference)).toEqual([
    reportReference(ownerId, venue.venueId, 1),
  ]);
});

test('renewing the same report reference clears a previous 409 warning', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  const draft = panel.getByRole('textbox', { name: 'Ask a report question' });
  const refresh = page.getByRole('button', { name: 'Refresh report', exact: true });

  state.analysisStatus = 409;
  await askReportQuestion(panel);
  await expect(panel.getByRole('alert')).toContainText('The report reference expired or changed');
  expect(state.analyses[0]?.reference).toBe(reportReference(ownerId, venue.venueId));

  state.reportRevision++;
  await refresh.click();
  await expect(panel.getByText(/Ask about this report/)).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(draft).toHaveValue(soupQuestion);

  state.analysisStatus = 200;
  await panel.getByRole('button', { name: 'Send question' }).click();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
  expect(state.analyses[1]?.reference).toBe(reportReference(ownerId, venue.venueId, 1));
});

test('weekly dish visits show the separately signed period and reject a count found only in the dashboard report', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  const topDish = [...UNEEZA_REPORT.dishes].sort(
    (a, b) => (b.metrics.active_sessions.value ?? 0) - (a.metrics.active_sessions.value ?? 0),
  )[0]!;
  const dashboardCount = topDish.metrics.active_sessions.value!;
  const weeklyCount = dashboardCount + 1;
  const current = {
    start_time: '2026-10-25T07:00:00.000Z',
    end_time: '2026-10-25T12:00:00.000Z',
  };
  const baseline = { start_time: '2026-10-25T02:00:00.000Z', end_time: current.start_time };
  const weeklyReference = 'signed-current-week-visits';
  const missing = { value: null, status: 'MISSING' } as const;
  const metrics = {
    menu_sessions: { value: 580, status: 'NORMAL' as const },
    dish_opens: { value: 150, status: 'NORMAL' as const },
    avg_interaction_time_seconds: missing,
    portion_previews_shown: missing,
    verified_orders: missing,
  };
  const weeklyReport = OwnerDishReportSchema.parse({
    ...UNEEZA_REPORT,
    venue_id: venue.venueId,
    report_metadata: {
      ...UNEEZA_REPORT.report_metadata,
      calculation_version: OWNER_REPORT_PACIFIC_RANGE_VERSION,
      generated_at: current.end_time,
      date_window: { ...current, duration_hours: 5 },
      freshness: { is_stale: null, last_event_ingested_at: null },
    },
    dishes: UNEEZA_REPORT.dishes.map((dish) =>
      dish.name === topDish.name
        ? {
            ...dish,
            metrics: { ...dish.metrics, active_sessions: { status: 'NORMAL', value: weeklyCount } },
          }
        : dish,
    ),
    summary: {
      periods: { current, baseline },
      current: metrics,
      baseline: metrics,
      daily_opens: {
        current: [{ ...current, opens: metrics.dish_opens }],
        baseline: [{ ...baseline, opens: metrics.dish_opens }],
      },
    },
  });
  let weeklyReads = 0;
  await context.route(`${api}/api/v1/venues/${venue.venueId}/analytics/dishes*`, (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET' || !url.searchParams.has('start_time'))
      return route.fallback();
    expect(url.searchParams.get('start_time')).toBe(current.start_time);
    expect(url.searchParams.get('end_time')).toBe('2026-10-26T07:00:00.000Z');
    expect(url.searchParams.get('time_zone')).toBe(OWNER_REPORT_TIME_ZONE);
    weeklyReads += 1;
    return route.fulfill({
      json: weeklyReport,
      headers: {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Expose-Headers': 'X-Owner-Report-Ref',
        'X-Owner-Report-Ref': weeklyReference,
      },
    });
  });
  state.analysisWindow = { start: current.start_time, end: current.end_time };
  state.weeklyPoints = [{ label: topDish.name, value: weeklyCount }];
  await page.clock.setFixedTime(new Date('2026-10-25T12:01:00.000Z'));
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await expect(panel.getByText(/Ask about this report/)).toBeVisible();
  await askReportQuestion(panel, weeklyQuestion);
  await expect(panel.getByRole('listitem')).toContainText(topDish.name);
  await expect(panel.getByRole('listitem')).toContainText(String(weeklyCount));
  await expect(panel.getByText(/This may cover only part of this week/)).toBeVisible();
  await expect(
    panel.getByText(/Answer period:.*Oct 25, 12:00 AM PDT.*Oct 25, 5:00 AM PDT/),
  ).toBeVisible();
  await expect(panel.getByText(/Dish Performance period: Oct 19.*20/)).toBeVisible();
  expect(weeklyReads).toBe(1);
  expect(state.analyses[0]?.reference).toBe(weeklyReference);
  expect(state.analyses[0]?.body).toEqual({ question: weeklyQuestion });

  state.weeklyPoints = [{ label: topDish.name, value: dashboardCount }];
  await askReportQuestion(panel, weeklyQuestion);
  await expect(
    panel.getByText(
      'There is not enough verified evidence in this report to answer that question.',
    ),
  ).toBeVisible();
  await expect(latestChatTurn(panel).getByRole('listitem')).toHaveCount(0);
  expect(weeklyReads).toBe(2);
  expect(state.analyses[1]?.reference).toBe(weeklyReference);
});

test('a late 409 cannot restore the warning after the same report reference renews', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  const draft = panel.getByRole('textbox', { name: 'Ask a report question' });
  const refresh = page.getByRole('button', { name: 'Refresh report', exact: true });

  state.analysisStatus = 409;
  state.delayAnalysis = true;
  await askReportQuestion(panel);
  await expect.poll(() => state.analyses.length).toBe(1);
  expect(state.analyses[0]?.reference).toBe(reportReference(ownerId, venue.venueId));

  state.reportRevision++;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(panel.getByRole('status')).toHaveText('Checking the report…');
  state.releaseAnalysis();
  await expect(panel.getByText(/Ask about this report/)).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(draft).toHaveValue(soupQuestion);

  state.delayAnalysis = false;
  state.analysisStatus = 200;
  await panel.getByRole('button', { name: 'Send question' }).click();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeVisible();
  expect(state.analyses[1]?.reference).toBe(reportReference(ownerId, venue.venueId, 1));
});

test('refreshing a changed report clears its old chart and sends the replacement reference', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await askReportQuestion(panel, chartQuestion);
  const chart = panel.getByRole('figure', { name: 'Open rate chart' });
  await expect(chart).toBeVisible();

  state.reportRevision++;
  state.analysisWindow = { start: '2026-10-20T07:00:00Z', end: '2026-10-21T07:00:00Z' };
  state.reportWindow = {
    start_time: state.analysisWindow.start,
    end_time: state.analysisWindow.end,
    duration_hours: 24,
  };
  await page.getByRole('button', { name: 'Refresh report', exact: true }).click();
  await expect(panel.getByText(/Dish Performance period:.*Oct 20\s*–\s*21, 2026/)).toBeVisible();
  await expect(chart).toHaveCount(0);
  await expect(panel.getByRole('textbox', { name: 'Ask a report question' })).toHaveValue('');
  state.analysisStatus = 409;
  await askReportQuestion(panel, chartQuestion);
  await expect(panel.getByRole('alert')).toContainText('The report reference expired or changed');
  await panel.getByRole('button', { name: 'Reload report' }).click();

  state.analysisStatus = 200;
  await askReportQuestion(panel, chartQuestion);
  await expect(chart).toBeVisible();
  expect(state.analyses.map(({ reference }) => reference)).toEqual([
    reportReference(ownerId, venue.venueId),
    reportReference(ownerId, venue.venueId, 1),
    reportReference(ownerId, venue.venueId, 1),
  ]);

  state.delayAnalysis = true;
  await askReportQuestion(panel);
  await expect.poll(() => state.analyses.length).toBe(4);
  await expect(panel.getByRole('status')).toHaveText('Checking the report…');
  state.reportRevision++;
  state.reportFirstDishName = 'Updated report dish';
  await page.getByRole('button', { name: 'Refresh report', exact: true }).click();
  await expect(page.getByRole('table').getByText(state.reportFirstDishName)).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'Ask a report question' })).toHaveValue(
    soupQuestion,
  );
  await expect(panel.getByText(/Ask about this report/)).toBeVisible();
  state.releaseAnalysis();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toHaveCount(0);
});

test('a pending analysis cannot restore private output after sign-out and another account signs in', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.delayAnalysis = true;
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  await askReportQuestion(panel);
  await expect(panel.getByRole('status')).toHaveText('Checking the report…');
  await expect.poll(() => state.analyses.length).toBe(1);
  await openAccount(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to PeekaPlate' })).toBeVisible();
  await signIn(page, 'other@example.test');
  await expect(page.locator('.owner-identity__name')).toHaveText(otherVenue.name);
  state.releaseAnalysis();
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect(panel.getByText(/Ask about this report/)).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toHaveCount(0);
  expect(state.analyses.map((call) => call.actor)).toEqual([ownerId]);
});

test('the live owner AI panel stays usable on mobile with accessible controls', async ({
  context,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(context, true);
  state.published = () => true;
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const launcher = page.getByRole('button', { name: 'Ask AI', exact: true });
  await expect(launcher).toBeInViewport();
  await launcher.click();
  const panel = page.getByRole('dialog', { name: 'Ask PeekaPlate AI' });
  await askReportQuestion(panel, chartQuestion);
  await expect(panel.getByRole('heading', { name: 'Open rate', exact: true })).toBeInViewport();
  await expect(panel.getByRole('figure', { name: 'Open rate chart' })).toBeVisible();
  await askReportQuestion(panel, soupQuestion);
  await expect(
    latestChatTurn(panel).getByRole('heading', { name: 'Open rate', exact: true }),
  ).toBeInViewport();
  await expect(panel.locator('[data-chat-turn]')).toHaveCount(2);
  const mobileDraft = panel.getByRole('textbox', { name: 'Ask a report question' });
  await expect(mobileDraft).toBeInViewport();
  await expect(mobileDraft).toHaveValue('');
  await mobileDraft.fill('Mobile unsent draft');
  await page.screenshot({ path: testInfo.outputPath('mobile-live-chat.png') });
  const overflow = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    elements: [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth)
      .map((element) => element.className)
      .slice(0, 12),
  }));
  expect(overflow.width, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewport);
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    [],
  );
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(launcher).toBeFocused();
  await launcher.click();
  await expect(
    latestChatTurn(panel).getByRole('heading', { name: 'Open rate', exact: true }),
  ).toBeInViewport();
  await expect(panel.locator('[data-chat-turn]')).toHaveCount(2);
  await expect(mobileDraft).toHaveValue('Mobile unsent draft');
  await page.setViewportSize({ width: 1171, height: 800 });
  await expect(panel).toBeHidden();
  await expect(page.getByRole('main')).toBeFocused();
  await expect(
    page.getByRole('complementary', { name: 'PeekaPlate AI' }).getByRole('figure', {
      name: 'Open rate chart',
    }),
  ).toBeVisible();
});

test('the live owner AI panel anchors its composer, scrolls long responses, and preserves input on error', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
  const body = panel.locator('.owner-ai__body');
  const composer = panel.locator('.owner-ai__composer');
  const input = panel.getByRole('textbox', { name: 'Ask a report question' });

  // A failed request keeps its transcript and restores the composer for retry.
  state.analysisStatus = 500;
  await askReportQuestion(panel, soupQuestion);
  await expect(panel.getByRole('alert')).toContainText('could not be answered');
  await expect(panel.getByLabel('Your question').first()).toContainText(soupQuestion);
  await expect(input).toHaveValue(soupQuestion);

  // Successful chart response in a short viewport keeps composer anchored without overlap.
  state.analysisStatus = 200;
  await askReportQuestion(panel, chartQuestion);
  await expect(panel.getByRole('figure', { name: 'Open rate chart' })).toBeVisible();

  const bodyBox = await body.boundingBox();
  const composerBox = await composer.boundingBox();
  const inputBox = await input.boundingBox();
  expect(bodyBox).not.toBeNull();
  expect(composerBox).not.toBeNull();
  expect(inputBox).not.toBeNull();
  expect(bodyBox!.y + bodyBox!.height).toBeLessThanOrEqual(composerBox!.y + 1);
  expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(360);

  const metrics = await body.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(metrics.scrollHeight - metrics.clientHeight).toBeGreaterThan(40);

  const requestsBeforeScrollCheck = state.analyses.length;
  state.delayAnalysis = true;
  await askReportQuestion(panel, chartQuestion);
  await expect.poll(() => state.analyses.length).toBe(requestsBeforeScrollCheck + 1);
  await expect(body).toHaveAttribute('data-ai-state', 'loading');
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(40);
  await body.evaluate((el) => el.scrollTo(0, 0));
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
  state.releaseAnalysis();
  await expect(body).toHaveAttribute('data-ai-state', 'result');
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeLessThan(40);

  // Submitting a new question while scrolled up brings the new answer back into view.
  state.delayAnalysis = false;
  await askReportQuestion(panel, chartQuestion);
  await expect(body).toHaveAttribute('data-ai-state', 'result');
  await expect(
    latestChatTurn(panel).getByRole('heading', { name: 'Open rate', exact: true }),
  ).toBeInViewport();

  const requestsBeforeConflict = state.analyses.length;
  state.analysisStatus = 409;
  state.delayAnalysis = true;
  await askReportQuestion(panel, chartQuestion);
  await expect.poll(() => state.analyses.length).toBe(requestsBeforeConflict + 1);
  await expect(body).toHaveAttribute('data-ai-state', 'loading');
  await body.evaluate((el) => el.scrollTo(0, 0));
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
  state.releaseAnalysis();
  await expect(input).toHaveValue(chartQuestion);
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeLessThan(40);
});

test('authored S10 verifies actual saved drafts without publication and preserves command identity after conflict', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 1,
      name: 'Fictional Lentil Soup',
      category: 'Soup',
      description: 'Slow cooked lentil soup with herbs.',
      price_amount: '9.50',
      price_currency: 'CAD',
      ingredients: ['lentils'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: {
        name: 'Fictional Lentil Soup',
        category: 'Soup',
        description: 'Slow cooked lentil soup with herbs.',
        priceAmount: '9.50',
        priceCurrency: 'CAD',
        servingSize: '1 bowl',
        servingCount: 1,
        ingredients: { status: 'confirmed', items: ['lentils'] },
        allergens: { status: 'confirmed', items: [] },
        photoId,
      },
    },
  ];
  const second = structuredClone(state.drafts[venue.venueId]![0]!);
  second.id = crypto.randomUUID();
  second.draft_id = second.id;
  second.name = 'Fictional Salad';
  second.manual_fields!.name = second.name;
  state.drafts[venue.venueId]!.push(second);
  state.verificationStatus = 409;
  await signIn(page, undefined, false);
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Add your menu' })
    .getByRole('button', { name: 'Edit: Add your menu', exact: true })
    .click();
  await expect(page.locator('.review-table')).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(1);

  // The background refresh after a remove no longer locks the list (Adam's slow-delete finding):
  // while it is still running, the next remove and Undo work straight away.
  state.delayJobs = true;
  const jobsReadsBeforeRemoval = state.jobsReads;
  await page.getByRole('button', { name: 'Remove Fictional Salad', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect.poll(() => state.jobsReads).toBeGreaterThan(jobsReadsBeforeRemoval);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(
    page.getByRole('button', { name: 'Remove Fictional Lentil Soup', exact: true }),
  ).toBeEnabled();
  state.delayJobs = false;
  state.releaseJobs();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Dish restored.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Remove Fictional Salad', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Remove Fictional Salad', exact: true }).click();
  await expect
    .poll(
      () => state.drafts[venue.venueId]?.find((draft) => draft.id === second.id)?.removal_version,
    )
    .toBe(3);
  // The fixture records the removal just before it answers; wait for the page to apply the answer.
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  // Remove is sent on click now, so the removed row may still be fading out here.
  await expect(page.locator('.review-row--leaving')).toHaveCount(0);
  await expect(page.getByText('9.50 CAD', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Complete verification', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Saved data changed');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  state.verificationStatus = 200;
  await page.getByRole('button', { name: 'Complete verification', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Menu verified' })).toBeVisible();
  expect(state.verificationCommands).toHaveLength(2);
  expect(new Set(state.verificationCommands).size).toBe(1);
  expect(state.drafts[venue.venueId]?.[0]?.verification_status).toBe('verified');
  expect(state.apiCalls.some((call) => /\/photos\/[^/]+\/approve$/.test(call.path))).toBe(true);
  expect(
    state.apiCalls.some((call) =>
      /publications|\/approvals$|\/drafts\/[^/]+\/approve$/.test(call.path),
    ),
  ).toBe(false);
  await page.getByRole('button', { name: 'Go to dashboard', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Edit: Add your menu', exact: true }).click();
  state.afterVerification = (draft) => {
    draft.removed_at = new Date().toISOString();
    const replacement = structuredClone(draft);
    replacement.id = crypto.randomUUID();
    replacement.draft_id = replacement.id;
    replacement.removed_at = null;
    replacement.verification_status = 'not_verified';
    state.drafts[venue.venueId]!.push(replacement);
    state.afterVerification = null;
  };
  await page.getByRole('button', { name: 'Complete verification', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Saved data changed');
  await expect(page.getByRole('dialog', { name: 'Menu verified' })).toHaveCount(0);
  state.venues = [];
  state.menuStatus = 403;
  await page.getByRole('button', { name: 'Complete verification', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No restaurant access yet' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Menu verified' })).toHaveCount(0);
});

function s10Manual(name: string): DishDraft {
  const id = crypto.randomUUID();
  return {
    id,
    draft_id: id,
    job_id: null,
    origin: 'manual',
    draft_version: 1,
    name,
    category: 'Soup',
    description: 'Synthetic fixture dish.',
    price_amount: '9.50',
    price_currency: 'CAD',
    ingredients: ['lentils'],
    source_text: null,
    review_warnings: [],
    review_status: 'pending',
    verification_status: 'not_verified',
    manual_fields: {
      name,
      category: 'Soup',
      description: 'Synthetic fixture dish.',
      priceAmount: '9.50',
      priceCurrency: 'CAD',
      servingSize: '1 bowl',
      servingCount: 1,
      ingredients: { status: 'confirmed', items: ['lentils'] },
      allergens: { status: 'confirmed', items: [] },
      photoId: null,
    },
  } as DishDraft;
}

test('S10 Remove hides the dish at once, accepts the next Remove and Undo while the server is still answering', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const manual = s10Manual;
  const [soup, salad, bread] = ['Fictional Soup', 'Fictional Salad', 'Fictional Bread'].map(manual);
  state.drafts[venue.venueId] = [soup!, salad!, bread!];
  await signIn(page, undefined, false);
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Add your menu' })
    .getByRole('button', { name: 'Edit: Add your menu', exact: true })
    .click();
  await expect(page.locator('.review-table')).toBeVisible();
  const removeButton = (name: string) =>
    page.getByRole('button', { name: `Remove ${name}`, exact: true });

  // The server holds the first removal; the screen must not wait for it.
  state.delayRemoval = true;
  await removeButton('Fictional Salad').click();
  await expect(removeButton('Fictional Salad')).toHaveCount(0);
  await expect(page.getByText('Dish removed.', { exact: true })).toBeVisible();
  await expect.poll(() => state.removalRequests).toBe(1);
  // A second Remove while the first is still in flight is not silently ignored.
  await removeButton('Fictional Bread').click();
  await expect(removeButton('Fictional Bread')).toHaveCount(0);
  // Undo for the latest removal works before the server has answered.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(removeButton('Fictional Bread')).toBeVisible();
  await expect(page.getByText('Dish restored.', { exact: true })).toBeVisible();

  state.delayRemoval = false;
  state.releaseRemoval();
  // The commands reach the server in order: remove Salad, remove Bread, restore Bread.
  await expect.poll(() => state.removalRequests).toBe(3);
  await expect.poll(() => salad!.removed_at ?? null).not.toBeNull();
  await expect.poll(() => bread!.removal_version).toBe(2);
  expect(bread!.removed_at).toBeNull();
  await expect(removeButton('Fictional Salad')).toHaveCount(0);
  await expect(removeButton('Fictional Bread')).toBeVisible();
  await expect(removeButton('Fictional Soup')).toBeVisible();

  // A refused removal puts the dish back and says why.
  state.removalStatus = 409;
  await removeButton('Fictional Soup').click();
  await expect(page.getByRole('alert')).toContainText('Saved data changed');
  await expect(removeButton('Fictional Soup')).toBeVisible();
  await expect(page.getByText('Dish removed.', { exact: true })).toHaveCount(0);
  expect(soup!.removed_at ?? null).toBeNull();
});

async function openS10(page: Page) {
  await signIn(page, undefined, false);
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Add your menu' })
    .getByRole('button', { name: 'Edit: Add your menu', exact: true })
    .click();
  await expect(page.locator('.review-table')).toBeVisible();
}

test('S10 Remove reaches the server when Save and Exit is clicked during the row fade', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const [soup, salad] = ['Fictional Soup', 'Fictional Salad'].map(s10Manual);
  state.drafts[venue.venueId] = [soup!, salad!];
  await openS10(page);
  await page.getByRole('button', { name: 'Remove Fictional Salad', exact: true }).click();
  // Well inside the 180 ms fade.
  await page.getByRole('button', { name: 'Save and Exit', exact: true }).click();
  await expect.poll(() => state.removalRequests).toBe(1);
  await expect.poll(() => salad!.removed_at ?? null).not.toBeNull();
  expect(soup!.removed_at ?? null).toBeNull();
});

test('S10 Complete verification waits until a held Remove is saved and confirmed', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const [soup, salad] = ['Fictional Soup', 'Fictional Salad'].map(s10Manual);
  // A photo makes these two dishes Ready.
  for (const dish of [soup!, salad!])
    dish.manual_fields = { ...dish.manual_fields!, photoId: crypto.randomUUID() };
  const draft = s10Manual('Fictional Draft');
  draft.price_amount = null;
  draft.manual_fields = { ...draft.manual_fields!, priceAmount: null };
  state.drafts[venue.venueId] = [soup!, salad!, draft];
  await openS10(page);
  const complete = page.getByRole('button', { name: 'Complete verification', exact: true });
  await expect(complete).toHaveCount(0);
  state.delayRemoval = true;
  // Removing the only incomplete dish makes the menu Ready before the server has answered.
  await page.getByRole('button', { name: 'Remove Fictional Draft', exact: true }).click();
  await expect.poll(() => state.removalRequests).toBe(1);
  await expect(complete).toBeVisible();
  await expect(complete).toBeDisabled();
  await complete.click({ force: true });
  expect(state.verificationCommands).toEqual([]);
  state.delayRemoval = false;
  state.releaseRemoval();
  await expect.poll(() => draft.removed_at ?? null).not.toBeNull();
  await expect(complete).toBeEnabled();
  await complete.click();
  await expect(page.getByRole('heading', { name: 'Menu verified' })).toBeVisible();
  expect(state.verificationCommands).toHaveLength(2);
  expect(soup!.verification_status).toBe('verified');
  expect(salad!.verification_status).toBe('verified');
});

test('S10 Undo after a saved Remove whose response was lost restores the dish, and a failed restore keeps Undo', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const [soup, salad] = ['Fictional Soup', 'Fictional Salad'].map(s10Manual);
  state.drafts[venue.venueId] = [soup!, salad!];
  await openS10(page);
  const removeSalad = page.getByRole('button', { name: 'Remove Fictional Salad', exact: true });
  const undo = page.getByRole('button', { name: 'Undo', exact: true });

  // Remove is saved but its response is lost; Undo is queued before that is known.
  state.delayRemoval = true;
  state.loseRemovalResponses = 1;
  await removeSalad.click();
  await expect.poll(() => state.removalRequests).toBe(1);
  await undo.click();
  await expect(removeSalad).toBeVisible();
  state.delayRemoval = false;
  state.releaseRemoval();
  // The restore still runs against the saved removal.
  await expect.poll(() => state.removalRequests).toBe(2);
  await expect.poll(() => salad!.removal_version).toBe(2);
  expect(salad!.removed_at).toBeNull();
  await page.waitForLoadState('networkidle');
  await expect(removeSalad).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  // A restore the server refuses leaves the dish removed with Undo available to try again.
  await removeSalad.click();
  await expect.poll(() => salad!.removed_at ?? null).not.toBeNull();
  state.removalStatus = 500;
  await undo.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(undo).toBeVisible();
  await expect(removeSalad).toHaveCount(0);
  expect(salad!.removed_at).not.toBeNull();
  state.removalStatus = 200;
  await undo.click();
  await expect(removeSalad).toBeVisible();
  await expect.poll(() => salad!.removed_at).toBeNull();
});

// Holds or fails the venue drafts reads (reconciliation and confirmation) that a test selects.
async function controlDraftReads(context: BrowserContext) {
  const held: ((outcome: 'ok' | 'fail') => void)[] = [];
  const control = { hold: false, fail: 0, held: () => held.length, release: held };
  await context.route(
    (url) => url.pathname.endsWith(`/venues/${venue.venueId}/drafts`),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (control.fail > 0) {
        control.fail--;
        return route.abort('failed');
      }
      if (!control.hold) return route.fallback();
      const outcome = await new Promise<'ok' | 'fail'>((resolve) => held.push(resolve));
      return outcome === 'ok' ? route.fallback() : route.abort('failed');
    },
  );
  return control;
}

test('S10 Remove after an Undo whose response and row read were lost still saves the removal', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const [soup, salad] = ['Fictional Soup', 'Fictional Salad'].map(s10Manual);
  state.drafts[venue.venueId] = [soup!, salad!];
  await openS10(page);
  const removeSalad = page.getByRole('button', { name: 'Remove Fictional Salad', exact: true });
  await removeSalad.click();
  await expect.poll(() => salad!.removed_at ?? null).not.toBeNull();
  await page.waitForLoadState('networkidle');
  const reads = await controlDraftReads(context);
  // Undo is saved but its response is lost, and the row read that would reconcile it fails.
  state.delayRemoval = true;
  state.loseRemovalResponses = 1;
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => state.removalRequests).toBe(2);
  await removeSalad.click();
  reads.fail = 1;
  state.delayRemoval = false;
  state.releaseRemoval();
  await expect.poll(() => salad!.removal_version).toBe(2);
  // The final Remove reads a fresh row instead of trusting the old removed one, and saves.
  await expect.poll(() => state.removalRequests).toBe(3);
  await expect.poll(() => salad!.removed_at ?? null).not.toBeNull();
  await page.waitForLoadState('networkidle');
  await expect(removeSalad).toHaveCount(0);
});

test('S10 only the latest successful confirmation read unlocks verification, and a failed one offers a retry', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const [soup, salad, bread] = ['Fictional Soup', 'Fictional Salad', 'Fictional Bread'].map(
    s10Manual,
  );
  for (const dish of [soup!, salad!, bread!])
    dish.manual_fields = { ...dish.manual_fields!, photoId: crypto.randomUUID() };
  const draft = s10Manual('Fictional Draft');
  draft.price_amount = null;
  draft.manual_fields = { ...draft.manual_fields!, priceAmount: null };
  state.drafts[venue.venueId] = [soup!, salad!, bread!, draft];
  await openS10(page);
  const reads = await controlDraftReads(context);
  reads.hold = true;
  const complete = page.getByRole('button', { name: 'Complete verification', exact: true });
  await page.getByRole('button', { name: 'Remove Fictional Draft', exact: true }).click();
  await expect.poll(() => reads.held()).toBe(1);
  // A second Remove drains the queue again: a newer confirmation read starts.
  await page.getByRole('button', { name: 'Remove Fictional Bread', exact: true }).click();
  await expect.poll(() => reads.held()).toBe(2);
  const [older, newer] = reads.release.splice(0);
  // The older read finishing first must not unlock verification.
  older!('ok');
  await page.waitForTimeout(300);
  await expect(complete).toBeDisabled();
  // A failed confirmation keeps it locked and offers a retry.
  newer!('fail');
  const retry = page.getByRole('button', { name: 'Retry confirming dish changes', exact: true });
  await expect(retry).toBeVisible();
  await expect(complete).toBeDisabled();
  reads.hold = false;
  await retry.click();
  await expect(complete).toBeEnabled();
  await expect(retry).toHaveCount(0);
  await complete.click();
  await expect(page.getByRole('heading', { name: 'Menu verified' })).toBeVisible();
  expect(state.verificationCommands).toHaveLength(2);
});

test('S10 a failed Undo for one dish keeps the newer Remove notice of another dish', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const [soup, salad, bread] = ['Fictional Soup', 'Fictional Salad', 'Fictional Bread'].map(
    s10Manual,
  );
  state.drafts[venue.venueId] = [soup!, salad!, bread!];
  await openS10(page);
  const removeButton = (name: string) =>
    page.getByRole('button', { name: `Remove ${name}`, exact: true });
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await removeButton('Fictional Salad').click();
  await expect.poll(() => salad!.removed_at ?? null).not.toBeNull();
  await page.waitForLoadState('networkidle');
  // The Salad restore is held, then fails without being saved.
  let releaseRestore = () => {};
  let restoreHeld = false;
  await context.route(
    (url) => url.pathname.endsWith(`/drafts/${salad!.id}/removal`),
    async (route) => {
      restoreHeld = true;
      await new Promise<void>((resolve) => {
        releaseRestore = resolve;
      });
      await route.abort('failed');
    },
  );
  await undo.click();
  await expect.poll(() => restoreHeld).toBe(true);
  // Remove Bread while the Salad Undo is pending: the notice now belongs to Bread.
  await removeButton('Fictional Bread').click();
  await expect(page.getByText('Dish removed.', { exact: true })).toBeVisible();
  releaseRestore();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect.poll(() => bread!.removed_at ?? null).not.toBeNull();
  await page.waitForLoadState('networkidle');
  // Salad is still removed on the server and hidden again; Undo still restores Bread.
  await expect(removeButton('Fictional Salad')).toHaveCount(0);
  await undo.click();
  await expect(removeButton('Fictional Bread')).toBeVisible();
  await expect.poll(() => bread!.removed_at ?? null).toBeNull();
  expect(salad!.removed_at).not.toBeNull();
});

test('corrected extracted fields survive review return and a full reload', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  const id = crypto.randomUUID();
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: JOB,
      candidate_id: item.candidate.candidate_id,
      origin: 'extracted',
      draft_version: 1,
      name: item.effective.name,
      category: null,
      description: null,
      price_amount: null,
      price_currency: null,
      ingredients: null,
      source_text: 'Synthetic source',
      review_warnings: [],
      review_status: 'pending',
    },
  ];
  await signIn(page, undefined, false);
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Add your menu' })
    .getByRole('button', { name: 'Edit: Add your menu', exact: true })
    .click();
  await page.getByRole('button', { name: 'Review ' + item.effective.name, exact: true }).click();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Corrected fictional soup');
  await addCategory(page, 'Seaweed specials');
  await page.getByRole('textbox', { name: /^Price/ }).fill('7.25');
  await expect(page.getByRole('textbox', { name: /^Price \(CAD\)/ })).toBeVisible();
  await acknowledgeDish(page);
  await completeRequiredDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(page.locator('.review-table')).toContainText('Corrected fictional soup');
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.locator('.mrow:not(.mhead)')).toContainText('Corrected fictional soup');
  await expect(page.locator('.mrow:not(.mhead)')).toContainText('7.25');
  expect(state.drafts[venue.venueId][0].name).not.toBe('Corrected fictional soup');
  expect(state.review.items[0].effective.name).toBe('Corrected fictional soup');
  expect(state.review.items[0].effective.category).toBe('Seaweed specials');
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.getByRole('combobox', { name: 'Category' }).click();
  await expect(page.getByRole('option', { name: 'Seaweed specials', exact: true })).toHaveCount(1);
});

test('an unready or unavailable extraction does not hide other saved work', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  const id = crypto.randomUUID();
  state.jobs[venue.venueId] = [
    {
      id: JOB,
      source_type: 'pdf',
      status: 'incomplete',
      attempt_count: 1,
      max_attempts: 3,
      error_code: null,
      draft_count: 1,
      created_at: '2026-11-15T00:00:00Z',
      started_at: null,
      finished_at: null,
    },
  ];
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: JOB,
      candidate_id: item.candidate.candidate_id,
      origin: 'extracted',
      draft_version: 1,
      name: item.effective.name,
      category: null,
      description: null,
      price_amount: null,
      price_currency: null,
      ingredients: null,
      source_text: 'Synthetic source',
      review_warnings: [],
      review_status: 'pending',
    },
  ];
  await signIn(page);
  await page.getByText('Saved sources (1)', { exact: true }).click();
  await page.getByRole('button', { name: 'Retry source', exact: true }).click();
  await expect(page.getByText('Queued for processing', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View saved dishes', exact: true }).click();
  await page.getByText('Saved sources (1)', { exact: true }).click();
  await expect(page.getByText('PDF source — queued; 1 dishes.')).toBeVisible();
  state.jobs[venue.venueId]![0]!.status = 'running';
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByText('Saved sources (1)', { exact: true }).click();
  await page.getByRole('button', { name: 'Cancel source', exact: true }).click();
  await expect(page.getByText('PDF source — cancelled; 1 dishes.')).toBeVisible();
  state.jobs[venue.venueId]![0]!.status = 'complete';
  state.reviewServiceStatus = 503;
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(
    page.getByText(
      'Some extracted reviews could not be loaded. Other saved dishes remain available. Reload after processing or recovery.',
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Independent manual soup');
  await acknowledgeDish(page);
  await completeRequiredDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  expect(state.drafts[venue.venueId]).toHaveLength(2);
});

test('OCR processing waits for the remaining source files', async ({ context, page }) => {
  const state = await fixture(context);
  await page.clock.install();
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Paste URL', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Menu URL').fill('https://restaurant.example/menu.pdf');
  await page.getByRole('button', { name: 'Import menu', exact: true }).click();
  await expect(page.getByText('Queued for processing', { exact: true })).toBeVisible();
  state.jobs[venue.venueId]![0]!.source_uploaded = false;
  await page.clock.runFor(5000);
  await expect(
    page.getByText('Waiting for the remaining source files', { exact: true }),
  ).toBeVisible();
});

// Adapted from PR #207; current authored S09 fields and acknowledgements remain authoritative.
for (const outcome of ['complete', 'failed', 'incomplete'] as const) {
  test(`OCR ${outcome} with no new dishes is not success from older drafts`, async ({
    context,
    page,
  }) => {
    const state = await fixture(context);
    state.drafts[venue.venueId] = [
      {
        id: crypto.randomUUID(),
        draft_id: crypto.randomUUID(),
        job_id: 'older-job',
        origin: 'extracted',
        draft_version: 1,
        name: 'Older dish',
        category: null,
        description: null,
        price_amount: null,
        price_currency: null,
        ingredients: null,
        source_text: null,
        review_warnings: [],
        review_status: 'pending',
      },
    ];
    await page.clock.install();
    await signIn(page);
    await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
    await page.getByText('Paste URL', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByLabel('Menu URL').fill('https://restaurant.example/menu.pdf');
    await page.getByRole('button', { name: 'Import menu', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Processing your menu' })).toBeVisible();
    const job = state.jobs[venue.venueId]![0]!;
    job.status = outcome;
    job.attempt_count = job.max_attempts;
    job.error_code = outcome === 'complete' ? null : 'extraction_failed';
    await page.clock.runFor(5000);
    await expect(
      page.getByRole('heading', {
        name: outcome === 'complete' ? 'No dishes found' : 'We couldn’t process your menu',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Try another source', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'View saved dishes', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit Older dish', exact: true })).toBeVisible();
    await page.getByText('Saved sources (1)', { exact: true }).click();
    expect(state.apiCalls.some(({ path }) => /retry|approve|publish/.test(path))).toBe(false);
    if (outcome === 'complete') {
      await expect(page.getByRole('button', { name: 'Retry source', exact: true })).toHaveCount(0);
    } else {
      const jobId = job.id;
      await page.getByRole('button', { name: 'Retry source', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Processing your menu' })).toBeVisible();
      expect(state.jobs[venue.venueId]).toHaveLength(1);
      expect(job.id).toBe(jobId);
      expect(job.max_attempts).toBe(6);
      expect(state.apiCalls.filter(({ path }) => path.endsWith('/retry'))).toHaveLength(1);
    }
  });
}

// #378: Cancel confirms the request at once and reports what really happened to the source.
async function openProcessing(context: BrowserContext, page: Page) {
  const state = await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
  await page.getByText('Paste URL', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Menu URL').fill('https://restaurant.example/menu.pdf');
  await page.getByRole('button', { name: 'Import menu', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Processing your menu' })).toBeVisible();
  const job = state.jobs[venue.venueId]![0]!;
  job.status = 'running';
  return { state, job };
}

test('Cancel shows Cancelling at once, ignores repeat clicks and confirms in Menu', async ({
  context,
  page,
}) => {
  const { job } = await openProcessing(context, page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route('**/menus/jobs/*/cancel', async (route) => {
    if (route.request().method() === 'POST') {
      requests++;
      await held;
    }
    await route.fallback();
  });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const cancelling = page.getByRole('button', { name: 'Cancelling…', exact: true });
  await expect(cancelling).toBeDisabled();
  await expect(page.getByRole('status')).toHaveText('Cancelling processing…');
  await cancelling.click({ force: true });
  await expect.poll(() => requests).toBe(1);
  release();
  await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
  await expect(
    page.getByText('Processing cancelled. Previously saved dishes remain available.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(job.status).toBe('cancelled');
  expect(requests).toBe(1);
});

for (const found of [true, false]) {
  test(`Cancel says when processing finished first (${found ? 'partial result with dishes' : 'failed'})`, async ({
    context,
    page,
  }) => {
    const { state, job } = await openProcessing(context, page);
    await page.route('**/menus/jobs/*/cancel', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      // The worker finishes between the last status read and this request.
      job.status = found ? 'incomplete' : 'failed';
      if (found) {
        const item = state.review.items[0]!;
        const id = crypto.randomUUID();
        job.draft_count = 1;
        state.drafts[venue.venueId] = [
          {
            id,
            draft_id: id,
            job_id: job.id,
            candidate_id: item.candidate.candidate_id,
            origin: 'extracted',
            draft_version: 1,
            name: item.effective.name,
            category: null,
            description: null,
            price_amount: null,
            price_currency: null,
            ingredients: null,
            source_text: 'Synthetic source',
            review_warnings: [],
            review_status: 'pending',
          },
        ];
      }
      return route.fulfill({
        status: 409,
        json: { error: 'job_not_cancellable' },
        headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin },
      });
    });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
    await expect(
      page.getByText(
        found
          ? 'Processing finished before it could be cancelled. The dishes it found are saved as drafts for your review.'
          : 'Processing finished before it could be cancelled. No dishes were added.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByText(/Saved data changed|Processing cancelled/)).toHaveCount(0);
    if (found) {
      await page
        .getByRole('button', {
          name: `Edit ${state.review.items[0]!.effective.name}`,
          exact: true,
        })
        .click();
      await expect(page.getByRole('heading', { name: 'Edit dish' })).toBeVisible();
    }
  });
}

test('A cancel request that fails stays on processing and can be tried again', async ({
  context,
  page,
}) => {
  const { job } = await openProcessing(context, page);
  let failNext = true;
  await page.route('**/menus/jobs/*/cancel', async (route) => {
    if (route.request().method() !== 'POST' || !failNext) return route.fallback();
    failNext = false;
    return route.fulfill({
      status: 503,
      json: { error: 'unavailable' },
      headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin },
    });
  });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Processing your menu' })).toBeVisible();
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeEnabled();
  await cancel.click();
  await expect(page.getByText(/^Processing cancelled\./)).toBeVisible();
  expect(job.status).toBe('cancelled');
});

for (const partial of [false, true]) {
  test(`OCR upload opens stored candidates for correction (${partial ? 'partial' : 'complete'})`, async ({
    context,
    page,
  }) => {
    const state = await fixture(context);
    await page.clock.install();
    await signIn(page);
    await page.getByRole('button', { name: 'Add menu sources', exact: true }).click();
    await page.getByText('Upload photos/PDF', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles([
        { name: 'menu.png', mimeType: 'image/png', buffer: Buffer.from('synthetic image one') },
        { name: 'menu-two.png', mimeType: 'image/png', buffer: Buffer.from('synthetic image two') },
      ]);
    await expect
      .poll(() => state.jobs[venue.venueId]?.every((job) => job.source_uploaded))
      .toBe(true);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Processing your menu' })).toBeVisible();
    const jobs = state.jobs[venue.venueId]!;
    const item = state.review.items[0]!;
    item.effective.ingredients = ['Fresh basil', 'Lime zest'];
    state.drafts[venue.venueId] = [
      {
        id: crypto.randomUUID(),
        draft_id: crypto.randomUUID(),
        job_id: jobs[0]!.id,
        candidate_id: item.candidate.candidate_id,
        origin: 'extracted',
        draft_version: 1,
        name: item.effective.name,
        category: item.effective.category ?? null,
        description: item.effective.description ?? null,
        price_amount: item.effective.price_amount ?? null,
        price_currency: item.effective.price_currency ?? null,
        ingredients: item.effective.ingredients ?? null,
        source_text: 'Synthetic source',
        review_warnings: [],
        review_status: 'pending',
      },
    ];
    jobs[0]!.status = 'complete';
    jobs[0]!.draft_count = 1;
    jobs[1]!.status = partial ? 'failed' : 'complete';
    await page.clock.runFor(5000);
    await expect(
      page.getByRole('button', { name: `Review ${item.effective.name}`, exact: true }),
    ).toBeVisible();
    if (partial) await expect(page.getByText(/Some sources could not be read fully/)).toBeVisible();
    await page.getByRole('button', { name: `Review ${item.effective.name}`, exact: true }).click();
    await expect(page.getByRole('textbox', { name: /^Dish name/ })).toHaveValue(
      item.effective.name!,
    );
    const ingredients = page.getByRole('list', { name: 'Ingredients', exact: true });
    await expect(ingredients).toContainText('Fresh basil');
    await expect(ingredients.getByRole('button', { name: 'Remove Fresh basil' })).toBeVisible();
    await ingredients.getByRole('button', { name: 'Remove Lime zest' }).click();
    await expect(ingredients).not.toContainText('Lime zest');
    await page.getByRole('textbox', { name: /^Dish name/ }).fill('Owner corrected synthetic dish');
    await completeRequiredDish(page);
    await expect.poll(() => state.photos.size).toBe(1);
    await expect(
      page.getByRole('button', { name: 'Continue to review', exact: true }),
    ).toBeEnabled();
    await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
    await expect.poll(() => state.correctionIds.length).toBe(1);
    expect(item.effective.name).toBe('Owner corrected synthetic dish');
    await expect(page.locator('.review-table')).toContainText('Owner corrected synthetic dish');
    expect(state.apiCalls.some(({ path }) => /retry|approve|publications/.test(path))).toBe(false);
  });
}

// Part A: S11 stays verification-only; Review and publish prepares the menu (never publishes),
// says when preparation failed, and Prepare again retries it.
test('completing verification does not prepare or approve anything', async ({ context, page }) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 1,
      name: 'Fictional Lentil Soup',
      category: 'Soup',
      description: 'Slow cooked lentil soup with herbs.',
      price_amount: '9.50',
      price_currency: 'CAD',
      ingredients: ['lentils'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: {
        name: 'Fictional Lentil Soup',
        category: 'Soup',
        description: 'Slow cooked lentil soup with herbs.',
        priceAmount: '9.50',
        priceCurrency: 'CAD',
        servingSize: '1 bowl',
        servingCount: 1,
        ingredients: { status: 'confirmed', items: ['lentils'] },
        allergens: { status: 'confirmed', items: [] },
        photoId: crypto.randomUUID(),
      },
    },
  ];
  await signIn(page, undefined, false);
  await page.getByRole('button', { name: 'Edit: Add your menu', exact: true }).click();
  await page.getByRole('button', { name: 'Complete verification', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Menu verified' })).toBeVisible();
  expect(
    state.apiCalls.filter((call) =>
      /prepare|\/drafts\/[^/]+\/approve$|approvals|publications/.test(call.path),
    ),
  ).toEqual([]);
});

test('Review and publish prepares the menu, shows a failure and retries with Prepare again', async ({
  context,
  page,
}) => {
  await fixture(context);
  const state = await preparedPublication(context);
  state.prepareFailure = 'unavailable';
  await signIn(page);
  await page.getByRole('button', { name: 'Review and publish' }).click();
  await expect(page.getByRole('alert')).toContainText('Menu not prepared yet');
  await expect(page.getByRole('alert')).toContainText('prepare again to retry');
  // An earlier prepared menu stays available while preparation is retried.
  await expect(
    page.getByRole('button', { name: 'Preview prepared menu 1', exact: true }),
  ).toBeVisible();
  await expect.poll(() => state.prepares).toBe(1);

  state.prepareFailure = 'menu_not_verified';
  await page.getByRole('button', { name: 'Prepare again' }).click();
  await expect(page.getByRole('alert')).toContainText('need verifying again');
  await expect.poll(() => state.prepares).toBe(2);

  state.prepareFailure = false;
  await page.getByRole('button', { name: 'Prepare again' }).click();
  await expect(page.getByText('Menu not prepared yet')).toHaveCount(0);
  await expect.poll(() => state.prepares).toBe(3);
  // Preparing approved and published nothing: S13 still needs the explicit Publish.
  expect(state.approvals).toEqual([]);
  expect(state.publishes).toEqual([]);
  await expect(page.getByRole('heading', { name: 'Preview your menu', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish Menu', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Preview prepared menu/ })).toHaveCount(0);
  expect(state.publishes).toEqual([]);
});

test('Generate on a saved photo leaves the dish clean and a running 2.5D resumes after reload', async ({
  context,
  page,
}) => {
  // Includes one reload and up to one 5s status poll.
  test.setTimeout(60_000);
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  state.photos.set(photoId, image);
  const fields = {
    name: 'Fictional Barley Stew',
    category: 'Soup',
    description: 'Barley stew with herbs.',
    priceAmount: '9.50',
    priceCurrency: 'CAD',
    servingSize: '1 bowl',
    servingCount: 1,
    ingredients: { status: 'proposed', items: ['barley'] },
    allergens: { status: 'proposed', items: [] },
    photoId,
  };
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: fields.name,
      category: fields.category,
      description: fields.description,
      price_amount: fields.priceAmount,
      price_currency: fields.priceCurrency,
      ingredients: ['barley'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: fields,
    },
  ];
  let phase: 'none' | 'processing' | 'ready' = 'none';
  let generations = 0;
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
    async (route) => {
      const method = route.request().method();
      const path = new URL(route.request().url()).pathname;
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (path.endsWith('/image'))
        return route.fulfill({ body: image, contentType: 'image/webp', headers });
      const identity = { dish_id: id, draft_revision_id: photoId, approved: false };
      if (method === 'POST') {
        generations++;
        phase = 'processing';
        // The server answers 202 while its run continues; the editor follows GET.
        return route.fulfill({
          status: 202,
          json: { portionReview: { status: 'processing', reviewToken: null, ...identity } },
          headers,
        });
      }
      if (phase === 'none')
        return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
      return route.fulfill({
        json: {
          portionReview:
            phase === 'processing'
              ? { status: 'processing', reviewToken: null, ...identity }
              : { status: 'needs_review', reviewToken: 'b'.repeat(64), ...identity },
        },
        headers,
      });
    },
  );
  await signIn(page);
  const edit = page.getByRole('button', { name: 'Edit Fictional Barley Stew', exact: true });
  await edit.click();
  const generate = page.getByRole('button', { name: 'Generate 2.5D preview', exact: true });
  await page.getByRole('checkbox', { name: 'I have the right to use this photo.' }).check();
  await generate.click();
  await expect(page.getByRole('progressbar', { name: '2.5D preview processing' })).toBeVisible();
  await expect(generate).toBeDisabled();
  // C5: generating from the saved photo changed nothing, so Back must not ask to discard.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(edit).toBeVisible();
  expect(dialogs).toEqual([]);

  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await edit.click();
  await expect(page.getByRole('progressbar', { name: '2.5D preview processing' })).toBeVisible();
  await expect(generate).toBeDisabled();
  phase = 'ready';
  await expect(
    page.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Barley Stew' }),
  ).toBeVisible({ timeout: 15_000 });
  expect(generations).toBe(1);
  expect(dialogs).toEqual([]);
});

test('retries automatic three-quarter generation after failure without manual angle controls', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  state.photos.set(photoId, image);
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: 'Fictional Lentil Soup',
      category: 'Soup',
      description: 'Slow cooked lentil soup with herbs.',
      price_amount: '9.50',
      price_currency: 'CAD',
      ingredients: ['lentils'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: {
        name: 'Fictional Lentil Soup',
        category: 'Soup',
        description: 'Slow cooked lentil soup with herbs.',
        priceAmount: '9.50',
        priceCurrency: 'CAD',
        servingSize: '1 bowl',
        servingCount: 1,
        ingredients: { status: 'proposed', items: ['lentils'] },
        allergens: { status: 'proposed', items: ['milk'] },
        photoId,
      },
    },
  ];
  let generations = 0;
  let reads = 0;
  let approved = false;
  let finishFirstGeneration: (() => void) | undefined;
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
    async (route) => {
      const method = route.request().method();
      const path = new URL(route.request().url()).pathname;
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (path.endsWith('/image'))
        return route.fulfill({ body: image, contentType: 'image/webp', headers });
      if (path.endsWith('/approve')) {
        approved = true;
        return route.fulfill({ json: { approved }, headers });
      }
      if (method === 'GET') {
        reads++;
        if (generations === 0)
          return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
      } else {
        generations++;
        expect(new URL(route.request().url()).searchParams.get('angle')).toBeNull();
        if (generations === 1)
          await new Promise<void>((resolve) => {
            finishFirstGeneration = resolve;
          });
      }
      return route.fulfill({
        json: {
          portionReview: {
            reviewToken: 'b'.repeat(64),
            status: generations === 1 ? 'failed' : 'needs_review',
            failureReason: generations === 1 ? 'depth_estimation_unavailable' : undefined,
            dish_id: id,
            draft_revision_id: photoId,
            approved,
          },
        },
        headers,
      });
    },
  );
  await signIn(page);
  await expect.poll(() => reads).toBe(1);
  const edit = page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true });
  await edit.click();
  const rights = page.getByRole('checkbox', { name: 'I have the right to use this photo.' });
  const generateBtn = page.getByRole('button', {
    name: 'Generate 2.5D preview',
    exact: true,
  });
  await expect.poll(() => reads + generations).toBe(2);
  await expect(rights).not.toBeChecked();
  await expect(generateBtn).toBeDisabled();
  const rightsHint = 'Confirm you have the right to use this photo to generate a preview.';
  await expect(page.getByText(rightsHint, { exact: true })).toBeVisible();
  await expect(generateBtn).toHaveAccessibleDescription(rightsHint);
  expect(generations).toBe(0);
  expect(reads).toBe(2);
  await rights.check();
  await expect(generateBtn).toBeEnabled();
  await expect(page.getByText(rightsHint, { exact: true })).toHaveCount(0);
  await expect(generateBtn).toHaveAccessibleDescription('');
  expect(generations).toBe(0);
  // Generation must not save or discard unrelated edits, even when the draft is stale.
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Unsaved fictional soup edit');
  state.conflictSave = true;
  await generateBtn.click();
  await expect.poll(() => Boolean(finishFirstGeneration)).toBe(true);
  await expect(page.getByRole('textbox', { name: /^Dish name/ })).toHaveValue(
    'Unsaved fictional soup edit',
  );
  expect(state.drafts[venue.venueId]?.[0]?.name).toBe('Fictional Lentil Soup');
  await expect(page.getByLabel('Dish photo', { exact: true })).toBeEnabled();
  await expect(generateBtn).toBeDisabled();
  expect(generations).toBe(1);
  await page
    .getByRole('textbox', { name: 'Description', exact: true })
    .fill('Keep my unsaved description');
  finishFirstGeneration!();
  await expect(
    page.getByText(/The reference image was prepared, but we could not estimate its depth/),
  ).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue(
    'Keep my unsaved description',
  );
  await expect(page.getByRole('progressbar', { name: '2.5D preview processing' })).toBeVisible();
  expect(generations).toBe(1);
  await expect(
    page.getByRole('button', { name: 'Use original as three-quarter reference' }),
  ).toHaveCount(0);
  await generateBtn.click();
  await expect(
    page.getByRole('img', {
      name: /Review-only 2.5D preview of (Unsaved fictional soup edit|Fictional Lentil Soup)$/,
    }),
  ).toBeVisible();
  const portionCard = page.getByRole('region', { name: '2.5D preview', exact: true });
  const portionImage = portionCard.getByRole('img', {
    name: /Review-only 2.5D preview of (Unsaved fictional soup edit|Fictional Lentil Soup)$/,
  });
  await expect(portionImage).toBeVisible();
  const imageBounds = await portionImage.boundingBox();
  expect(imageBounds?.height).toBeGreaterThan(0);
  expect(imageBounds?.height).toBeLessThanOrEqual(120);
  expect(generations).toBe(2);
  await page.getByRole('button', { name: 'Approve 2.5D preview', exact: true }).click();
  await expect(portionCard.getByText('Approved for publication review')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect.poll(() => reads).toBe(3);
  await edit.click();
  await expect(rights).not.toBeChecked();
  await expect(portionImage).toBeVisible();
  await expect(portionCard.getByText('Approved for publication review')).toBeVisible();
  expect(reads).toBe(4);
  expect(generations).toBe(2);
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional Lentil Soup updated');
  await expect(
    page.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Lentil Soup updated' }),
  ).toBeVisible();
  expect(generations).toBe(2);
});

test('shows surface_review_required 409 in the 2.5D card without triggering the save-conflict banner (LT-12)', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  state.photos.set(photoId, image);
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: 'Fictional Lentil Soup',
      category: 'Soup',
      description: 'Slow cooked lentil soup with herbs.',
      price_amount: '9.50',
      price_currency: 'CAD',
      ingredients: ['lentils'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: {
        name: 'Fictional Lentil Soup',
        category: 'Soup',
        description: 'Slow cooked lentil soup with herbs.',
        priceAmount: '9.50',
        priceCurrency: 'CAD',
        servingSize: '1 bowl',
        servingCount: 1,
        ingredients: { status: 'proposed', items: ['lentils'] },
        allergens: { status: 'proposed', items: ['milk'] },
        photoId,
      },
    },
  ];
  let approveAttempts = 0;
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
    async (route) => {
      const method = route.request().method();
      const path = new URL(route.request().url()).pathname;
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (path.endsWith('/image'))
        return route.fulfill({ body: image, contentType: 'image/webp', headers });
      if (path.endsWith('/approve')) {
        approveAttempts++;
        return route.fulfill({ status: 409, json: { error: 'surface_review_required' }, headers });
      }
      return route.fulfill({
        json: {
          portionReview: {
            reviewToken: 'b'.repeat(64),
            status: 'needs_review',
            dish_id: id,
            draft_revision_id: photoId,
            approved: false,
          },
        },
        headers,
      });
    },
  );
  await signIn(page);
  await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
  const portionCard = page.getByRole('region', { name: '2.5D preview', exact: true });
  const approveBtn = portionCard.getByRole('button', { name: 'Approve 2.5D preview', exact: true });
  await expect(approveBtn).toBeEnabled();
  await approveBtn.click();
  await expect.poll(() => approveAttempts).toBe(1);
  await expect(portionCard.getByRole('alert')).toContainText(
    'Check the depth surface, then approve.',
  );
  await expect(page.getByRole('alert').filter({ hasText: 'Saved data changed' })).toHaveCount(0);
});

for (const noWebGL of [false, true])
  test(`automatically generates the three-quarter 2.5D reference from one rights-confirmed photo (WebGL unavailable=${noWebGL})`, async ({
    context,
    page,
  }) => {
    if (noWebGL)
      await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
          if (type.startsWith('webgl')) return null;
          return original.apply(this, [type, ...args] as any);
        } as typeof original;
      });
    const state = await fixture(context);
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
      'base64',
    );
    const foreground = readFileSync('tests/fixtures/portion/foreground.png');
    const background = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>',
    );
    const layers = [background, foreground];
    let approvedToken: unknown;
    let generations = 0;
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    await context.route(
      `${api}/venues/${venue.venueId}/drafts/*/photos/*/portion**`,
      async (route) => {
        const method = route.request().method();
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const requestUrl = new URL(route.request().url());
        const parts = requestUrl.pathname.split('/');
        const draftIdx = parts.indexOf('drafts');
        const draftId = draftIdx >= 0 ? parts[draftIdx + 1] : '';
        const photoId = draftIdx >= 0 ? parts[draftIdx + 3] : '';
        const portion = {
          schema_version: 1,
          dish_id: draftId,
          dish_revision_id: photoId,
          width: 64,
          height: 64,
          composition: {
            schema_version: 1,
            source_sha256: 'a'.repeat(64),
            reference_sha256: 'b'.repeat(64),
            normalization: 'generated',
            geometry_is_estimated: true,
          },
          layers: layers.map((bytes, depth) => ({
            url: `https://example.test/layer-${depth}`,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            size_bytes: bytes.length,
            depth,
            ...(depth
              ? {
                  relief: {
                    model: 'depth-anything-v2-small',
                    model_sha256:
                      'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
                    grid_size: 33,
                    samples: Array.from({ length: 1089 }, (_, i) => i % 256),
                  },
                }
              : {}),
          })),
        };
        if (parts.at(-1) === 'approve') {
          approvedToken = route.request().postDataJSON().expectedPortionSha256;
          expect(route.request().postDataJSON().surfaceReviewToken).toBe('b'.repeat(64));
          return route.fulfill({ json: { approved: true }, headers });
        }
        if (requestUrl.searchParams.get('surface') === '1') {
          expect(requestUrl.searchParams.get('review')).toBe('b'.repeat(64));
          return route.fulfill({
            json: {
              portion,
              reviewToken: 'b'.repeat(64),
              layers: layers.map(
                (bytes, index) =>
                  `data:${index ? 'image/webp' : 'image/svg+xml'};base64,${bytes.toString('base64')}`,
              ),
            },
            headers,
          });
        }
        if (parts.at(-1) === 'image') {
          return route.fulfill({ body: image, contentType: 'image/webp', headers });
        }
        if (method === 'GET' && generations === 0)
          return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
        if (method === 'POST') generations++;
        return route.fulfill({
          json: {
            portionReview: {
              reviewToken: 'b'.repeat(64),
              status: 'needs_review',
              portion,
              dish_id: draftId,
              draft_revision_id: photoId,
              approved: false,
            },
          },
          headers,
        });
      },
    );

    let finishUpload: (() => void) | undefined;
    await context.route(
      `${api}/venues/${venue.venueId}/drafts/*/photos?purpose=preview`,
      async (route) => {
        if (route.request().method() === 'POST')
          await new Promise<void>((resolve) => {
            finishUpload = resolve;
          });
        await route.fallback();
      },
    );
    await signIn(page);
    await page.getByRole('button', { name: 'Add dish', exact: true }).click();
    await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional Herb Omelette');
    await addCategory(page, 'Breakfast');
    await page.getByRole('textbox', { name: /^Price/ }).fill('11.50');
    await page.getByRole('spinbutton', { name: 'Serving size (people)', exact: true }).fill('1');
    await page.getByRole('textbox', { name: /^Ingredients/ }).fill('Eggs');
    await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
    await page
      .getByLabel('Dish photo', { exact: true })
      .setInputFiles({ name: 'omelette.png', mimeType: 'image/png', buffer: image });
    await expect(page.getByText('Three-quarter photo (optional)', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Three-quarter photo', { exact: true })).toHaveCount(0);
    await expect(
      page.getByText('My original photo already shows a three-quarter angle.'),
    ).toHaveCount(0);
    const rights = page.getByRole('checkbox', { name: 'I have the right to use this photo.' });
    await expect(rights).not.toBeChecked();
    expect(state.photos.size).toBe(0);
    expect(generations).toBe(0);
    await page.getByRole('checkbox', { name: /I reviewed the text/ }).check();
    await rights.check();
    await expect.poll(() => Boolean(finishUpload)).toBe(true);
    await expect(page.getByRole('progressbar', { name: '2.5D preview processing' })).toBeVisible();
    await expect(page.getByText('Uploading photo', { exact: true })).toBeVisible();
    finishUpload!();

    await expect(
      page.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Herb Omelette' }),
    ).toBeVisible();
    expect(state.photos.size).toBe(1);
    expect(generations).toBe(1);
    expect(state.drafts[venue.venueId]?.length ?? 0).toBe(0);
    await expect(page.getByRole('textbox', { name: /^Dish name/ })).toHaveValue(
      'Fictional Herb Omelette',
    );
    expect(state.verificationCommands).toHaveLength(0);
    const card = page.getByRole('region', { name: '2.5D preview', exact: true });
    const approval = page.getByRole('button', { name: 'Approve 2.5D preview', exact: true });
    if (noWebGL) {
      await expect(card.getByRole('status')).toContainText('Depth preview unavailable');
      await expect(approval).toBeDisabled();
      expect(approvedToken).toBeUndefined();
      return;
    }
    await expect(card.locator('canvas')).toBeVisible();
    await expect(approval).toBeDisabled();
    const before = createHash('sha256')
      .update(await card.locator('canvas').screenshot())
      .digest('hex');
    await card.getByRole('slider', { name: 'Tilt 2.5D review', exact: true }).fill('3');
    await expect
      .poll(async () =>
        createHash('sha256')
          .update(await card.locator('canvas').screenshot())
          .digest('hex'),
      )
      .not.toBe(before);
    expect(approvedToken).toBeUndefined();
    await expect(
      card.getByText(/Continue to review saves this photo and all your dish edits/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
    expect(state.drafts[venue.venueId]?.[0]?.name).toBe('Fictional Herb Omelette');
    await page.reload();
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Fictional Herb Omelette', exact: true }).click();
    await expect(approval).toBeEnabled();
    await approval.click();
    expect(approvedToken).toBe('b'.repeat(64));
    expect(generations).toBe(1);
  });

test('Screen 9 people count stays separate from a saved 28 cm plate and clears confirmation on edits', async ({
  context,
  page,
}, testInfo) => {
  const state = await fixture(context, true);
  const draft = state.drafts[venue.venueId]![0]!;
  const fields = draft.manual_fields as OwnerDishFields;
  const photoId = fields.photoId!;
  fields.servingSize = '1';
  fields.servingCount = 1;
  const original = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 640;
      const drawing = canvas.getContext('2d')!;
      drawing.fillStyle = '#eee9de';
      drawing.fillRect(0, 0, 640, 640);
      drawing.beginPath();
      drawing.arc(320, 320, 256, 0, Math.PI * 2);
      drawing.fillStyle = '#fffdf7';
      drawing.fill();
      drawing.strokeStyle = '#8c8170';
      drawing.lineWidth = 4;
      drawing.stroke();
      drawing.fillStyle = '#5b5143';
      drawing.font = '24px sans-serif';
      drawing.textAlign = 'center';
      drawing.fillText('SYNTHETIC PLATE', 320, 330);
      return canvas.toDataURL('image/png').split(',')[1]!;
    }),
    'base64',
  );
  state.photos.set(photoId, original);
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${draft.id}/photos/${photoId}/portion**`,
    (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers })
        : route.fulfill({
            json: {
              portionReview: {
                reviewToken: 'b'.repeat(64),
                status: 'failed',
                dish_id: draft.id,
                draft_revision_id: photoId,
                approved: false,
              },
            },
            headers,
          }),
  );
  await signIn(page);
  await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
  const people = page.getByRole('spinbutton', { name: 'Serving size (people)', exact: true });
  const plate = page.getByRole('textbox', { name: 'Plate size (cm)', exact: true });
  const confirm = page.getByRole('checkbox', {
    name: 'I measured this plate and matched its boundary to this photo.',
    exact: true,
  });
  await expect(people).toHaveValue('1');
  await expect(page.getByRole('spinbutton', { name: 'People served', exact: true })).toHaveCount(0);
  await expect(plate).toHaveValue('');
  await expect(confirm).toBeDisabled();
  await plate.fill('28');
  await expect(confirm).toBeEnabled();
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await acknowledgeDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  expect(state.drafts[venue.venueId]![0]!.manual_fields).toMatchObject({
    servingSize: '1',
    servingCount: 1,
    portionCalibration: {
      shape: 'round',
      width_mm: 280,
      depth_mm: 280,
      source_sha256: createHash('sha256').update(original).digest('hex'),
      source_width_px: 640,
      source_height_px: 640,
      boundary: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      confirmed: true,
    },
  });

  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
  await expect(people).toHaveValue('1');
  await expect(plate).toHaveValue('28');
  await expect(confirm).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('serving-size-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.screenshot({ path: testInfo.outputPath('serving-size-mobile.png'), fullPage: true });

  await test.step('Reject a fractional people count without saving the draft', async () => {
    const savedVersion = state.drafts[venue.venueId]![0]!.draft_version;
    await people.fill('1.5');
    await acknowledgeDish(page);
    await expect(
      page.getByRole('button', { name: 'Continue to review', exact: true }),
    ).toHaveAttribute('aria-disabled', 'true');
    // Continue is aria-disabled for invalid fields. Enter still exercises form validation;
    // locator.click() would wait for the button to become enabled until the test times out.
    await people.press('Enter');
    await expect(page.getByText('Enter a whole number of people from 1 to 100')).toBeVisible();
    expect(state.drafts[venue.venueId]![0]!.draft_version).toBe(savedVersion);
  });
  await people.fill('2');
  await expect(plate).toHaveValue('28');
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await acknowledgeDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  expect(state.drafts[venue.venueId]![0]!.manual_fields).toMatchObject({
    servingSize: '2',
    servingCount: 2,
    portionCalibration: { width_mm: 280, depth_mm: 280 },
  });
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
  await expect(people).toHaveValue('2');
  await expect(plate).toHaveValue('28');
  await expect(confirm).toBeChecked();
  await plate.fill('30 × 20 cm');
  await expect(confirm).not.toBeChecked();
  await expect(confirm).toBeEnabled();
  await confirm.check();
  const left = page.getByRole('spinbutton', { name: 'Plate boundary left (%)', exact: true });
  await left.fill('95');
  await expect(confirm).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await expect(page.getByText(/Keep the whole boundary inside the photo/)).toBeVisible();
  await left.fill('10');
  await confirm.check();
  await page.getByLabel('Dish photo', { exact: true }).setInputFiles({
    name: 'replacement-synthetic.png',
    mimeType: 'image/png',
    buffer: original,
  });
  await expect(confirm).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await expect(
    page.getByText('Save the new photo before confirming its measurements.'),
  ).toBeVisible();
});

test('a dish approved by an earlier preparation can still be edited (Back/Edit)', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: 'Fictional Lentil Soup',
      category: 'Soup',
      description: 'Slow cooked lentil soup with herbs.',
      price_amount: '9.50',
      price_currency: 'CAD',
      ingredients: ['lentils'],
      source_text: null,
      review_warnings: [],
      review_status: 'accepted',
      verification_status: 'verified',
      manual_fields: {
        name: 'Fictional Lentil Soup',
        category: 'Soup',
        description: 'Slow cooked lentil soup with herbs.',
        priceAmount: '9.50',
        priceCurrency: 'CAD',
        servingSize: '1 bowl',
        servingCount: 1,
        ingredients: { status: 'confirmed', items: ['lentils'] },
        allergens: { status: 'confirmed', items: [] },
        photoId: null,
      },
    },
  ];
  await signIn(page);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const edit = page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true });
  await expect(edit).toBeEnabled();
  await edit.click();
  await expect(page.getByRole('heading', { name: 'Edit dish' })).toBeVisible();
});

test('Overview uses validated KPI cards and clears their values across restaurant and session changes', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.venues = [venue, otherVenue];
  const missing = { value: null, status: 'MISSING' };
  const current = {
    menu_sessions: { value: 31, status: 'NORMAL' },
    dish_opens: { value: 42, status: 'NORMAL' },
    avg_interaction_time_seconds: { value: 0, status: 'VALID_ZERO' },
    portion_previews_shown: missing,
    verified_orders: missing,
  };
  const summary = {
    periods: {
      current: { start_time: '2026-10-19T07:00:00.000Z', end_time: '2026-10-20T07:00:00.000Z' },
      baseline: { start_time: '2026-10-18T07:00:00.000Z', end_time: '2026-10-19T07:00:00.000Z' },
    },
    current,
    baseline: {
      ...current,
      menu_sessions: { value: 20, status: 'NORMAL' },
      avg_interaction_time_seconds: { value: null, status: 'SUPPRESSED' },
    },
  };
  let venueMetric = 31;
  let delayVenue = false;
  let firstRequests = 0;
  const releaseLate = Promise.withResolvers<void>();
  const finishedLate = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const releaseSecond = Promise.withResolvers<void>();
  await context.route(`${api}/api/v1/venues/*/analytics/dishes*`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const id = new URL(route.request().url()).pathname.split('/')[4];
    const reportSummary = {
      ...summary,
      current: { ...current, menu_sessions: { value: venueMetric, status: 'NORMAL' } },
    };
    const late = id === venue.venueId && delayVenue;
    if (id === venue.venueId) firstRequests++;
    if (late) await releaseLate.promise;
    if (id === otherVenue.venueId) {
      secondStarted.resolve();
      await releaseSecond.promise;
    }
    try {
      await route.fulfill({
        json: OwnerDishReportSchema.parse({
          ...UNEEZA_REPORT,
          venue_id: id,
          ...(id === venue.venueId ? { summary: reportSummary } : {}),
        }),
        headers: { 'Access-Control-Allow-Origin': origin },
      });
    } finally {
      if (late) finishedLate.resolve();
    }
  });
  await signIn(page, undefined, false);
  await openAccount(page);
  await page.getByLabel('Restaurant', { exact: true }).selectOption(venue.venueId);
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  const cards = page.locator('.owner-dashboard-content .kpis > .kpi');
  await expect(cards).toHaveCount(5);
  await expect(cards.nth(0).locator('.v')).toHaveText('31');
  await expect(cards.nth(0).locator('.d')).toHaveText('Previous period: 20');
  await expect(cards.nth(1).locator('.v')).toHaveText('42');
  await expect(cards.nth(2).locator('.v')).toHaveText('0s');
  await expect(cards.nth(2).locator('.d')).toHaveText('Previous period: Not enough visits yet');
  await expect(cards.nth(3).locator('.v')).toHaveText('N/A');
  await expect(cards.nth(4).locator('.v')).toHaveText('N/A');
  await expect(page.getByRole('heading', { name: 'How your menu did this period' })).toBeVisible();
  const refresh = page.getByRole('button', { name: 'Refresh report', exact: true });
  await expect(refresh).toBeEnabled();
  venueMetric = 57;
  await refresh.click();
  await expect(cards.nth(0).locator('.v')).toHaveText('57');
  const requestsBeforeDelay = firstRequests;
  venueMetric = 78;
  delayVenue = true;
  try {
    await refresh.click();
    await expect.poll(() => firstRequests).toBe(requestsBeforeDelay + 1);
    await expect(refresh).toBeDisabled();
    await expect(cards.nth(0).locator('.v')).toHaveText('57');
    await openAccount(page);
    await page.getByLabel('Restaurant', { exact: true }).selectOption(otherVenue.venueId);
    await expect(cards).toHaveCount(0);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await secondStarted.promise;
    await expect(cards.nth(0).locator('.v')).toHaveText('N/A');
    releaseSecond.resolve();
    await expect(refresh).toBeEnabled();
    releaseLate.resolve();
    await finishedLate.promise;
    await expect(cards.nth(0).locator('.v')).toHaveText('N/A');
  } finally {
    releaseLate.resolve();
    releaseSecond.resolve();
  }
  await openAccount(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(cards).toHaveCount(0);
});

test('Dish performance downloads the owner CSV with the owner token', async ({ context, page }) => {
  const state = await fixture(context, true);
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  await expect(page.getByRole('table').first()).toBeVisible();
  const button = page.getByRole('button', { name: 'Download CSV', exact: true });
  const download = page.waitForEvent('download');
  await button.click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^owner-report-[0-9a-f-]+-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(state.csvExports).toHaveLength(1);
  expect(state.csvExports[0]).toMatch(/^Bearer /);
  state.reportStatus = 503;
  await button.click();
  await expect(page.getByText('Couldn’t download the CSV. Try again.')).toBeVisible();
  await expect(page.getByRole('table').first()).toBeVisible();
});
for (const width of [1440, 390]) {
  test(`live insight report matches authored cards with synced evidence at ${width}px`, async ({
    context,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1052 });
    const state = await fixture(context, true);
    state.published = () => true;
    const { preparedMenu } = await preparedPublication(context);
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': 'X-Owner-Report-Ref',
      'X-Owner-Report-Ref': 'signed-report-fixture',
    };
    await context.route(`${api}/venues/${venue.venueId}/prepared-menus`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            headers,
            json: {
              menus: [{ ...preparedMenu, publishedRevisionId: preparedMenu.menuRevisionId }],
            },
          })
        : route.fallback(),
    );
    const missing = { value: null, status: 'MISSING' as const };
    const current = {
      start_time: '2026-10-19T07:00:00.000Z',
      end_time: '2026-10-20T07:00:00.000Z',
    };
    const baseline = { start_time: '2026-10-18T07:00:00.000Z', end_time: current.start_time };
    const metrics = {
      menu_sessions: { value: 16, status: 'NORMAL' as const },
      dish_opens: { value: 39, status: 'NORMAL' as const },
      avg_interaction_time_seconds: { value: 19.32, status: 'NORMAL' as const },
      portion_previews_shown: missing,
      verified_orders: missing,
    };
    const report = OwnerDishReportSchema.parse({
      ...UNEEZA_REPORT,
      venue_id: venue.venueId,
      summary: { periods: { current, baseline }, current: metrics, baseline: metrics },
    });
    await context.route(`${api}/api/v1/venues/*/analytics/dishes*`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ headers, json: report })
        : route.fallback(),
    );
    await signIn(page);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(page.getByText(/^Current period:/)).toHaveCount(0);
    await expect(page.getByText(/Today’s visits and dish opens update/)).toHaveCount(0);
    await page.getByRole('button', { name: 'AI Insight Report', exact: true }).click();
    const summary = page.getByRole('region', { name: 'Summary', exact: true });
    await expect(summary).toContainText('16 restaurant visits');
    await expect(summary).toContainText('39 times');
    await expect(
      page.getByRole('heading', { name: 'Dish report from the report API' }),
    ).toHaveCount(0);
    const action = page.getByRole('region', { name: 'Suggested action', exact: true });
    await expect(action.locator('.rpt-rec')).toContainText('Review the menu description for Bowl');
    await expect(action.locator('.rpt-why')).toContainText('Why:');
    await expect(action.getByRole('button', { name: 'Approve', exact: true })).toBeEnabled();
    await expect(page.locator('html')).toHaveJSProperty('scrollWidth', width);
    await page.screenshot({ path: testInfo.outputPath('ai-insight-report.png'), fullPage: true });
  });
}

test('Refresh report recovers an unavailable report and clears values when it becomes unavailable', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.reportStatus = 503;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const refresh = page.getByRole('button', { name: 'Refresh report', exact: true });
  await expect(refresh).toBeEnabled();
  await expect(page.getByText('Reports aren’t available for this restaurant yet.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  state.reportStatus = 200;
  await refresh.click();
  await expect(page.getByRole('table').first()).toBeVisible();

  await page.getByRole('button', { name: 'AI Insight Report', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Menu activity report' })).toBeVisible();
  await expect(page.getByRole('table')).toBeVisible();
  state.reportStatus = 503;
  await refresh.click();
  await expect(page.getByText('Reports aren’t available for this restaurant yet.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(refresh).toBeEnabled();
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
});

for (const withDishVisits of [false, true]) {
  test(`answers a past-week report from signed totals ${withDishVisits ? 'and clipped dish visits' : 'when dish visits are unavailable'}`, async ({
    context,
    page,
  }) => {
    await fixture(context, true);
    const isoDay = (day: number) => `2026-10-${String(day).padStart(2, '0')}T07:00:00.000Z`;
    const current = { start_time: isoDay(18), end_time: isoDay(25) };
    const dishStart = withDishVisits ? '2026-10-21T19:00:00.000Z' : current.start_time;
    const bowl = UNEEZA_REPORT.dishes[0]!;
    const dish = {
      ...bowl,
      metrics: {
        ...bowl.metrics,
        active_sessions: { status: 'NORMAL' as const, value: 3 },
      },
    };
    const baseline = { start_time: isoDay(11), end_time: current.start_time };
    const missing = { status: 'MISSING' as const, value: null };
    const metrics = {
      menu_sessions: { status: 'NORMAL' as const, value: 92 },
      dish_opens: { status: 'NORMAL' as const, value: 293 },
      avg_interaction_time_seconds: missing,
      portion_previews_shown: missing,
      verified_orders: missing,
    };
    const buckets = (first: number) =>
      Array.from({ length: 7 }, (_, offset) => ({
        start_time: isoDay(first + offset),
        end_time: isoDay(first + offset + 1),
        opens: { status: 'NORMAL' as const, value: 1 },
      }));
    const selectedReference = 'signed-selected-range-reference';
    const reference = 'signed-week-reference';
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': 'X-Owner-Report-Range-Max-Days, X-Owner-Report-Ref',
      'X-Owner-Report-Range-Max-Days': '180',
    };
    let weeklyReads = 0;
    await context.route(`${api}/api/v1/venues/*/analytics/dishes*`, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const url = new URL(route.request().url());
      const report = { ...UNEEZA_REPORT, venue_id: url.pathname.split('/')[4] };
      if (!url.searchParams.has('start_time')) return route.fulfill({ headers, json: report });
      expect(url.searchParams.get('start_time')).toBe(current.start_time);
      expect(url.searchParams.get('end_time')).toBe(current.end_time);
      expect(url.searchParams.get('time_zone')).toBe(OWNER_REPORT_TIME_ZONE);
      weeklyReads += 1;
      return route.fulfill({
        headers: {
          ...headers,
          'X-Owner-Report-Ref': weeklyReads === 1 ? selectedReference : reference,
        },
        json: OwnerDishReportSchema.parse({
          ...report,
          dishes: withDishVisits ? [dish] : [],
          report_metadata: {
            ...report.report_metadata,
            calculation_version: OWNER_REPORT_PACIFIC_RANGE_VERSION,
            generated_at: current.end_time,
            date_window: {
              start_time: dishStart,
              end_time: current.end_time,
              duration_hours: withDishVisits ? 84 : 168,
            },
            freshness: { is_stale: null, last_event_ingested_at: null },
            report_status: withDishVisits ? 'NORMAL' : 'EMPTY',
            coverage: {
              total_dishes_monitored: Number(withDishVisits),
              measurable_dishes_count: Number(withDishVisits),
            },
          },
          summary: {
            periods: { current, baseline },
            current: metrics,
            baseline: metrics,
            daily_opens: { current: buckets(18), baseline: buckets(11) },
          },
        }),
      });
    });
    let dishOpens = 293;
    const question = 'give past week’s report of dishes?';
    const dishQuestion = 'How many visits did Bowl have in this report?';
    await context.route(`${api}/api/v1/venues/*/ai/questions`, (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      expect(route.request().headers().accept).toContain(
        'application/vnd.peekaplate.recorded-report+json',
      );
      const requestQuestion = route.request().postDataJSON().question;
      expect([question, dishQuestion]).toContain(requestQuestion);
      expect(route.request().headers()['x-owner-report-ref']).toBe(
        requestQuestion === dishQuestion ? selectedReference : reference,
      );
      const dishWindow = { start: dishStart, end: current.end_time };
      const points = withDishVisits ? [{ label: bowl.name, value: 3 }] : [];
      return route.fulfill({
        headers,
        json: {
          schemaVersion: 'owner-report-question.v1',
          venueId: venue.venueId,
          source: UNEEZA_REPORT.source,
          reportSnapshot: 'a'.repeat(64),
          ...(requestQuestion === dishQuestion
            ? {
                timeWindow: dishWindow,
                status: 'reported_metric',
                metric: 'active_sessions',
                chart: false,
              }
            : {
                timeWindow: { start: current.start_time, end: current.end_time },
                overview: { period: 'current' },
                status: 'reported_week',
                menu_sessions: 92,
                dish_opens: dishOpens,
                ...(withDishVisits && { dishWindow }),
              }),
          points,
        },
      });
    });
    await page.clock.setFixedTime(new Date('2026-10-25T12:01:00.000Z'));
    await signIn(page);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await page.getByRole('button', { name: 'Latest report', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Choose a date range' });
    await picker.getByLabel('Start date').fill('2026-10-18');
    await picker.getByLabel('End date').fill('2026-10-24');
    await picker.getByRole('button', { name: 'Apply', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
    await expect(panel.getByText(/^Chat period:/)).toHaveCount(0);
    await askReportQuestion(panel, question);
    await expect(
      panel.getByRole('heading', { name: 'Recorded restaurant activity' }),
    ).toBeVisible();
    expect(weeklyReads).toBe(2);
    await expect(panel.getByRole('listitem').filter({ hasText: 'Dish opens' })).toContainText(
      '293',
    );
    if (withDishVisits) {
      await expect(panel.getByRole('heading', { name: 'Recorded dish visits' })).toBeVisible();
      await expect(panel.getByRole('listitem').filter({ hasText: bowl.name })).toContainText('3');
      await expect(panel.getByText(/Dish visits period: Oct 21, 12:00 PM PDT/)).toBeVisible();
      await expect(panel.getByRole('button', { name: /Open Dish Performance/ })).toHaveCount(0);
    } else {
      await expect(
        panel.getByText('Dish-level visits are unavailable for these dates.'),
      ).toBeVisible();
    }
    await expect(panel.getByText('Report freshness hasn’t been verified.')).toBeVisible();
    dishOpens = 294;
    await askReportQuestion(panel, question);
    await expect(
      panel.getByText(
        'There is not enough verified evidence in this report to answer that question.',
      ),
    ).toBeVisible();
    if (withDishVisits) {
      await askReportQuestion(panel, dishQuestion);
      await expect(panel.getByRole('heading', { name: 'Visits', exact: true })).toBeVisible();
      await expect(panel.getByText(/Dish activity period: Oct 21, 12:00 PM PDT/)).toBeVisible();
    }
  });
}

test('analytics screens share the confirmed Pacific range and drop a delayed superseded report', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.venues = [venue, otherVenue];
  state.published = () => true;
  const requests: Array<{ start: string | null; end: string | null }> = [];
  const delayed = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const historicalDishName = 'Historical Report Bowl';
  const question = `How many visits did ${historicalDishName} have in this report?`;
  const averageQuestion = 'Which dish has more avg time in the selected report?';
  const latestQuestion = 'How did Bowl perform?';
  const historyQuestion = 'How many openings?';
  const historicalAverage = 0.001;
  const normal = (value: number) => ({ value, status: 'NORMAL' as const });
  const firstDish = UNEEZA_REPORT.dishes[0]!;
  const historicalDish = {
    ...firstDish,
    name: historicalDishName,
    metrics: { ...firstDish.metrics, avg_interaction_time_seconds: normal(historicalAverage) },
  };
  const historicalVisits = historicalDish.metrics.active_sessions.value;
  const historicalReference = 'signed-analytics-range-reference';
  const datedReference = 'signed-analytics-question-date-reference';
  const latestReference = 'signed-analytics-latest-question-reference';
  const historyReference = 'signed-analytics-history-question-reference';
  const historyStart = '2025-10-01T00:00:00.000Z';
  const historyEnd = '2026-10-21T12:00:00.000Z';
  let historyReads = 0;
  const datedQuestion = 'How many openings on 2026-10-20?';
  const normalizedDatedQuestion = 'How many openings';
  const analysisQuestion = 'Give me an analysis report';
  const trendQuestion = 'Give me a line graph of dish openings';
  const followUpTrendQuestion = 'Show dish openings by day';
  let followUpFailuresRemaining = 2;
  const followUpPosts: string[] = [];
  const datedOpens = 7;
  let trendOpens = datedOpens;
  let rejectUndatedQuestion = false;
  let holdLatestAnswer = false;
  const latestAnswerGate = Promise.withResolvers<void>();
  const { preparedMenu } = await preparedPublication(context);
  const publishedMenu = { ...preparedMenu, publishedRevisionId: preparedMenu.menuRevisionId };
  const privatePlan = 'Review the lunch descriptions with our kitchen team.';
  let approvalRequests = 0;
  let savedAction: OwnerInsightAction | undefined;
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Expose-Headers': 'X-Owner-Report-Range-Max-Days, X-Owner-Report-Ref',
    'X-Owner-Report-Range-Max-Days': '180',
  };
  await context.route(`${api}/venues/${venue.venueId}/prepared-menus`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ headers, json: { menus: [publishedMenu] } })
      : route.fallback(),
  );
  await context.route(`${api}/venues/${venue.venueId}/owner-insight-actions*`, async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      return route.fulfill({
        headers,
        json: { schemaVersion: 1, actions: savedAction ? [savedAction] : [] },
      });
    }
    if (request.method() !== 'POST') return route.fallback();
    approvalRequests += 1;
    expect(claims(request.headers().authorization).sub).toBe(ownerId);
    const { commandId, ...action } = CreateOwnerInsightActionRequestSchema.parse(
      request.postDataJSON(),
    );
    expect(action).toMatchObject({
      menuId: publishedMenu.menuId,
      menuRevisionId: publishedMenu.menuRevisionId,
      category: 'description_update',
      note: privatePlan,
    });
    savedAction = {
      ...action,
      note: action.note ?? null,
      actionId: commandId,
      venueId: venue.venueId,
      status: 'planned',
      version: 1,
      createdBy: ownerId,
      updatedBy: ownerId,
      createdAt: '2026-10-28T12:00:00Z',
      updatedAt: '2026-10-28T12:00:00Z',
    };
    await route.fulfill({ status: 201, headers, json: { schemaVersion: 1, action: savedAction } });
  });
  const date = (day: number) => `2026-10-${day}T07:00:00.000Z`;
  const window = (first: number, last: number) => ({
    start_time: date(first),
    end_time: date(last),
  });
  const missing = { value: null, status: 'MISSING' as const };
  const trendDays = [
    { ...window(18, 19), opens: normal(datedOpens) },
    { ...window(19, 20), opens: missing },
    { ...window(20, 21), opens: { value: 0, status: 'VALID_ZERO' as const } },
  ];
  const metrics = (sessions: number, opens = 32) => ({
    menu_sessions: normal(sessions),
    dish_opens: normal(opens),
    avg_interaction_time_seconds: missing,
    portion_previews_shown: missing,
    verified_orders: missing,
  });
  await context.route(`${api}/api/v1/venues/*/analytics/dishes*`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const url = new URL(route.request().url());
    const start = url.searchParams.get('start_time');
    const end = url.searchParams.get('end_time');
    requests.push({ start, end });
    const report = { ...UNEEZA_REPORT, venue_id: url.pathname.split('/')[4] };
    if (url.searchParams.get('history') === 'all') {
      expect(start).toBeNull();
      expect(end).toBeNull();
      historyReads += 1;
      const duration = Date.parse(historyEnd) - Date.parse(historyStart);
      const current = { start_time: historyStart, end_time: historyEnd };
      const baseline = { start_time: historyStart, end_time: historyStart };
      return route.fulfill({
        headers: { ...headers, 'X-Owner-Report-Ref': historyReference },
        json: OwnerDishReportSchema.parse({
          ...report,
          report_metadata: {
            ...report.report_metadata,
            calculation_version: 'owner.lifetime.v1',
            generated_at: historyEnd,
            date_window: { ...current, duration_hours: duration / 3_600_000 },
            freshness: { is_stale: null, last_event_ingested_at: null },
          },
          summary: {
            current: metrics(92, 293),
            baseline: { ...metrics(0), menu_sessions: missing, dish_opens: missing },
            periods: { current, baseline },
          },
        }),
      });
    }
    if (!start)
      return route.fulfill({
        headers: { ...headers, 'X-Owner-Report-Ref': latestReference },
        json: report,
      });
    const first = Number(start.slice(8, 10));
    const trend = first === 18;
    const dated = first === 20 || trend;
    const days = trend ? 3 : dated ? 1 : 2;
    const last = first + days;
    if (dated) {
      expect(report.venue_id).toBe(venue.venueId);
      expect(end).toBe(date(21));
    }
    const wait = first === 24;
    if (wait) await delayed.promise;
    try {
      await route.fulfill({
        headers: wait
          ? headers
          : { ...headers, 'X-Owner-Report-Ref': dated ? datedReference : historicalReference },
        json: OwnerDishReportSchema.parse({
          ...report,
          dishes: [
            historicalDish,
            ...report.dishes.slice(1).map((dish) => ({
              ...dish,
              metrics: { ...dish.metrics, avg_interaction_time_seconds: normal(12) },
            })),
          ],
          report_metadata: {
            ...report.report_metadata,
            calculation_version: OWNER_REPORT_PACIFIC_RANGE_VERSION,
            generated_at: date(last),
            date_window: { ...window(first, last), duration_hours: days * 24 },
            freshness: { last_event_ingested_at: null, is_stale: null },
          },
          summary: {
            periods: { current: window(first, last), baseline: window(first - days, first) },
            current: dated ? metrics(19, datedOpens) : metrics(wait ? 41 : 63),
            baseline: metrics(27),
            daily_opens: {
              current: trend
                ? trendDays
                : Array.from({ length: days }, (_, offset) => ({
                    ...window(first + offset, first + offset + 1),
                    opens: normal(dated ? datedOpens : 16),
                  })),
              baseline: Array.from({ length: days }, (_, offset) => ({
                ...window(first - days + offset, first - days + offset + 1),
                opens: normal(Math.floor(32 / days)),
              })),
            },
          },
        }),
      });
    } finally {
      if (wait) finished.resolve();
    }
  });
  await context.route(`${api}/api/v1/venues/${venue.venueId}/ai/questions`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const prompt = route.request().postDataJSON().question;
    const sentReference = route.request().headers()['x-owner-report-ref'];
    if (
      prompt === latestQuestion ||
      (prompt === historyQuestion && sentReference === historyReference)
    ) {
      const latest = prompt === latestQuestion;
      expect(sentReference).toBe(historyReference);
      if (latest && holdLatestAnswer) await latestAnswerGate.promise;
      const timeWindow = { start: historyStart, end: historyEnd };
      return route.fulfill({
        headers,
        json: {
          schemaVersion: 'owner-report-question.v1',
          venueId: venue.venueId,
          source: UNEEZA_REPORT.source,
          reportSnapshot: 'a'.repeat(64),
          ...(latest
            ? {
                status: 'reported_dishes',
                timeWindow,
                dishIds: [firstDish.dish_id],
              }
            : {
                status: 'reported_metric',
                timeWindow,
                overview: { period: 'current' },
                chart: false,
                metric: 'dish_opens',
                points: [{ label: 'Current period', value: 293 }],
              }),
        },
      });
    }
    if ([analysisQuestion, trendQuestion, followUpTrendQuestion].includes(prompt)) {
      expect(route.request().headers().accept).toContain(
        'application/vnd.peekaplate.dated-analysis+json',
      );
      expect(route.request().headers()['x-owner-report-ref']).toBe(datedReference);
      if (prompt === followUpTrendQuestion) {
        followUpPosts.push(sentReference);
        if (followUpFailuresRemaining > 0) {
          followUpFailuresRemaining--;
          return route.fulfill({ status: 500, headers, json: { error: 'internal_error' } });
        }
      }
      await route.fulfill({
        headers,
        json: {
          schemaVersion: 'owner-report-question.v1',
          venueId: venue.venueId,
          source: UNEEZA_REPORT.source,
          reportSnapshot: 'a'.repeat(64),
          timeWindow: { start: date(prompt === trendQuestion ? 18 : 20), end: date(21) },
          overview: { period: 'current' },
          ...(prompt === analysisQuestion
            ? { status: 'reported_period', metrics: metrics(19, datedOpens) }
            : {
                status: 'reported_trend',
                days:
                  prompt === trendQuestion
                    ? [{ ...trendDays[0], opens: normal(trendOpens) }, ...trendDays.slice(1)]
                    : [{ ...window(20, 21), opens: normal(datedOpens) }],
              }),
        },
      });
      return;
    }
    const dated = prompt === normalizedDatedQuestion;
    expect([question, averageQuestion, normalizedDatedQuestion]).toContain(prompt);
    expect(route.request().headers()['x-owner-report-ref']).toBe(
      dated ? datedReference : historicalReference,
    );
    if (!dated && rejectUndatedQuestion)
      return route.fulfill({
        headers,
        status: 409,
        json: { error: 'report_reference_unavailable' },
      });
    await route.fulfill({
      headers,
      json: {
        schemaVersion: 'owner-report-question.v1',
        venueId: venue.venueId,
        source: UNEEZA_REPORT.source,
        reportSnapshot: 'a'.repeat(64),
        status: 'reported_metric',
        chart: false,
        ...(dated
          ? {
              timeWindow: { start: date(20), end: date(21) },
              overview: { period: 'current' },
              metric: 'dish_opens',
              points: [{ label: 'Current period', value: datedOpens }],
            }
          : {
              timeWindow: { start: date(26), end: date(28) },
              metric:
                prompt === averageQuestion ? 'avg_interaction_time_seconds' : 'active_sessions',
              points: [
                {
                  label: historicalDishName,
                  value: prompt === averageQuestion ? historicalAverage : historicalVisits,
                },
              ],
            }),
      },
    });
  });
  await signIn(page, undefined, false);
  await openAccount(page);
  await page.getByLabel('Restaurant', { exact: true }).selectOption(venue.venueId);
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  const latest = page.getByRole('button', { name: 'Latest report', exact: true });
  await expect(latest).toBeVisible();
  const dialog = page.getByRole('dialog', { name: 'Choose a date range' });
  const card = page.locator('.owner-dashboard-content .kpis > .kpi').first();
  async function choose(first: number) {
    await dialog.getByLabel('Start date').fill(date(first).slice(0, 10));
    await dialog.getByLabel('End date').fill(date(first + 1).slice(0, 10));
  }
  const before = requests.length;
  try {
    await latest.click();
    await choose(24);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(latest).toBeFocused();
    expect(requests).toHaveLength(before);

    await latest.click();
    await choose(24);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => requests.at(-1)).toEqual({ start: date(24), end: date(26) });
    await expect(card.locator('.v')).toHaveText('N/A');
    const firstRange = page.getByRole('button', { name: /Custom.*Oct 24/ });
    await expect(firstRange).toBeFocused();
    await firstRange.click();
    await choose(26);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => requests.at(-1)).toEqual({ start: date(26), end: date(28) });
    await expect(card.locator('.v')).toHaveText('63');
    await expect(card.locator('.d')).toHaveText('Previous period: 27');
    await expect(page.getByText(/Previous period: 2026-10-24.*2026-10-26.*UTC/)).toHaveCount(0);
    const suggestion = page.getByRole('region', { name: 'Suggested action', exact: true });
    const panel = page.getByRole('complementary', { name: 'PeekaPlate AI' });
    await expect(suggestion).toContainText('63');
    await expect(suggestion).toContainText('32');
    await askReportQuestion(panel, 'What is the suggested action based on this report?');
    await expect(panel.getByRole('heading', { name: 'Suggested action' })).toBeVisible();
    await expect(panel).toContainText('63');
    await expect(panel).toContainText('32');
    const approve = suggestion.getByRole('button', { name: 'Approve', exact: true });
    await expect(approve).toBeEnabled();
    expect(approvalRequests).toBe(0);
    await suggestion.getByRole('button', { name: 'Edit wording', exact: true }).click();
    await suggestion.getByRole('textbox', { name: 'Private review wording' }).fill(privatePlan);
    expect(approvalRequests).toBe(0);
    await approve.click();
    await expect(suggestion.getByText('Private review plan saved in Actions.')).toBeVisible();
    expect(approvalRequests).toBe(1);
    const nav = page.getByRole('navigation', { name: 'Workspace' });
    await nav.getByRole('button', { name: 'Actions', exact: true }).click();
    await expect(page.getByRole('main').getByText(privatePlan, { exact: true })).toBeVisible();
    await nav.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(suggestion.getByText('Private review plan saved in Actions.')).toBeVisible();
    expect(approvalRequests).toBe(1);
    await expect(page.getByText('Oct 26', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Oct 27', { exact: true }).first()).toBeVisible();
    delayed.resolve();
    await finished.promise;
    await expect(card.locator('.v')).toHaveText('63');

    const selectedRange = page.getByRole('button', { name: /Custom.*Oct 26/ });
    const readsOnOverview = requests.length;
    await page.getByRole('button', { name: 'Dish performance', exact: true }).first().click();
    await expect(selectedRange).toBeVisible();
    const dishRow = page
      .getByRole('region')
      .getByRole('row')
      .filter({ hasText: historicalDishName });
    await expect(
      dishRow.getByRole('cell', { name: String(historicalVisits), exact: true }),
    ).toBeVisible();
    await expect(panel.getByText(/^Chat period:/)).toHaveCount(0);
    const averageValue = '<0.01 s';
    await expect(dishRow.getByRole('cell', { name: averageValue, exact: true })).toBeVisible();
    const xAxis = page.getByRole('combobox', { name: 'X-axis', exact: true });
    const yAxis = page.getByRole('combobox', { name: 'Y-axis', exact: true });

    await expect(xAxis).toHaveValue('active_sessions');
    await expect(xAxis.locator('option[value="portion_previews_shown"]')).toHaveCount(0);
    await expect(yAxis.locator('option[value="comparisons_started"]')).toHaveCount(0);

    await yAxis.selectOption('avg_interaction_time_seconds');

    const scatter = page.locator('.scatter-svg');
    await expect(scatter).toBeVisible();

    const point = scatter.locator('.scatter-dot').filter({
      has: page.locator('title').filter({ hasText: historicalDishName }),
    });

    await expect(point).toHaveCount(1);
    await expect(point.locator('title')).toContainText(`Avg time ${averageValue}`);

    const position = await point.evaluate((element) => ({
      x: Number(element.getAttribute('cx')),
      y: Number(element.getAttribute('cy')),
    }));

    expect(Number.isFinite(position.x)).toBe(true);
    expect(Number.isFinite(position.y)).toBe(true);
    expect(position.y).toBeLessThan(248);

    await point.click();
    await expect(page.locator('.scatter-detail')).toContainText(historicalDishName);
    await expect(page.locator('.scatter-detail')).toContainText(averageValue);

    await page.getByRole('button', { name: 'View as table', exact: true }).click();

    const timeChart = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: 'Dish performance', exact: true }) });

    await expect(
      timeChart.getByRole('row').filter({ hasText: historicalDishName }).getByRole('cell', {
        name: averageValue,
        exact: true,
      }),
    ).toBeVisible();

    await askReportQuestion(panel, averageQuestion);
    await expect(panel.getByRole('listitem').filter({ hasText: historicalDishName })).toContainText(
      averageValue,
    );
    await page.getByRole('button', { name: 'AI Insight Report', exact: true }).click();
    await expect(selectedRange).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Dish report from the report API' }),
    ).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Summary', exact: true })).toContainText('63');
    await expect(suggestion.locator('.rpt-rec')).not.toBeEmpty();
    await expect(suggestion.locator('.rpt-why')).toContainText('Why:');
    await expect(suggestion).toContainText('63');
    await expect(
      page.getByRole('region', { name: 'Dish numbers' }).getByRole('cell', {
        name: historicalDishName,
        exact: true,
      }),
    ).toBeVisible();
    await expect(panel.getByText(/^Chat period:/)).toHaveCount(0);
    await askReportQuestion(panel, question);
    await expect(
      latestChatTurn(panel).getByRole('listitem').filter({ hasText: historicalDishName }),
    ).toContainText(String(historicalVisits));
    expect(requests).toHaveLength(readsOnOverview);
    await nav.getByRole('button', { name: 'Dish performance', exact: true }).click();
    await askReportQuestion(panel, datedQuestion);
    const datedValue = panel.getByText(String(datedOpens), { exact: true });
    const requestedPeriod = panel.getByText(/Requested report period: Oct 20.*2026/);
    await expect(datedValue).toBeVisible();
    await expect(requestedPeriod).toBeVisible();
    await expect(selectedRange).toBeVisible();
    await expect(panel.getByText(/Chat period: Oct 20/)).toBeVisible();
    expect(requests.slice(readsOnOverview)).toEqual([{ start: date(20), end: date(21) }]);
    await nav.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(datedValue).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Ask a report question' })).toHaveValue('');
    await nav.getByRole('button', { name: 'AI Insight Report', exact: true }).click();
    await expect(datedValue).toBeVisible();
    await expect(
      latestChatTurn(panel).getByText(/Requested report period: Oct 20.*2026/),
    ).toBeVisible();
    await expect(selectedRange).toBeVisible();
    expect(requests).toHaveLength(readsOnOverview + 1);
    await askReportQuestion(panel, latestQuestion);
    await expect(
      latestChatTurn(panel).getByRole('heading', { name: 'Dish activity' }),
    ).toBeVisible();
    await expect(
      latestChatTurn(panel).getByRole('listitem').filter({ hasText: 'Visits' }),
    ).toContainText('150');
    expect(requests.at(-1)).toEqual({ start: null, end: null });
    await expect(selectedRange).toBeVisible();
    rejectUndatedQuestion = true;
    await askReportQuestion(panel, question);
    const expired = panel.getByRole('alert');
    await expect(expired).toContainText('The report reference expired or changed');
    await expect(expired.getByRole('button', { name: 'Reload report' })).toBeInViewport();
    await expect(datedValue).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Ask a report question' })).toHaveValue(
      question,
    );
    rejectUndatedQuestion = false;
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(card.locator('.v')).toHaveText('63');

    await openAccount(page);
    await page.getByLabel('Restaurant', { exact: true }).selectOption(otherVenue.venueId);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(latest).toBeVisible();
    await expect(card.locator('.v')).toHaveText('N/A');
    await expect(datedValue).toHaveCount(0);
    expect(requests.at(-1)).toEqual({ start: null, end: null });

    await openAccount(page);
    await page.getByLabel('Restaurant', { exact: true }).selectOption(venue.venueId);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(card.locator('.v')).toHaveText('63');
    await page.getByRole('button', { name: 'Dish performance', exact: true }).first().click();
    await selectedRange.click();
    await choose(24);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => requests.at(-1)).toEqual({ start: date(24), end: date(26) });
    await expect(firstRange).toBeFocused();
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(card.locator('.v')).toHaveText('41');
    // The Oct 24 response has venue activity and omits X-Owner-Report-Ref.
    await expect(suggestion).toContainText('41');
    await expect(suggestion).toContainText('32');
    await expect(approve).toHaveCount(0);
    await page.getByRole('button', { name: 'AI Insight Report', exact: true }).click();
    await expect(suggestion).toContainText('41');
    await expect(suggestion).toContainText('32');
    await expect(approve).toHaveCount(0);
    expect(approvalRequests).toBe(1);
    await firstRange.click();
    await dialog.getByText('Latest report', { exact: true }).click();
    await expect(dialog.getByRole('radio', { name: 'Latest report', exact: true })).toBeChecked();
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(latest).toBeFocused();
    await expect.poll(() => requests.at(-1)).toEqual({ start: null, end: null });
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(latest).toBeVisible();
    await expect(card.locator('.v')).toHaveText('N/A');

    await page.clock.setFixedTime(new Date('2026-10-21T12:00:00.000Z'));
    await askReportQuestion(panel, historyQuestion);
    await expect(latestChatTurn(panel).getByText('293', { exact: true })).toBeVisible();
    await expect(
      latestChatTurn(panel).getByText(/Retained history period:.*Oct 1.*2025/),
    ).toBeVisible();
    expect(requests.at(-1)).toEqual({ start: null, end: null });
    expect(historyReads).toBe(2);
    await expect(latest).toBeVisible();
    await askReportQuestion(panel, analysisQuestion + ' for yesterday');
    await expect(panel.getByRole('heading', { name: 'Menu activity report' })).toBeVisible();
    await expect(panel.getByRole('listitem').filter({ hasText: 'Dish opens' })).toContainText('7');
    await expect(panel.getByRole('listitem').filter({ hasText: 'Verified orders' })).toContainText(
      'N/A',
    );
    await expect(requestedPeriod).toBeVisible();
    await expect(latest).toBeVisible();
    await nav.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Menu activity report' })).toBeVisible();
    await expect(
      panel.getByRole('button', { name: followUpTrendQuestion + ' on 2026-10-20' }),
    ).toBeVisible();
    const followUpText = 'Show that as a line graph';
    const readsBeforeFollowUp = requests.length;
    await askReportQuestion(panel, followUpText);
    const followUpComposer = panel.getByRole('textbox', { name: 'Ask a report question' });
    for (let retry = 0; retry < 2; retry++) {
      await expect(followUpComposer).toHaveValue(followUpText);
      await followUpComposer.press('Enter');
    }
    await expect(
      latestChatTurn(panel).getByRole('heading', { name: 'Dish openings by San Francisco day' }),
    ).toBeVisible();
    await expect(latestChatTurn(panel).getByText(/One day has a measurable count/)).toBeVisible();
    await expect(
      latestChatTurn(panel).getByText(/Requested report period: Oct 20.*2026/),
    ).toBeVisible();
    expect(requests.slice(readsBeforeFollowUp)).toEqual(
      Array.from({ length: 3 }, () => ({ start: date(20), end: date(21) })),
    );
    expect(followUpPosts).toEqual([datedReference, datedReference, datedReference]);
    await askReportQuestion(panel, trendQuestion + ' for the last 3 days');
    const line = latestChatTurn(panel).getByRole('img', {
      name: 'Daily dish openings. Unavailable days are shown as gaps.',
    });
    await expect(line).toBeVisible();
    await latestChatTurn(panel).getByText('Daily values', { exact: true }).click();
    const dailyValue = (date: string) =>
      latestChatTurn(panel)
        .getByRole('listitem')
        .filter({ hasText: date + ' PT' })
        .locator('strong');
    await expect(dailyValue('2026-10-18')).toHaveText('7');
    await expect(dailyValue('2026-10-19')).toHaveText('N/A');
    await expect(dailyValue('2026-10-20')).toHaveText('0');
    trendOpens += 1;
    await askReportQuestion(panel, trendQuestion + ' for the last 3 days');
    await expect(
      latestChatTurn(panel).getByText(
        'There is not enough verified evidence in this report to answer that question.',
      ),
    ).toBeVisible();
    await expect(latestChatTurn(panel).getByRole('img')).toHaveCount(0);
    await expect(
      panel.getByRole('heading', { name: 'Dish openings by San Francisco day' }),
    ).toHaveCount(2);
    const chatPeriod = panel.getByText(/^Chat period:/);
    const priorPeriod = await chatPeriod.innerText();
    await nav.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(latest).toBeVisible();
    holdLatestAnswer = true;
    await askReportQuestion(panel, latestQuestion);
    await expect.poll(() => requests.at(-1)).toEqual({ start: null, end: null });
    await expect(latestChatTurn(panel).getByRole('status')).toHaveText('Checking the report…');
    const draft = panel.getByRole('textbox', { name: 'Ask a report question' });
    await draft.fill('Draft while changing filters');
    const readsBeforeChangingFilter = requests.length;
    await latest.click();
    await choose(17);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(card.locator('.v')).toHaveText('63');
    await expect(latestChatTurn(panel).getByRole('status')).toHaveText('Checking the report…');
    await expect(chatPeriod).toHaveText(priorPeriod);
    await expect(draft).toHaveValue('Draft while changing filters');
    expect(requests.slice(readsBeforeChangingFilter)).toEqual([{ start: date(17), end: date(19) }]);
    latestAnswerGate.resolve();
    await expect(
      latestChatTurn(panel).getByRole('heading', { name: 'Dish activity' }),
    ).toBeVisible();
    await expect(draft).toHaveValue('Draft while changing filters');
  } finally {
    delayed.resolve();
    latestAnswerGate.resolve();
  }
});

test('Refresh report rejects a wrong-venue response and recovers with the correct venue', async ({
  context,
  page,
}) => {
  await fixture(context, true);
  let reportVenueId = venue.venueId;
  let dishName = 'Initial report bowl';
  await context.route(`${api}/api/v1/venues/${venue.venueId}/analytics/dishes*`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            ...UNEEZA_REPORT,
            venue_id: reportVenueId,
            dishes: UNEEZA_REPORT.dishes.map((dish, index) =>
              index === 0 ? { ...dish, name: dishName } : dish,
            ),
          },
          headers: { 'Access-Control-Allow-Origin': origin },
        })
      : route.fallback(),
  );
  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();
  const table = page.getByRole('table').first();
  const refresh = page.getByRole('button', { name: 'Refresh report', exact: true });
  await expect(table).toContainText('Initial report bowl');

  reportVenueId = otherVenue.venueId;
  dishName = 'Other venue bowl';
  await refresh.click();
  await expect(page.getByText('We couldn’t verify this report, so it isn’t shown.')).toBeVisible();
  await expect(table).toHaveCount(0);
  await expect(page.getByText('Other venue bowl', { exact: true })).toHaveCount(0);
  await expect(refresh).toBeEnabled();

  reportVenueId = venue.venueId;
  dishName = 'Refreshed report bowl';
  await refresh.click();
  await expect(table).toContainText('Refreshed report bowl');
  await expect(table).not.toContainText('Initial report bowl');
});

test('staging creation retries the same command, opens S05 and keeps the next actor isolated', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  state.venues = [];
  const created = {
    ...venue,
    venueId: '44444444-4444-4444-8444-444444444444',
    name: 'Synthetic self-service cafe',
  };
  const requests: Array<{
    commandId: string;
    name: string;
    actor: string | undefined;
    keys: string[];
  }> = [];
  await context.route(`${api}/staff/venues`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    requests.push({
      ...body,
      actor: claims(route.request().headers().authorization).sub,
      keys: Object.keys(body).sort(),
    });
    // Model a committed request whose response was lost; retry must reuse its command.
    state.venues = [created];
    return route.fulfill({
      status: requests.length === 1 ? 500 : 201,
      json: requests.length === 1 ? { error: 'unavailable' } : { venue: created },
      headers: { 'Access-Control-Allow-Origin': origin },
    });
  });
  await signIn(page, undefined, false);
  await page
    .getByRole('button', { name: 'Create test restaurant (Staging testing)', exact: true })
    .click();
  await page.getByLabel('Test restaurant name (Staging testing)').fill(`  ${created.name}  `);
  await page.getByRole('button', { name: 'Create test restaurant', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Retry with the same name');
  await page.getByRole('button', { name: 'Create test restaurant', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Restaurant name', exact: true })).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0]).toMatchObject({
    name: created.name,
    actor: ownerId,
    keys: ['commandId', 'name'],
  });
  expect(state.apiCalls.some((call) => call.path === `/venues/${created.venueId}/profile`)).toBe(
    true,
  );
  expect(state.apiCalls.some((call) => /publications|\/approvals$/.test(call.path))).toBe(false);
  await page.getByLabel('Owner account', { exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await signIn(page, 'other@example.test', false);
  await page.getByLabel('Owner account', { exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Restaurant', exact: true })).toHaveValue(
    otherVenue.venueId,
  );
  await expect(page.getByRole('option', { name: created.name, exact: true })).toHaveCount(0);
});

test('staging quota failure preserves the existing restaurant and unknown access offers no creation', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  let creates = 0;
  await context.route(`${api}/staff/venues`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    creates++;
    return route.fulfill({
      status: 429,
      json: { error: 'restaurant_limit_reached' },
      headers: { 'Access-Control-Allow-Origin': origin },
    });
  });
  await signIn(page, undefined, false);
  await page.getByLabel('Owner account', { exact: true }).click();
  await page
    .getByRole('button', { name: 'Create test restaurant (Staging testing)', exact: true })
    .click();
  await page
    .getByLabel('Test restaurant name (Staging testing)')
    .fill('Another synthetic restaurant');
  await page.getByRole('button', { name: 'Create test restaurant', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('limit has been reached');
  await expect(page.getByRole('combobox', { name: 'Restaurant', exact: true })).toHaveValue(
    venue.venueId,
  );
  expect(creates).toBe(1);
  state.invalidActor = true;
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Restaurant workspace unavailable' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /Create test restaurant/ })).toHaveCount(0);
});

test('a delayed creation response cannot select a restaurant after the actor signs out', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  state.venues = [];
  let started = false;
  let release = () => {};
  await context.route(`${api}/staff/venues`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await new Promise<void>((resolve) => {
      release = resolve;
      started = true;
    });
    await route
      .fulfill({ status: 201, json: { venue }, headers: { 'Access-Control-Allow-Origin': origin } })
      .catch(() => {});
  });
  await signIn(page, undefined, false);
  await page
    .getByRole('button', { name: 'Create test restaurant (Staging testing)', exact: true })
    .click();
  await page
    .getByLabel('Test restaurant name (Staging testing)')
    .fill('Delayed synthetic restaurant');
  await page.getByRole('button', { name: 'Create test restaurant', exact: true }).click();
  await expect.poll(() => started).toBe(true);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await signIn(page, 'other@example.test', false);
  release();
  await page.getByLabel('Owner account', { exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Restaurant', exact: true })).toHaveValue(
    otherVenue.venueId,
  );
  await expect(page.getByRole('option', { name: venue.name, exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Test restaurant name (Staging testing)')).toHaveCount(0);
});

test('removes several dishes in a row without waiting for each refresh', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const base = {
    job_id: null,
    origin: 'manual',
    draft_version: 1,
    category: 'Soup',
    description: 'Synthetic dish.',
    price_amount: '9.50',
    price_currency: 'CAD',
    ingredients: ['lentils'],
    source_text: null,
    review_warnings: [],
    review_status: 'pending',
    verification_status: 'not_verified',
  };
  state.drafts[venue.venueId] = ['Fictional One', 'Fictional Two', 'Fictional Three'].map(
    (name) => {
      const id = crypto.randomUUID();
      return {
        ...base,
        id,
        draft_id: id,
        name,
        manual_fields: {
          name,
          category: 'Soup',
          description: 'Synthetic dish.',
          priceAmount: '9.50',
          priceCurrency: 'CAD',
          servingSize: '1 bowl',
          ingredients: { status: 'confirmed', items: ['lentils'] },
          allergens: { status: 'confirmed', items: [] },
        },
      };
    },
  ) as never;
  await signIn(page, undefined, false);
  await page.getByRole('button', { name: 'Edit: Add your menu', exact: true }).click();
  await expect(page.locator('.review-table')).toBeVisible();
  // Hold every refresh: before, each remove waited for it and the next click was ignored.
  state.delayJobs = true;
  for (const name of ['Fictional One', 'Fictional Two']) {
    await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click();
    await expect(page.getByRole('button', { name: `Remove ${name}`, exact: true })).toHaveCount(0);
  }
  await expect
    .poll(() => state.drafts[venue.venueId]!.filter((draft) => draft.removed_at).length)
    .toBe(2);
  await expect(
    page.getByRole('button', { name: 'Remove Fictional Three', exact: true }),
  ).toBeVisible();
  state.delayJobs = false;
  state.releaseJobs();
});

test('generates 2.5D with proposed allergens and saves reviewed facts only on Continue', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  await context.route(`${api}/venues/${venue.venueId}/drafts/*/photos/*/portion**`, (route) => {
    const method = route.request().method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const parts = new URL(route.request().url()).pathname.split('/');
    if (parts.at(-1) === 'image')
      return route.fulfill({ body: image, contentType: 'image/webp', headers });
    if (method === 'GET')
      return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
    const draftIdx = parts.indexOf('drafts');
    return route.fulfill({
      json: {
        portionReview: {
          reviewToken: 'b'.repeat(64),
          status: 'needs_review',
          dish_id: parts[draftIdx + 1],
          draft_revision_id: parts[draftIdx + 3],
          approved: false,
        },
      },
      headers,
    });
  });

  await signIn(page);
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional Prawn Bowl');
  await addCategory(page, 'Bowls');
  await page.getByRole('textbox', { name: /^Price/ }).fill('14.00');
  await page.getByRole('spinbutton', { name: 'Serving size (people)', exact: true }).fill('1');
  await page.getByRole('textbox', { name: /^Ingredients/ }).fill('Shrimp');
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  const allergens = page.getByRole('list', { name: 'Allergens', exact: true });
  const suggestedShellfish = allergens
    .getByRole('listitem')
    .filter({ hasText: 'crustacean shellfish' });
  await expect(suggestedShellfish).toContainText('Suggested');
  await expect(
    page.getByText('Suggested crustacean shellfish because “Shrimp” may contain it.', {
      exact: false,
    }),
  ).toBeVisible();

  await page
    .getByLabel('Dish photo', { exact: true })
    .setInputFiles({ name: 'prawns.png', mimeType: 'image/png', buffer: image });
  await page.getByRole('checkbox', { name: 'I have the right to use this photo.' }).check();
  const generate = page.getByRole('button', { name: 'Generate 2.5D preview', exact: true });
  const review = page.getByRole('checkbox', { name: /^I reviewed the text/ });
  const saved = () => state.drafts[venue.venueId]?.[0]?.manual_fields;
  await expect(
    page.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Prawn Bowl' }),
  ).toBeVisible();
  await expect(suggestedShellfish).toContainText('Suggested');
  await expect(review).not.toBeChecked();
  expect(saved()).toBeUndefined();
  await review.check();
  await expect(suggestedShellfish).not.toContainText('Suggested');
  await expect(generate).toHaveCount(0);
  const card = page.getByRole('region', { name: '2.5D preview', exact: true });
  await expect(card.getByText('To get a different angle, upload a different photo.')).toBeVisible();
  await card.screenshot({ path: test.info().outputPath('lt-06-preview-card.png') });
  await expect(
    page.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Prawn Bowl' }),
  ).toBeVisible();
  expect(saved()).toBeUndefined();
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
  expect(saved()?.allergens).toEqual({ status: 'confirmed', items: ['crustacean shellfish'] });

  // Reopening retains the confirmed list. S11 verification remains a separate action.
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Fictional Prawn Bowl', exact: true }).click();
  await expect(suggestedShellfish).toBeVisible();
  await expect(suggestedShellfish).not.toContainText('Suggested');

  await page.getByRole('checkbox', { name: 'I have the right to use this photo.' }).check();
  await review.check();
  await expect(suggestedShellfish).not.toContainText('Suggested');
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByText('Draft saved. This has not approved or published your menu.'),
  ).toBeVisible();
  expect(saved()?.allergens).toEqual({ status: 'confirmed', items: ['crustacean shellfish'] });
  expect(state.verificationCommands).toHaveLength(0);
  await page.getByRole('button', { name: 'Complete verification', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Menu verified' })).toBeVisible();
  expect(state.verificationCommands).toHaveLength(1);
});

test('Continue replays a committed private upload after its response is lost', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const photoId = crypto.randomUUID();
  const attempts: { key: string | undefined; purpose: string | null }[] = [];
  await context.route(`${api}/venues/${venue.venueId}/drafts/*/photos**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'POST' || !url.pathname.endsWith('/photos')) return route.fallback();
    const bytes = request.postDataBuffer()!;
    attempts.push({
      key: request.headers()['idempotency-key'],
      purpose: url.searchParams.get('purpose'),
    });
    state.photos.set(photoId, bytes);
    if (attempts.length === 1) return route.abort('failed');
    return route.fulfill({
      status: 201,
      headers: { 'Access-Control-Allow-Origin': origin },
      json: {
        photo: {
          id: photoId,
          draftId: url.pathname.split('/')[4],
          contentType: 'image/png',
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          verificationStatus: 'not_verified',
          storageKey: 'synthetic/private.png',
        },
      },
    });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional retry soup');
  await completeRequiredDish(page);
  await expect(
    page.getByText(
      'We could not upload the photo for 2.5D. Your edits are still here. Try generating again.',
    ),
  ).toBeVisible();
  expect(state.drafts[venue.venueId]?.length ?? 0).toBe(0);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your dishes', exact: true })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  expect(attempts[0]?.purpose).toBe('preview');
  expect(state.photos.size).toBe(1);
  expect(state.drafts[venue.venueId]?.[0]?.manual_fields?.photoId).toBe(photoId);
  expect(state.drafts[venue.venueId]?.[0]?.draft_version).toBe(1);
});

test('ingredient artwork stays out of owner setup and review', async ({ context, page }) => {
  const state = await fixture(context);
  state.jobs[venue.venueId] = [
    {
      id: JOB,
      source_type: 'pdf',
      status: 'complete',
      attempt_count: 1,
      max_attempts: 3,
      error_code: null,
      draft_count: 1,
      created_at: '2026-11-29T00:00:00Z',
      started_at: '2026-11-29T00:00:01Z',
      finished_at: '2026-11-29T00:00:02Z',
    },
  ];
  const artworkRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('/ingredient-icons/'))
      artworkRequests.push(request.method());
  });
  await signIn(page);
  await expect(page.getByRole('region', { name: 'Ingredient illustrations' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reload artwork' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Approve illustration' })).toHaveCount(0);
  expect(artworkRequests).toEqual([]);
});

for (const failure of [409, 503, 'surface'] as const) {
  test(`preview read ${failure} retry preserves unsaved edits without saving or generating`, async ({
    context,
    page,
  }) => {
    const state = await fixture(context);
    const id = crypto.randomUUID();
    const photoId = crypto.randomUUID();
    const image = readFileSync('frontend/diner/src/menu/fixture-assets/portion-demo/dish.webp');
    const background = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="853"><rect width="640" height="853" fill="#eee"/></svg>',
    );
    state.photos.set(photoId, readFileSync('tests/fixtures/portion/foreground.png'));
    state.drafts[venue.venueId] = [
      {
        id,
        draft_id: id,
        job_id: null,
        origin: 'manual',
        draft_version: 2,
        name: 'Fictional Lentil Soup',
        category: 'Soup',
        description: 'Slow cooked lentil soup with herbs.',
        price_amount: '9.50',
        price_currency: 'CAD',
        ingredients: ['lentils'],
        source_text: null,
        review_warnings: [],
        review_status: 'pending',
        verification_status: 'not_verified',
        manual_fields: {
          name: 'Fictional Lentil Soup',
          category: 'Soup',
          description: 'Slow cooked lentil soup with herbs.',
          priceAmount: '9.50',
          priceCurrency: 'CAD',
          servingSize: '1 bowl',
          servingCount: 1,
          ingredients: { status: 'confirmed', items: ['lentils'] },
          allergens: { status: 'confirmed', items: [] },
          photoId,
        },
      },
    ];

    let requests = 0;
    let imageReads = 0;
    let surfaceReads = 0;
    let editorOpened = false;
    let writes = 0;
    let release: (() => void) | undefined;
    const currentReviewToken = 'b'.repeat(64);
    const staleReviewToken = 'c'.repeat(64);
    const layer = (bytes: Buffer, depth: number) => ({
      url: `https://assets.example.test/layer-${depth}`,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size_bytes: bytes.length,
      depth,
    });
    const portion = {
      schema_version: 1,
      dish_id: id,
      dish_revision_id: photoId,
      width: 640,
      height: 853,
      composition: {
        schema_version: 1,
        source_sha256: 'a'.repeat(64),
        reference_sha256: 'b'.repeat(64),
        normalization: 'generated',
        geometry_is_estimated: true,
      },
      layers: [
        layer(background, 0),
        {
          ...layer(image, 1),
          relief: {
            model: 'depth-anything-v2-small',
            model_sha256: 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
            grid_size: 33,
            samples: Array.from({ length: 1089 }, (_, index) => index % 256),
          },
        },
      ],
    };
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    await context.route(
      `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
      async (route) => {
        const method = route.request().method();
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (method !== 'GET') writes++;
        const url = new URL(route.request().url());
        if (url.searchParams.has('surface')) {
          surfaceReads++;
          if (url.searchParams.get('review') === staleReviewToken) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            return route.fulfill({ status: 409, headers, json: { error: 'stale_portion_review' } });
          }
          return route.fulfill({
            headers,
            json: {
              reviewToken: currentReviewToken,
              portion,
              layers: [
                `data:image/svg+xml;base64,${background.toString('base64')}`,
                `data:image/webp;base64,${image.toString('base64')}`,
              ],
            },
          });
        }
        if (url.pathname.endsWith('/image')) {
          if (editorOpened && failure === 503) {
            imageReads++;
            if (imageReads === 1) {
              await new Promise<void>((resolve) => {
                release = resolve;
              });
              return route.fulfill({
                status: 503,
                json: { error: 'unavailable' },
                headers,
              });
            }
          }
          return route.fulfill({ body: image, contentType: 'image/webp', headers });
        }
        if (!editorOpened)
          return route.fulfill({
            headers,
            json: {
              portionReview: {
                reviewToken: currentReviewToken,
                status: 'needs_review',
                dish_id: id,
                draft_revision_id: photoId,
                approved: true,
              },
            },
          });
        requests++;
        if (failure === 409 && requests === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return route.fulfill({
            status: 409,
            json: { error: 'version_conflict' },
            headers,
          });
        }
        return route.fulfill({
          headers,
          json: {
            portionReview: {
              reviewToken:
                failure === 'surface' && requests === 1 ? staleReviewToken : currentReviewToken,
              ...(failure === 'surface' ? { portion } : {}),
              status: 'needs_review',
              dish_id: id,
              draft_revision_id: photoId,
              approved: true,
            },
          },
        });
      },
    );
    await signIn(page);
    await expect(
      page.locator('.mrow').filter({ hasText: 'Fictional Lentil Soup' }).locator('.thumb img'),
    ).toHaveAttribute('src', /^blob:/);
    editorOpened = true;
    await page.getByRole('button', { name: 'Edit Fictional Lentil Soup', exact: true }).click();
    await expect.poll(() => Boolean(release)).toBe(true);
    await page.getByRole('textbox', { name: /^Dish name/ }).fill('My unsaved soup');
    await page
      .getByRole('textbox', { name: 'Description', exact: true })
      .fill('My unsaved description');
    release!();
    const card = page.getByRole('region', { name: '2.5D preview', exact: true });
    await expect(card.getByRole('alert')).toContainText(
      failure === 503 ? 'could not load' : 'saved preview changed',
    );
    await expect(card.getByRole('progressbar')).toHaveCount(0);
    await card.getByRole('button', { name: 'Retry loading preview', exact: true }).click();
    await expect(card.getByText('Approved for publication review')).toBeVisible();
    if (failure === 'surface') {
      await expect(card.getByLabel('Interactive estimated 2.5D surface')).toBeVisible();
      await expect(card.getByRole('slider', { name: 'Tilt 2.5D review' })).toBeVisible();
      expect(surfaceReads).toBe(2);
    }
    await expect(page.getByRole('textbox', { name: /^Dish name/ })).toHaveValue('My unsaved soup');
    await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue(
      'My unsaved description',
    );
    expect(state.drafts[venue.venueId]![0]!.name).toBe('Fictional Lentil Soup');
    expect(state.drafts[venue.venueId]![0]!.draft_version).toBe(2);
    if (failure === 503) {
      expect(imageReads).toBe(2);
    }
    expect(writes).toBe(0);
    expect(requests).toBe(2);
  });
}

test('Suggest allergens scans the description and unsubmitted text without Add', async ({
  context,
  page,
}) => {
  await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  await page.locator('#f-desc').fill('Rice with sesame');
  await page.locator('#f-ing').fill('Shrimp');
  await page.locator('#f-alg').fill('Cheddar cheese');
  await page.getByRole('button', { name: 'Suggest allergens', exact: true }).click();
  const allergens = page.getByRole('list', { name: 'Allergens', exact: true });
  for (const code of ['sesame', 'crustacean shellfish', 'milk']) {
    await expect(allergens.getByRole('listitem').filter({ hasText: code })).toContainText(
      'Suggested',
    );
  }
  await expect(page.locator('#f-ing')).toHaveValue('Shrimp');
  await expect(page.locator('#f-alg')).toHaveValue('Cheddar cheese');
  await expect(page.getByRole('list', { name: 'Ingredients', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Continue to review' })).toBeDisabled();
  await page.getByRole('button', { name: 'Suggest allergens', exact: true }).click();
  await expect(allergens.getByRole('listitem')).toHaveCount(3);
  await page.locator('#f-desc').fill('Rice with lime');
  await expect(allergens).not.toContainText('sesame');
  await expect(allergens).toContainText('crustacean shellfish');
  await expect(allergens).toContainText('milk');
  await page.locator('#f-ing').fill('');
  await page.locator('#f-alg').fill('');
  await page.locator('#f-desc').fill('Dairy-free rice without eggs');
  await page.getByRole('button', { name: 'Suggest allergens', exact: true }).click();
  await expect(allergens).toHaveCount(0);
  await expect(page.getByText(/This does not mean the dish is allergen-free/)).toBeVisible();
});

test('a pending allergen follows its ingredient through Add and Remove', async ({
  context,
  page,
}) => {
  await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  const ingredient = 'Shrimp and gluten-free pasta';
  await page.locator('#f-ing').fill(ingredient);
  await page.getByRole('button', { name: 'Suggest allergens', exact: true }).click();
  const allergens = page.getByRole('list', { name: 'Allergens', exact: true });
  const shellfish = allergens.getByRole('listitem').filter({ hasText: 'crustacean shellfish' });
  await expect(shellfish).toContainText('Suggested');
  await page.locator('#f-ing').press('Enter');
  await expect(shellfish).toContainText('Suggested');
  await page.getByRole('button', { name: `Remove ${ingredient}`, exact: true }).click();
  await expect(allergens).toHaveCount(0);
});

test('Suggest removes replaced pending sources and preserves other support', async ({
  context,
  page,
}) => {
  await fixture(context);
  await signIn(page);
  await page.getByRole('button', { name: 'Add dish', exact: true }).click();
  const suggest = page.getByRole('button', { name: 'Suggest allergens', exact: true });
  const allergens = page.getByRole('list', { name: 'Allergens', exact: true });
  await page.locator('#f-desc').fill('Salmon with vegan mayo');
  await page.locator('#f-ing').fill('Shrimp');
  await page.locator('#f-alg').fill('Cheddar cheese');
  await suggest.click();
  await expect(allergens.getByRole('listitem').filter({ hasText: /^fish/ })).toHaveCount(1);
  await expect(allergens).not.toContainText('egg');
  await page.locator('#f-ing').fill('Rice');
  await expect(allergens).not.toContainText('crustacean shellfish');
  await expect(allergens).toContainText('milk');
  await page.locator('#f-alg').fill('');
  await expect(allergens).not.toContainText('milk');
  await expect(allergens.getByRole('listitem').filter({ hasText: /^fish/ })).toHaveCount(1);
  await page.locator('#f-desc').fill('Porridge with oat milk and butter');
  await suggest.click();
  await expect(allergens).toContainText('milk');
  await page.locator('#f-alg').fill('Butter');
  await suggest.click();
  await page.locator('#f-desc').fill('Porridge with oat milk');
  await expect(allergens.getByRole('listitem').filter({ hasText: 'milk' })).toContainText(
    'Suggested',
  );
  await page.locator('#f-ing').fill('Rice');
  await page.locator('#f-ing').press('Enter');
  await expect(allergens.getByRole('listitem').filter({ hasText: 'milk' })).toContainText(
    'Suggested',
  );
  await page.locator('#f-desc').fill('Porridge with oat milk and butter');
  await page.locator('#f-alg').fill('');
  await expect(allergens).toContainText('milk');
  // Either pending field can support the same proposal.
  await page.locator('#f-ing').fill('Shrimp');
  await page.locator('#f-alg').fill('Shrimp');
  await suggest.click();
  await page.locator('#f-ing').fill('Rice');
  await expect(allergens).toContainText('crustacean shellfish');
  await page.locator('#f-alg').fill('');
  await expect(allergens).not.toContainText('crustacean shellfish');
  // Once reviewed, a declaration is not removed by editing a transient input.
  await page.locator('#f-ing').fill('Shrimp');
  await suggest.click();
  await page.locator('#f-ai').check();
  await page.locator('#f-ing').fill('Rice');
  await expect(allergens).toContainText('crustacean shellfish');
  await expect(allergens).not.toContainText('Suggested');
});

test.describe('Scatter chart touch accessibility', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test('touch taps inspect distinct nearly overlapping dishes', async ({ context, page }) => {
    const state = await fixture(context, true);
    state.published = () => true;

    const report = {
      ...UNEEZA_REPORT,
      venue_id: venue.venueId,
      dishes: UNEEZA_REPORT.dishes.map((dish) =>
        dish.name === 'Salad'
          ? {
              ...dish,
              metrics: {
                ...dish.metrics,
                active_sessions: { status: 'NORMAL', value: 301 },
              },
            }
          : dish,
      ),
    };

    await context.route(`${api}/api/v1/venues/${venue.venueId}/analytics/dishes*`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: report,
            headers: { 'Access-Control-Allow-Origin': origin },
          })
        : route.fallback(),
    );

    await signIn(page);
    await page.getByRole('button', { name: 'Dish performance', exact: true }).click();

    const dots = page.locator('.scatter-dot');
    await expect(dots).toHaveCount(3);

    const soup = dots.filter({ has: page.locator('title', { hasText: 'Soup:' }) });
    const salad = dots.filter({ has: page.locator('title', { hasText: 'Salad:' }) });

    await expect(soup).toHaveCount(1);
    await expect(salad).toHaveCount(1);

    await salad.scrollIntoViewIfNeeded();

    const soupBox = (await soup.boundingBox())!;
    const saladBox = (await salad.boundingBox())!;

    const soupX = soupBox.x + soupBox.width / 2;
    const soupY = soupBox.y + soupBox.height / 2;
    const saladX = saladBox.x + saladBox.width / 2;
    const saladY = saladBox.y + saladBox.height / 2;

    const distance = Math.hypot(soupX - saladX, soupY - saladY);

    expect(distance).toBeGreaterThan(0);
    expect(distance).toBeLessThan(Math.min(soupBox.width, saladBox.width) / 2);

    const detail = page.locator('.scatter-detail');
    const selections = new Set<string>();

    for (let index = 0; index < 4; index++) {
      await salad.tap();
      selections.add(await detail.innerText());
    }

    expect([...selections].some((text) => text.includes('Soup'))).toBe(true);
    expect([...selections].some((text) => text.includes('Salad'))).toBe(true);
  });

  test('first touch selects the intended visibly separate dish', async ({ context, page }) => {
    const state = await fixture(context, true);
    state.published = () => true;

    const report = {
      ...UNEEZA_REPORT,
      venue_id: venue.venueId,
      dishes: UNEEZA_REPORT.dishes.map((dish) =>
        dish.name === 'Salad'
          ? {
              ...dish,
              metrics: {
                ...dish.metrics,
                active_sessions: { status: 'NORMAL', value: 325 },
              },
            }
          : dish,
      ),
    };

    await context.route(`${api}/api/v1/venues/${venue.venueId}/analytics/dishes*`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: report,
            headers: { 'Access-Control-Allow-Origin': origin },
          })
        : route.fallback(),
    );

    await signIn(page);
    await page.getByRole('button', { name: 'Dish performance', exact: true }).click();

    const dots = page.locator('.scatter-dot');
    await expect(dots).toHaveCount(3);

    const soup = dots.filter({ has: page.locator('title', { hasText: 'Soup:' }) });
    const salad = dots.filter({ has: page.locator('title', { hasText: 'Salad:' }) });

    await expect(soup).toHaveCount(1);
    await expect(salad).toHaveCount(1);

    await salad.scrollIntoViewIfNeeded();

    const soupBox = (await soup.boundingBox())!;
    const saladBox = (await salad.boundingBox())!;

    const soupX = soupBox.x + soupBox.width / 2;
    const soupY = soupBox.y + soupBox.height / 2;
    const saladX = saladBox.x + saladBox.width / 2;
    const saladY = saladBox.y + saladBox.height / 2;

    const distance = Math.hypot(soupX - saladX, soupY - saladY);

    expect(distance).toBeGreaterThan((soupBox.width + saladBox.width) / 2);

    const detail = page.locator('.scatter-detail');

    await salad.tap();
    await expect(detail).toContainText('Salad');

    await salad.tap();
    await expect(detail).toContainText('Salad');

    await soup.tap();
    await expect(detail).toContainText('Soup');

    await salad.tap();
    await expect(detail).toContainText('Salad');
  });
});

test('selected scatter metric definitions remain visible in chart and table views', async ({
  context,
  page,
}) => {
  const state = await fixture(context, true);
  state.published = () => true;

  await signIn(page);
  await page.getByRole('button', { name: 'Dish performance', exact: true }).click();

  const card = page.locator('.card').filter({
    has: page.getByRole('heading', { name: 'Dish performance', exact: true }),
  });

  const subtitle = card.locator('.sub');

  await expect(subtitle).toContainText('Sessions with an eligible dish card exposure.');

  await expect(subtitle).toContainText('Share of exposed visits that opened this dish.');

  await page.getByLabel('X-axis', { exact: true }).selectOption('engagement_rate');

  await expect(subtitle).toContainText(
    'Share of eligible opening sessions with at least 10 active seconds or a qualifying comparison.',
  );

  await expect(subtitle).toContainText('Share of exposed visits that opened this dish.');

  await expect(subtitle).not.toContainText('Sessions with an eligible dish card exposure.');

  await card.getByRole('button', { name: 'View as table' }).click();

  await expect(card.getByRole('table')).toBeVisible();

  await expect(subtitle).toContainText(
    'Share of eligible opening sessions with at least 10 active seconds or a qualifying comparison.',
  );

  await expect(subtitle).toContainText('Share of exposed visits that opened this dish.');

  await card.getByRole('button', { name: 'Show chart' }).click();

  await expect(card.locator('.scatter-svg')).toBeVisible();

  await expect(subtitle).toContainText(
    'Share of eligible opening sessions with at least 10 active seconds or a qualifying comparison.',
  );

  await expect(subtitle).toContainText('Share of exposed visits that opened this dish.');
});

test.describe('Scatter chart wide label accessibility', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test('wide glyph dish labels stay within the scatter plot', async ({ context, page }) => {
    const state = await fixture(context, true);
    state.published = () => true;

    const wideName = '\u6599'.repeat(28);

    const report = {
      ...UNEEZA_REPORT,
      venue_id: venue.venueId,
      dishes: UNEEZA_REPORT.dishes.map((dish) =>
        dish.name === 'Soup'
          ? {
              ...dish,
              name: wideName,
              metrics: {
                ...dish.metrics,
                active_sessions: { status: 'NORMAL', value: 250 },
              },
            }
          : dish,
      ),
    };

    await context.route(`${api}/api/v1/venues/${venue.venueId}/analytics/dishes*`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: report,
            headers: { 'Access-Control-Allow-Origin': origin },
          })
        : route.fallback(),
    );

    await signIn(page);
    await page.getByRole('button', { name: 'Dish performance', exact: true }).click();

    const scatter = page.locator('.scatter-svg');
    await expect(scatter).toBeVisible();
    await expect(scatter.locator('.scatter-dot')).toHaveCount(3);

    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const labels = scatter.locator('.scatter-label');
    expect(await labels.count()).toBeGreaterThan(0);

    const bounds = await labels.evaluateAll((elements) =>
      elements.map((element) => {
        const box = (element as SVGGraphicsElement).getBBox();

        return {
          text: element.textContent,
          left: box.x,
          right: box.x + box.width,
          top: box.y,
          bottom: box.y + box.height,
        };
      }),
    );

    for (const label of bounds) {
      expect(label.left, `${label.text}: left boundary`).toBeGreaterThanOrEqual(58);
      expect(label.right, `${label.text}: right boundary`).toBeLessThanOrEqual(320);
      expect(label.top, `${label.text}: top boundary`).toBeGreaterThanOrEqual(24);
      expect(label.bottom, `${label.text}: bottom boundary`).toBeLessThanOrEqual(248);
    }

    const wideDot = scatter.locator('.scatter-dot').filter({
      has: page.locator('title', { hasText: wideName }),
    });

    await expect(wideDot).toHaveCount(1);
    await wideDot.tap();

    await expect(page.locator('.scatter-detail')).toContainText(wideName);

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });

      await expect
        .poll(async () =>
          labels.evaluateAll(
            (elements) =>
              elements.length > 0 &&
              elements.every((element) => {
                const box = (element as SVGGraphicsElement).getBBox();

                return (
                  box.x >= 58 &&
                  box.x + box.width <= 320 &&
                  box.y >= 24 &&
                  box.y + box.height <= 248
                );
              }),
          ),
        )
        .toBe(true);

      await expect(scatter.locator('.scatter-dot')).toHaveCount(3);
    }
  });
});

test('LT-05: background 2.5D generation continues after navigating away and transitions to ready via polling', async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  state.photos.set(photoId, image);
  const fields = {
    name: 'Fictional Saffron Risotto',
    category: 'Mains',
    description: 'Creamy saffron risotto with herbs.',
    priceAmount: '18.00',
    priceCurrency: 'CAD',
    servingSize: '1 plate',
    servingCount: 1,
    ingredients: { status: 'proposed', items: ['rice', 'saffron'] },
    allergens: { status: 'proposed', items: [] },
    photoId,
  };
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: fields.name,
      category: fields.category,
      description: fields.description,
      price_amount: fields.priceAmount,
      price_currency: fields.priceCurrency,
      ingredients: ['rice', 'saffron'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: fields,
    },
  ];
  let phase: 'none' | 'processing' | 'ready' = 'none';
  let generations = 0;
  let pollsAfterGate = 0;
  let allowComplete = false;
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
    async (route) => {
      const method = route.request().method();
      const path = new URL(route.request().url()).pathname;
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (path.endsWith('/image'))
        return route.fulfill({ body: image, contentType: 'image/webp', headers });
      const identity = { dish_id: id, draft_revision_id: photoId, approved: false };
      if (method === 'POST') {
        generations++;
        phase = 'processing';
        return route.fulfill({
          status: 202,
          json: { portionReview: { status: 'processing', reviewToken: null, ...identity } },
          headers,
        });
      }
      if (phase === 'none')
        return route.fulfill({ status: 404, json: { error: 'not_found' }, headers });
      if (allowComplete && phase === 'processing') {
        pollsAfterGate++;
        phase = 'ready';
      }
      return route.fulfill({
        json: {
          portionReview:
            phase === 'processing'
              ? { status: 'processing', reviewToken: null, ...identity }
              : { status: 'needs_review', reviewToken: 'c'.repeat(64), ...identity },
        },
        headers,
      });
    },
  );

  await signIn(page);
  const edit = page.getByRole('button', { name: 'Edit Fictional Saffron Risotto', exact: true });
  await edit.click();
  const generate = page.getByRole('button', { name: 'Generate 2.5D preview', exact: true });
  await page.getByRole('checkbox', { name: 'I have the right to use this photo.' }).check();
  await generate.click();
  await expect(page.getByRole('progressbar', { name: '2.5D preview processing' })).toBeVisible();
  await expect(generate).toBeDisabled();

  // Navigate away from the dish and switch tabs while generation continues in the background.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(edit).toBeVisible();
  await page.getByRole('button', { name: 'Restaurant Setup', exact: true }).click();

  // Return to the dish: initial GET reports processing, then polling transitions to needs_review.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await edit.click();
  await expect(page.getByRole('progressbar', { name: '2.5D preview processing' })).toBeVisible();
  allowComplete = true;
  await expect(
    page.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Saffron Risotto' }),
  ).toBeVisible({ timeout: 15_000 });
  expect(generations).toBe(1);
  expect(pollsAfterGate).toBeGreaterThanOrEqual(1);
});

test('LT-05: reopening a dish with a saved alternate photo and saving text-only edits preserves alternatePhoto even with 404 alternate preview, failed generated history, and legacy localStorage marker', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const altPhotoId = crypto.randomUUID();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  state.photos.set(photoId, image);
  state.photos.set(altPhotoId, image);
  const alternatePhoto = { photoId: altPhotoId, sourcePhotoId: photoId };
  const fields: OwnerDishFields = {
    name: 'Fictional Roasted Carrots',
    category: 'Sides',
    description: 'Glazed carrots with thyme.',
    priceAmount: '11.00',
    priceCurrency: 'USD',
    servingSize: '1',
    servingCount: 1,
    ingredients: { status: 'confirmed', items: ['carrots', 'thyme'] },
    allergens: { status: 'confirmed', items: [] },
    photoId,
    alternatePhoto,
  };
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: fields.name,
      category: fields.category,
      description: fields.description,
      price_amount: fields.priceAmount,
      price_currency: fields.priceCurrency,
      ingredients: ['carrots', 'thyme'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: fields,
    },
  ];
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
    async (route) => {
      const method = route.request().method();
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const url = new URL(route.request().url());
      if (url.searchParams.get('reference') === 'generated') {
        return route.fulfill({
          status: 200,
          headers,
          json: {
            portionReview: {
              status: 'failed',
              failureReason: 'processing_failed',
              dish_id: id,
              draft_revision_id: photoId,
              accepted_at: '2026-12-17T08:00:00.000Z',
              updated_at: '2026-12-17T08:01:00.000Z',
              reviewToken: null,
              approved: false,
            },
          },
        });
      }
      return route.fulfill({ status: 404, headers, json: { error: 'not_found' } });
    },
  );

  // Seed a stale legacy localStorage marker before signing in.
  await page.addInitScript(
    ({ venueId, draftId, sourcePhotoId }) => {
      window.localStorage.setItem(
        `peekaplate:portion-generated:${venueId}:${draftId}:${sourcePhotoId}`,
        '1',
      );
    },
    { venueId: venue.venueId, draftId: id, sourcePhotoId: photoId },
  );

  await signIn(page);
  await page.getByRole('button', { name: 'Edit Fictional Roasted Carrots', exact: true }).click();
  await expect(page.getByRole('region', { name: '2.5D preview', exact: true })).toContainText(
    'Failed',
  );

  // Perform a text-only edit and save the draft.
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional Honey Roasted Carrots');
  await acknowledgeDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Edit Fictional Honey Roasted Carrots', exact: true }),
  ).toBeVisible();

  const savedFields = state.drafts[venue.venueId]![0]!.manual_fields as OwnerDishFields;
  expect(savedFields.name).toBe('Fictional Honey Roasted Carrots');
  expect(savedFields.alternatePhoto).toEqual(alternatePhoto);
});

test('LT-05: explicit switch to a ready generated 2.5D preview clears alternatePhoto on save and enables approval after reopen', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const altPhotoId = crypto.randomUUID();
  const reviewToken = 'b'.repeat(64);
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  state.photos.set(photoId, image);
  state.photos.set(altPhotoId, image);
  const alternatePhoto = { photoId: altPhotoId, sourcePhotoId: photoId };
  const fields: OwnerDishFields = {
    name: 'Fictional Herb Polenta',
    category: 'Sides',
    description: 'Creamy polenta with herbs.',
    priceAmount: '12.00',
    priceCurrency: 'USD',
    servingSize: '1',
    servingCount: 1,
    ingredients: { status: 'confirmed', items: ['polenta', 'herbs'] },
    allergens: { status: 'confirmed', items: [] },
    photoId,
    alternatePhoto,
  };
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: fields.name,
      category: fields.category,
      description: fields.description,
      price_amount: fields.priceAmount,
      price_currency: fields.priceCurrency,
      ingredients: ['polenta', 'herbs'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: fields,
    },
  ];
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  };
  let approved = false;
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
    async (route) => {
      const method = route.request().method();
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/portion/image')) {
        return route.fulfill({ status: 200, headers, contentType: 'image/webp', body: image });
      }
      if (url.pathname.endsWith('/portion/approve') && method === 'POST') {
        approved = true;
        return route.fulfill({ status: 200, headers, json: { approved: true } });
      }
      const currentFields = state.drafts[venue.venueId]![0]!.manual_fields as OwnerDishFields;
      const isGenerated =
        url.searchParams.get('reference') === 'generated' || !currentFields.alternatePhoto;
      if (isGenerated) {
        return route.fulfill({
          status: 200,
          headers,
          json: {
            portionReview: {
              status: 'needs_review',
              dish_id: id,
              draft_revision_id: photoId,
              accepted_at: '2026-12-17T09:05:00.000Z',
              updated_at: '2026-12-17T09:06:00.000Z',
              reviewToken,
              approved,
            },
          },
        });
      }
      return route.fulfill({ status: 404, headers, json: { error: 'not_found' } });
    },
  );

  await signIn(page);
  await page.getByRole('button', { name: 'Edit Fictional Herb Polenta', exact: true }).click();
  const card = page.getByRole('region', { name: '2.5D preview', exact: true });
  await expect(
    card.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Herb Polenta' }),
  ).toBeVisible();
  const switchButton = card.getByRole('button', {
    name: 'Use generated 2.5D preview',
    exact: true,
  });
  const approveButton = card.getByRole('button', { name: 'Approve 2.5D preview', exact: true });
  await expect(switchButton).toBeVisible();
  await expect(approveButton).toBeDisabled();

  // Explicit owner click clears alternatePhoto on the draft form, then saving persists null.
  await switchButton.click();
  await expect(switchButton).toHaveCount(0);
  await expect(approveButton).toBeDisabled();
  await acknowledgeDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Edit Fictional Herb Polenta', exact: true }),
  ).toBeVisible();

  const savedFields = state.drafts[venue.venueId]![0]!.manual_fields as OwnerDishFields;
  expect(savedFields.alternatePhoto).toBeNull();

  // Reopening the saved dish now enables approval for the generated 2.5D preview.
  await page.getByRole('button', { name: 'Edit Fictional Herb Polenta', exact: true }).click();
  await expect(
    card.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Herb Polenta' }),
  ).toBeVisible();
  await expect(approveButton).toBeEnabled();
  await approveButton.click();
  await expect(card).toContainText('Approved for publication review');
  expect(approved).toBe(true);
});

test('LT-05: explicit switch remains available when a ready generated 2.5D preview is already approved while alternatePhoto is saved', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const id = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const altPhotoId = crypto.randomUUID();
  const reviewToken = 'c'.repeat(64);
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
    'base64',
  );
  state.photos.set(photoId, image);
  state.photos.set(altPhotoId, image);
  const alternatePhoto = { photoId: altPhotoId, sourcePhotoId: photoId };
  const fields: OwnerDishFields = {
    name: 'Fictional Roasted Leeks',
    category: 'Sides',
    description: 'Charred leeks with vinaigrette.',
    priceAmount: '11.00',
    priceCurrency: 'USD',
    servingSize: '1',
    servingCount: 1,
    ingredients: { status: 'confirmed', items: ['leeks', 'vinaigrette'] },
    allergens: { status: 'confirmed', items: [] },
    photoId,
    alternatePhoto,
  };
  state.drafts[venue.venueId] = [
    {
      id,
      draft_id: id,
      job_id: null,
      origin: 'manual',
      draft_version: 2,
      name: fields.name,
      category: fields.category,
      description: fields.description,
      price_amount: fields.priceAmount,
      price_currency: fields.priceCurrency,
      ingredients: ['leeks', 'vinaigrette'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      verification_status: 'not_verified',
      manual_fields: fields,
    },
  ];
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  };
  await context.route(
    `${api}/venues/${venue.venueId}/drafts/${id}/photos/${photoId}/portion**`,
    async (route) => {
      const method = route.request().method();
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/portion/image')) {
        return route.fulfill({ status: 200, headers, contentType: 'image/webp', body: image });
      }
      const currentFields = state.drafts[venue.venueId]![0]!.manual_fields as OwnerDishFields;
      const isGenerated =
        url.searchParams.get('reference') === 'generated' || !currentFields.alternatePhoto;
      if (isGenerated) {
        return route.fulfill({
          status: 200,
          headers,
          json: {
            portionReview: {
              status: 'needs_review',
              dish_id: id,
              draft_revision_id: photoId,
              accepted_at: '2026-12-17T09:05:00.000Z',
              updated_at: '2026-12-17T09:06:00.000Z',
              reviewToken,
              approved: true,
            },
          },
        });
      }
      return route.fulfill({ status: 404, headers, json: { error: 'not_found' } });
    },
  );

  await signIn(page);
  await page.getByRole('button', { name: 'Edit Fictional Roasted Leeks', exact: true }).click();
  const card = page.getByRole('region', { name: '2.5D preview', exact: true });
  await expect(
    card.getByRole('img', { name: 'Review-only 2.5D preview of Fictional Roasted Leeks' }),
  ).toBeVisible();
  await expect(card).toContainText('Approved for publication review');
  const switchButton = card.getByRole('button', {
    name: 'Use generated 2.5D preview',
    exact: true,
  });
  await expect(switchButton).toBeVisible();
  await expect(card.getByRole('button', { name: 'Approve 2.5D preview', exact: true })).toHaveCount(
    0,
  );

  await switchButton.click();
  await expect(switchButton).toHaveCount(0);
  await acknowledgeDish(page);
  await page.getByRole('button', { name: 'Continue to review', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Edit Fictional Roasted Leeks', exact: true }),
  ).toBeVisible();

  const savedFields = state.drafts[venue.venueId]![0]!.manual_fields as OwnerDishFields;
  expect(savedFields.alternatePhoto).toBeNull();

  await page.getByRole('button', { name: 'Edit Fictional Roasted Leeks', exact: true }).click();
  await expect(card).toContainText('Approved for publication review');
  await expect(switchButton).toHaveCount(0);
});

function lt08Job(id: string, status: MenuJob['status']): MenuJob {
  return {
    id,
    source_type: 'pdf',
    status,
    attempt_count: 1,
    max_attempts: 3,
    error_code: null,
    draft_count: 1,
    created_at: '2026-11-15T00:00:00Z',
    started_at: null,
    finished_at: null,
  };
}

function lt08Draft(jobId: string, candidateId: string, fields: Partial<DishDraft>): DishDraft {
  const id = crypto.randomUUID();
  return {
    id,
    draft_id: id,
    job_id: jobId,
    candidate_id: candidateId,
    origin: 'extracted',
    draft_version: 1,
    name: null,
    category: null,
    description: null,
    price_amount: null,
    price_currency: null,
    ingredients: null,
    source_text: 'Synthetic source',
    review_warnings: [],
    review_status: 'pending',
    verification_status: 'verified',
    review_corrections: null,
    ...fields,
  };
}

/** Holds the first `limit` review-session POSTs until released; later ones pass straight through. */
async function holdReviewSessions(context: BrowserContext, page: Page, limit: number) {
  const jobs: string[] = [];
  const waiting: (() => void)[] = [];
  page.on('request', (request) => {
    const match = /\/menus\/jobs\/([^/]+)\/review-session$/.exec(new URL(request.url()).pathname);
    if (match) jobs.push(match[1]!);
  });
  await context.route('**/menus/jobs/*/review-session', async (route) => {
    if (waiting.length < limit) await new Promise<void>((resolve) => waiting.push(resolve));
    await route.fallback().catch(() => undefined);
  });
  return {
    jobs,
    held: () => waiting.length,
    // Lets the most recently held request through and keeps the older ones held.
    releaseNewest: () => waiting.pop()?.(),
    release: () => {
      for (const resolve of waiting.splice(0)) resolve();
      limit = 0;
    },
  };
}

test('LT-08: first Menu entry opens after discarding a manual 2.5D photo from Setup', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  await signIn(page, 'owner@example.test', false);
  await page.getByRole('button', { name: 'Start: Add your menu', exact: true }).click();
  await page.getByText('Add manually', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('textbox', { name: /^Dish name/ }).fill('Fictional Lentil Soup');
  const reads = () => state.apiCalls.filter(({ path }) => path.endsWith('/drafts')).length;
  const initialReads = reads();
  const initialPhotos = state.photos.size;
  await completeRequiredDish(page);
  await expect.poll(() => state.photos.size).toBeGreaterThan(initialPhotos);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Choose how to add your menu' })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Go to dashboard' }).click();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
  expect(reads()).toBe(initialReads);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add dish', exact: true })).toBeVisible();
  expect(reads()).toBe(initialReads + 1);
  expect(state.drafts[venue.venueId]?.length ?? 0).toBe(0);
});

test('LT-08: cold Overview shows saved corrections with no review session; Menu opens one per eligible job', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  const secondJob = '22222222-3333-4444-8555-666666666666';
  const failedJob = '33333333-4444-4555-8666-777777777777';
  const job = lt08Job;
  const extracted = (jobId: string, fields: Partial<DishDraft>) =>
    lt08Draft(jobId, item.candidate.candidate_id, fields);
  state.jobs[venue.venueId] = [
    job(JOB, 'complete'),
    job(secondJob, 'incomplete'),
    job(failedJob, 'failed'),
  ];
  state.drafts[venue.venueId] = [
    // Stored as extracted; the owner's saved Menu correction is sent alongside it.
    extracted(JOB, {
      name: 'EXTRACTED SOUP',
      category: 'STARTERS',
      price_amount: '7.00',
      price_currency: 'USD',
      review_corrections: {
        name: 'Owner corrected soup',
        category: 'Soups',
        price_amount: '9.00',
        price_currency: 'USD',
      },
    }),
    extracted(secondJob, {
      name: 'Plain bread',
      category: 'Breads',
      price_amount: '4.00',
      price_currency: 'USD',
    }),
    // A rejected dish needs no review session, so its job is not opened.
    extracted(failedJob, { name: 'Rejected salad', review_status: 'rejected' }),
  ];
  const sessionJobs: string[] = [];
  page.on('request', (request) => {
    const match = /\/menus\/jobs\/([^/]+)\/review-session$/.exec(new URL(request.url()).pathname);
    if (match) sessionJobs.push(match[1]!);
  });

  // Any review session would stay open, so corrected values can only come from the drafts list.
  state.delayReview = true;
  await signIn(page, 'owner@example.test', false);
  // Sign-in opens Restaurant Setup (details are missing), then Overview.
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  const corrected = page.getByRole('button', { name: 'Owner corrected soup', exact: true });
  await expect(corrected).toBeVisible();
  await expect(corrected).toContainText('Soups · $9.00');
  await expect(page.getByRole('button', { name: 'EXTRACTED SOUP', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Plain bread', exact: true })).toContainText(
    'Breads · $4.00',
  );
  await page.getByRole('button', { name: 'Restaurant Setup', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(sessionJobs).toEqual([]);

  state.delayReview = false;
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  // Menu reads names from the opened sessions (the mock returns one session for every job).
  await expect(
    page.getByRole('button', { name: `Edit ${item.effective.name}`, exact: true }),
  ).toHaveCount(2);
  await page.waitForLoadState('networkidle');
  // One session per complete/incomplete job with reviewable extracted dishes.
  expect([...sessionJobs].sort()).toEqual([JOB, secondJob].sort());
});

test('LT-08: direct Menu entry sends one review session per eligible job while responses are held', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  const secondJob = '22222222-3333-4444-8555-666666666666';
  state.jobs[venue.venueId] = [lt08Job(JOB, 'complete'), lt08Job(secondJob, 'incomplete')];
  state.drafts[venue.venueId] = [
    lt08Draft(JOB, item.candidate.candidate_id, { name: 'Soup', price_amount: '7.00' }),
    lt08Draft(secondJob, item.candidate.candidate_id, { name: 'Bread', price_amount: '4.00' }),
  ];
  const sessions = await holdReviewSessions(context, page, Number.POSITIVE_INFINITY);
  await signIn(page, 'owner@example.test', false);
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Soup', exact: true })).toBeVisible();
  expect(sessions.jobs).toEqual([]);
  // Overview unmounts the menu workspace here, so Menu is a fresh, direct Menu load.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect.poll(() => sessions.held()).toBe(2);
  // With the first responses still held, nothing may start a second batch.
  await page.waitForTimeout(500);
  expect([...sessions.jobs].sort()).toEqual([JOB, secondJob].sort());
  sessions.release();
  await expect(
    page.getByRole('button', { name: `Edit ${item.effective.name}`, exact: true }),
  ).toHaveCount(2);
  await page.waitForLoadState('networkidle');
  expect([...sessions.jobs].sort()).toEqual([JOB, secondJob].sort());
});

test('LT-08: a direct Menu load held past a return to Menu does not clear the newer sessions', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  state.jobs[venue.venueId] = [lt08Job(JOB, 'complete')];
  state.drafts[venue.venueId] = [
    lt08Draft(JOB, item.candidate.candidate_id, { name: 'Soup', price_amount: '7.00' }),
  ];
  const sessions = await holdReviewSessions(context, page, Number.POSITIVE_INFINITY);
  await signIn(page, 'owner@example.test', false);
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Soup', exact: true })).toBeVisible();
  // Overview unmounts the menu workspace, so this is a direct Menu load; its batch is held.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect.poll(() => sessions.held()).toBe(1);
  // Setup <-> Menu keeps the workspace mounted: the return is a new Menu entry with its own batch.
  await page.getByRole('button', { name: 'Restaurant Setup', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect.poll(() => sessions.held()).toBe(2);
  // The new entry's response arrives first and opens the review.
  sessions.releaseNewest();
  const edit = page.getByRole('button', { name: `Edit ${item.effective.name}`, exact: true });
  await expect(edit).toHaveCount(1);
  // The old load's late response must not clear these sessions or start a third batch.
  sessions.release();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  await expect(edit).toHaveCount(1);
  expect(sessions.jobs).toEqual([JOB, JOB]);
});

test('LT-08: sessions opened for drafts a Setup save is replacing cannot overwrite the new ones', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  const secondJob = '22222222-3333-4444-8555-666666666666';
  state.jobs[venue.venueId] = [lt08Job(JOB, 'complete')];
  state.drafts[venue.venueId] = [
    lt08Draft(JOB, item.candidate.candidate_id, { name: 'Soup', price_amount: '7.00' }),
  ];
  const sessions = await holdReviewSessions(context, page, Number.POSITIVE_INFINITY);
  await signIn(page, undefined, false);
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  // The Setup save reloads the drafts; that read is held while the owner opens Menu.
  let releaseDrafts = () => {};
  let holdDrafts = true;
  let draftsHeld = false;
  await context.route(
    (url) => url.pathname.endsWith(`/venues/${venue.venueId}/drafts`),
    async (route) => {
      if (holdDrafts && route.request().method() === 'GET') {
        holdDrafts = false;
        draftsHeld = true;
        await new Promise<void>((resolve) => {
          releaseDrafts = resolve;
        });
      }
      await route.fallback();
    },
  );
  await page.getByRole('button', { name: 'Start: Restaurant details', exact: true }).click();
  await page.getByRole('textbox', { name: /^Restaurant name/ }).fill('Ember & Stone');
  await page.getByRole('textbox', { name: /^City/ }).fill('San Francisco');
  await page.getByRole('textbox', { name: /^Street address/ }).fill('100 Fictional Street');
  await page.getByRole('textbox', { name: /^Phone number/ }).fill('(555) 234-5678');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => draftsHeld).toBe(true);
  // A new extraction finished meanwhile: the reload will return a second job.
  state.jobs[venue.venueId] = [lt08Job(JOB, 'complete'), lt08Job(secondJob, 'complete')];
  state.drafts[venue.venueId] = [
    lt08Draft(JOB, item.candidate.candidate_id, { name: 'Soup', price_amount: '7.00' }),
    lt08Draft(secondJob, item.candidate.candidate_id, { name: 'Bread', price_amount: '4.00' }),
  ];
  // Menu opens sessions for the drafts on screen (one job) while the reload is still reading.
  await page.getByRole('button', { name: 'Go to dashboard', exact: true }).click();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  // Menu may open a batch for the one job on screen, or wait for the reload.
  await page.waitForTimeout(300);
  releaseDrafts();
  await expect.poll(() => sessions.held()).toBeGreaterThanOrEqual(2);
  // The reload's sessions for both jobs arrive first; any older one-job batch arrives last.
  sessions.releaseNewest();
  sessions.releaseNewest();
  const edit = page.getByRole('button', { name: `Edit ${item.effective.name}`, exact: true });
  await expect(edit).toHaveCount(2);
  sessions.release();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  await expect(edit).toHaveCount(2);
});

test('LT-08: leaving Menu stops queued review sessions and ignores late responses', async ({
  context,
  page,
}) => {
  const state = await fixture(context);
  const item = state.review.items[0]!;
  const ids = Array.from(
    { length: 6 },
    (_, index) => `44444444-5555-4666-8777-00000000000${index}`,
  );
  state.jobs[venue.venueId] = ids.map((id) => lt08Job(id, 'complete'));
  state.drafts[venue.venueId] = ids.map((id, index) =>
    lt08Draft(id, item.candidate.candidate_id, {
      name: `Draft dish ${index + 1}`,
      category: 'Mains',
      price_amount: '5.00',
      price_currency: 'USD',
    }),
  );
  const sessions = await holdReviewSessions(context, page, 4);
  await signIn(page, 'owner@example.test', false);
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  // Setup -> Menu keeps the workspace mounted; four lanes are held and two jobs are still queued.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect.poll(() => sessions.held()).toBe(4);
  await page.getByRole('button', { name: 'Restaurant Setup', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Welcome to PeekaPlate', level: 1 }),
  ).toBeVisible();
  sessions.release();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  // No queued job was dispatched after leaving Menu.
  expect(sessions.jobs).toHaveLength(4);
  // The late responses did not publish a Menu snapshot: Overview still reads the drafts.
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Draft dish 1', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: item.effective.name, exact: true })).toHaveCount(0);
});
