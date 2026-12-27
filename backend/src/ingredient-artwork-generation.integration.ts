import { createHash } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Bindings } from './index';
import { readArtwork, reviewArtwork } from './ingredient-artwork';
import { generateArtworkCandidates } from './ingredient-artwork-autogen';
import {
  approveNextPublishedCandidate,
  claimCandidate,
  generateNextCandidate,
  listCandidates,
} from './ingredient-artwork-generation';
import { noteDraftArtwork } from './ingredient-artwork-placeholders';

const runtimeUrl = process.env.PEEKAPLATE_DB_TEST_URL;
const adminUrl = process.env.PEEKAPLATE_DB_ADMIN_URL;
describe.skipIf(!runtimeUrl || !adminUrl)('Owner upload ingredient generation', () => {
  const admin = new Client({ connectionString: adminUrl });
  const db = new Client({ connectionString: runtimeUrl });
  const second = new Client({ connectionString: runtimeUrl });
  const actor = crypto.randomUUID(),
    viewer = crypto.randomUUID();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC',
    'base64',
  );
  const asset = {
    label: 'coconut',
    status: 'needs_review',
    sha256: createHash('sha256').update(png).digest('hex'),
    pngBase64: png.toString('base64'),
    sourceAssetId: 'a'.repeat(64),
    styleVersion: 'figma-149-2169.v1',
    rightsConfirmed: true,
    recipe: 'synthetic provider fixture',
  };
  const objects = new Map<string, ArrayBuffer>();
  const bucket = {
    put: async (key: string, value: string | ArrayBuffer) => {
      objects.set(key, typeof value === 'string' ? await new Blob([value]).arrayBuffer() : value);
    },
    get: async (key: string) => {
      const data = objects.get(key);
      return data ? { size: data.byteLength, arrayBuffer: async () => data } : null;
    },
  };
  const env = {
    EXTRACTION_SERVICE_URL: 'https://processor.example',
    EXTRACTION_SERVICE_SECRET: 'synthetic',
    INGREDIENT_ARTWORK_BUCKET: bucket,
  } as unknown as Bindings;
  const lunaEnv = {
    ...env,
    OWNER_AI_OPENAI_API_KEY: 'synthetic-owner-ai-key',
    OWNER_AI_OPENAI_PROJECT_ID: 'proj_syntheticowner',
  };
  beforeAll(async () => {
    await admin.connect();
    await db.connect();
    await second.connect();
  });
  afterAll(async () => {
    await admin.end();
    await db.end();
    await second.end();
  });
  async function seed(labels = ['coconut']) {
    const venue = crypto.randomUUID(),
      job = crypto.randomUUID();
    await admin.query(
      "INSERT INTO app_private.venues(id,name) VALUES($1,'Synthetic artwork menu')",
      [venue],
    );
    await admin.query(
      "INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission) VALUES($1,$2,'owner'),($1,$3,'viewer')",
      [venue, actor, viewer],
    );
    await admin.query(
      `INSERT INTO app_private.menu_ingestion_jobs(id,tenant_id,source_type,idempotency_key,status,finished_at)
      VALUES($1::uuid,$2,'pdf',$1::text,'complete',now())`,
      [job, venue],
    );
    await admin.query(
      `INSERT INTO app_private.ingredient_artwork_placeholder(tenant_id,label,first_job_id)
      SELECT $1, label, $2 FROM unnest($3::text[]) label`,
      [venue, job, labels],
    );
    await admin.query(
      `INSERT INTO app_private.dish_drafts(id,tenant_id,job_id,draft_id,draft_index,name,ingredients,source_id,source_text,evidence,verification_status)
      VALUES($1,$2,$3,'synthetic',0,'Synthetic dish',$4::jsonb,'synthetic','Synthetic ingredient text','{}','verified')`,
      [crypto.randomUUID(), venue, job, JSON.stringify(labels)],
    );
    return { venue, job };
  }
  it('counts recovery attempts without allowing their history to be erased', async () => {
    const { venue, job } = await seed(['coconut']);
    await admin.query(
      `INSERT INTO app_private.ingredient_artwork_generation
      (tenant_id,label,id,job_id,status,expected_version,recovery_attempted_at)
      VALUES($1,'historical',gen_random_uuid(),$2,'failed',0,array_fill(now(),ARRAY[19]))`,
      [venue, job],
    );
    expect(await claimCandidate(db, actor, venue, job)).toBeNull();
    await expect(
      admin.query(
        `UPDATE app_private.ingredient_artwork_generation
      SET recovery_attempted_at='{}' WHERE tenant_id=$1`,
        [venue],
      ),
    ).rejects.toThrow();
    const before = await admin.query('SELECT app_private.ingredient_artwork_attempts_today() AS n');
    await admin.query(
      `UPDATE app_private.ingredient_artwork_generation
      SET recovery_attempted_at=array_append(recovery_attempted_at,now()) WHERE tenant_id=$1`,
      [venue],
    );
    const after = await admin.query('SELECT app_private.ingredient_artwork_attempts_today() AS n');
    expect(after.rows[0].n).toBe(before.rows[0].n + 1);
  });
  it('generates once, retains private bytes, and publishes only after explicit approval', async () => {
    const { venue, job } = await seed();
    const provider = vi.fn(async () => Response.json(asset));
    expect(await generateNextCandidate(db, actor, venue, job, env, provider)).toBe(true);
    expect(await generateNextCandidate(db, actor, venue, job, env, provider)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(await readArtwork(db, venue, ['coconut'])).toEqual([]);
    const listed = await listCandidates(db, actor, venue, env);
    expect(listed[0]?.status).toBe('needs_review');
    expect(listed[0]?.approval).toBeUndefined();
    const [candidate] = await listCandidates(db, actor, venue, env, listed[0]!.id);
    expect(candidate?.approval?.status).toBe('approved');
    await reviewArtwork(db, actor, venue, candidate!.approval!, bucket);
    expect((await readArtwork(db, venue, ['coconut']))[0]?.status).toBe('approved');
  });
  it('isolates missing and transient candidates while approving the next published label', async () => {
    const labels = new Set(['chickpea', 'coconut', 'lentil']);
    const { venue, job } = await seed([...labels]);
    const provider = vi.fn();
    for (const label of labels) {
      provider.mockResolvedValueOnce(Response.json({ ...asset, label }));
      expect(await generateNextCandidate(db, actor, venue, job, env, provider)).toBe(true);
    }
    const rows = await admin.query<{ id: string; label: string }>(
      `SELECT id,label FROM app_private.ingredient_artwork_generation
       WHERE tenant_id=$1 ORDER BY created_at,id`,
      [venue],
    );
    expect(rows.rows).toHaveLength(3);
    const [missing, transient, valid] = rows.rows;
    const key = (id: string) => `private-ingredient-candidates/${venue}/${id}.json`;
    expect(objects.delete(key(missing!.id))).toBe(true);
    const get = vi.fn(async (path: string) => {
      if (path === key(transient!.id)) throw new Error('temporary read failure');
      return bucket.get(path);
    });
    const outage = { ...env, INGREDIENT_ARTWORK_BUCKET: { ...bucket, get } } as unknown as Bindings;
    expect(await approveNextPublishedCandidate(db, venue, labels, outage)).toBe(true);
    expect(get.mock.calls.filter(([path]) => path === key(transient!.id))).toHaveLength(1);
    const states = await admin.query(
      `SELECT id,status,fallback_eligible FROM app_private.ingredient_artwork_generation
       WHERE tenant_id=$1 ORDER BY created_at,id`,
      [venue],
    );
    expect(states.rows[0]).toMatchObject({
      id: missing!.id,
      status: 'failed',
      fallback_eligible: false,
    });
    expect(states.rows[1]).toMatchObject({ id: transient!.id, status: 'needs_review' });
    // Exercise both scheduler paths while the transient candidate is still pending.
    expect(await generateNextCandidate(db, null, venue, null, env, provider)).toBe(false);
    expect(await generateNextCandidate(db, null, venue, null, lunaEnv, provider, labels)).toBe(
      false,
    );
    expect(provider).toHaveBeenCalledTimes(3);
    expect(await readArtwork(db, venue, [...labels])).toMatchObject([{ label: valid!.label }]);
    expect(await approveNextPublishedCandidate(db, venue, labels, env)).toBe(true);
    expect(await readArtwork(db, venue, [transient!.label])).toHaveLength(1);
    expect(await approveNextPublishedCandidate(db, venue, labels, env)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(3);
  });
  it('concurrent requests claim one label only once', async () => {
    const { venue, job } = await seed();
    const claims = await Promise.all([
      claimCandidate(db, actor, venue, job),
      claimCandidate(second, actor, venue, job),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  });
  it.each([{ ingredients: ['chickpea'] }, { ingredients: [] }, { ingredients: null }])(
    'uses active reviewed ingredients including explicit clears: $ingredients',
    async ({ ingredients }) => {
      const { venue, job } = await seed(['obsolete']);
      const extraction = `review-${crypto.randomUUID()}`;
      await admin.query(
        `INSERT INTO app_private.extraction_review_session
      (tenant_id,extraction_id,schema_version,pipeline_version,extraction_status,source_id,source_sha256,job_id,payload,created_by)
      VALUES($1,$2,2,'3','complete','sha256:' || $3,$3,$4,'{}',$5)`,
        [venue, extraction, 'a'.repeat(64), job, actor],
      );
      await admin.query(
        'UPDATE app_private.menu_ingestion_jobs SET active_review_extraction_id=$2 WHERE id=$1',
        [job, extraction],
      );
      await admin.query(
        `INSERT INTO app_private.candidate_review_current
      (tenant_id,extraction_id,candidate_id,stream_id,version,revision_id,review_status,corrected_fields,edited_fields,incomplete_fields,reviewed_by)
      VALUES($1,$2,'synthetic',$3,1,$4,'corrected',$5,'{ingredients}','{}',$6)`,
        [
          venue,
          extraction,
          crypto.randomUUID(),
          crypto.randomUUID(),
          JSON.stringify({ ingredients }),
          actor,
        ],
      );
      const result = await claimCandidate(db, actor, venue, job);
      if (ingredients?.length) expect(result).toMatchObject({ label: 'chickpea' });
      else expect(result).toBeNull();
    },
  );
  it.each(['upload', 'background'] as const)(
    '%s waits for dish confirmation and stops after confirmation is removed',
    async (mode) => {
      const { venue, job } = await seed(['coconut', 'lentil']);
      const provider = vi.fn(async (_url: unknown, init?: RequestInit) =>
        Response.json({ ...asset, label: JSON.parse(String(init?.body)).label }),
      );
      const generate = () =>
        generateNextCandidate(
          db,
          mode === 'upload' ? actor : null,
          venue,
          mode === 'upload' ? job : null,
          env,
          provider,
        );
      await admin.query(
        "UPDATE app_private.dish_drafts SET verification_status='not_verified' WHERE tenant_id=$1",
        [venue],
      );
      expect(await generate()).toBe(false);
      expect(provider).not.toHaveBeenCalled();
      expect(await listCandidates(db, actor, venue, env)).toEqual([]);
      await admin.query(
        "UPDATE app_private.dish_drafts SET verification_status='verified' WHERE tenant_id=$1",
        [venue],
      );
      expect(await generate()).toBe(true);
      await admin.query(
        "UPDATE app_private.dish_drafts SET verification_status='not_verified' WHERE tenant_id=$1",
        [venue],
      );
      expect(await generate()).toBe(false);
      expect(provider).toHaveBeenCalledTimes(1);
    },
  );
  it('can generate existing draft labels without an ingestion-time placeholder', async () => {
    const { venue, job } = await seed(['lentil']);
    await admin.query('DELETE FROM app_private.ingredient_artwork_placeholder WHERE tenant_id=$1', [
      venue,
    ]);
    expect(await claimCandidate(db, actor, venue, job)).toMatchObject({ label: 'lentil' });
  });
  it('rejects viewer and cross-tenant jobs before any provider call', async () => {
    const one = await seed(),
      two = await seed();
    const provider = vi.fn(async () => Response.json(asset));
    await expect(
      generateNextCandidate(db, viewer, one.venue, one.job, env, provider),
    ).rejects.toThrow();
    await expect(
      generateNextCandidate(db, actor, one.venue, two.job, env, provider),
    ).rejects.toThrow();
    expect(provider).not.toHaveBeenCalled();
    const row = await claimCandidate(db, actor, one.venue, one.job);
    expect(await listCandidates(db, actor, two.venue, env, row!.id)).toEqual([]);
  });
  it('a repeated upload can claim a label first seen in an older source', async () => {
    const { venue, job } = await seed();
    const later = crypto.randomUUID();
    await admin.query(
      `INSERT INTO app_private.menu_ingestion_jobs(id,tenant_id,source_type,idempotency_key,status,finished_at)
      VALUES($1::uuid,$2,'pdf',$1::text,'complete',now())`,
      [later, venue],
    );
    await admin.query(
      `INSERT INTO app_private.dish_drafts(id,tenant_id,job_id,draft_id,draft_index,name,ingredients,source_id,source_text,evidence,verification_status)
      VALUES($1,$2,$3,'later',0,'Synthetic dish','["coconut"]','synthetic','Synthetic text','{}','verified')`,
      [crypto.randomUUID(), venue, later],
    );
    expect((await claimCandidate(db, actor, venue, later))?.label).toBe('coconut');
    expect(await claimCandidate(db, actor, venue, job)).toBeNull();
  });
  it('provider failure retains the reservation and never silently spends again', async () => {
    const { venue, job } = await seed();
    const provider = vi.fn(async () => {
      throw new Error('synthetic timeout');
    });
    await generateNextCandidate(db, actor, venue, job, env, provider);
    expect((await listCandidates(db, actor, venue, env))[0]?.status).toBe('failed');
    expect(await generateNextCandidate(db, actor, venue, job, env, provider)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it('reserves one Luna attempt for a published label after a reported extractor 502', async () => {
    const { venue, job } = await seed();
    const labels = new Set(['coconut']);
    const primary = vi.fn(
      async () =>
        new Response('', {
          status: 502,
          headers: { 'X-Peekaplate-Artwork-Failure': 'reported' },
        }),
    );
    const fallback = vi.fn(async (url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (String(url) === 'https://processor.example/v1/ingredient-icons/validate') {
        expect(headers.get('Authorization')).toBe('Bearer synthetic');
        expect(headers.get('OpenAI-Project')).toBeNull();
        expect(Buffer.from(init?.body as Uint8Array).equals(png)).toBe(true);
        return Response.json({ sha256: asset.sha256 });
      }
      expect(String(url)).toBe('https://api.openai.com/v1/responses');
      expect(headers.get('Authorization')).toBe('Bearer synthetic-owner-ai-key');
      expect(headers.get('OpenAI-Project')).toBe('proj_syntheticowner');
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'gpt-6-luna' });
      return Response.json({
        status: 'completed',
        output: [{ type: 'image_generation_call', status: 'completed', result: asset.pngBase64 }],
      });
    });
    const dailyCount = async () =>
      (await admin.query('SELECT app_private.ingredient_artwork_attempts_today() AS count')).rows[0]
        .count;
    const initial = await dailyCount();
    expect(await generateNextCandidate(db, actor, venue, job, env, primary)).toBe(true);
    expect(await generateNextCandidate(db, null, venue, null, env, fallback, labels)).toBe(false);
    expect(await dailyCount()).toBe(initial + 1);
    expect(
      await generateNextCandidate(db, null, venue, null, lunaEnv, fallback, new Set(['onion'])),
    ).toBe(false);
    expect(await generateNextCandidate(db, actor, venue, job, lunaEnv, fallback, labels)).toBe(
      false,
    );
    const claims = await Promise.all([
      generateNextCandidate(db, null, venue, null, lunaEnv, fallback, labels),
      generateNextCandidate(second, null, venue, null, lunaEnv, fallback, labels),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(fallback).toHaveBeenCalledTimes(2);
    expect(await dailyCount()).toBe(initial + 2);
    expect(await readArtwork(db, venue, ['coconut'])).toEqual([]);
    expect(await approveNextPublishedCandidate(db, venue, labels, env)).toBe(true);
    expect((await readArtwork(db, venue, ['coconut']))[0]).toMatchObject({ sha256: asset.sha256 });
  });
  it('bounds attempts to twenty per uploaded source', async () => {
    const { venue, job } = await seed(
      Array.from({ length: 21 }, (_, i) => `ingredient ${String.fromCharCode(97 + i)}`),
    );
    for (let i = 0; i < 20; i++) expect(await claimCandidate(db, actor, venue, job)).not.toBeNull();
    expect(await claimCandidate(db, actor, venue, job)).toBeNull();
  });
  it('keeps a Luna candidate private when the processor cannot attest its exact bytes', async () => {
    const { venue, job } = await seed();
    const labels = new Set(['coconut']);
    const primary = vi.fn(
      async () =>
        new Response('', {
          status: 502,
          headers: { 'X-Peekaplate-Artwork-Failure': 'reported' },
        }),
    );
    const provider = vi.fn(async (url: unknown) =>
      String(url) === 'https://api.openai.com/v1/responses'
        ? Response.json({
            status: 'completed',
            output: [
              { type: 'image_generation_call', status: 'completed', result: asset.pngBase64 },
            ],
          })
        : Response.json({ sha256: '0'.repeat(64) }),
    );
    await generateNextCandidate(db, actor, venue, job, env, primary);
    expect(await generateNextCandidate(db, null, venue, null, lunaEnv, provider, labels)).toBe(
      true,
    );
    expect((await listCandidates(db, actor, venue, env))[0]?.status).toBe('failed');
    expect(await approveNextPublishedCandidate(db, venue, labels, env)).toBe(false);
    expect(await readArtwork(db, venue, ['coconut'])).toEqual([]);
    expect(await generateNextCandidate(db, null, venue, null, lunaEnv, provider, labels)).toBe(
      false,
    );
  });
  it('queues manually typed labels and generates them through the existing candidate contract', async () => {
    const { venue, job } = await seed(['chickpea']);
    await admin.query('DELETE FROM app_private.ingredient_artwork_placeholder WHERE tenant_id=$1', [
      venue,
    ]);
    await admin.query(
      "UPDATE app_private.dish_drafts SET job_id=NULL,origin='manual',source_id=NULL,source_text=NULL,manual_fields='{}'::jsonb WHERE tenant_id=$1",
      [venue],
    );
    const draft = await admin.query('SELECT id FROM app_private.dish_drafts WHERE tenant_id=$1', [
      venue,
    ]);
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [venue]);
    await noteDraftArtwork(db, {
      tenantId: venue,
      draftId: draft.rows[0].id,
      ingredients: ['Chickpea'],
    });
    await db.query('COMMIT');
    await admin.query(
      "UPDATE app_private.ingredient_artwork_queue SET requested_at='-infinity' WHERE tenant_id=$1",
      [venue],
    );
    const provider = vi.fn(async (_url: unknown, init?: RequestInit) =>
      Response.json({ ...asset, label: JSON.parse(String(init?.body)).label }),
    );
    const scheduledEnv = {
      ...env,
      INGREDIENT_ARTWORK_ENABLED: 'true',
      INGREDIENT_ARTWORK_AUTOGEN: 'true',
    };
    expect(
      await generateArtworkCandidates({ client: db, env: scheduledEnv, fetchImpl: provider }),
    ).toMatchObject({ attempted: expect.any(Number) });
    const [listed] = await listCandidates(db, actor, venue, env);
    expect(listed?.label).toBe('chickpea');
    expect(listed?.status).toBe('needs_review');
    expect(await readArtwork(db, venue, ['chickpea'])).toEqual([]);
    await generateArtworkCandidates({ client: db, env: scheduledEnv, fetchImpl: provider });
    expect(
      provider.mock.calls.filter(([, init]) => JSON.parse(String(init?.body)).label === 'chickpea'),
    ).toHaveLength(1);
    expect(await claimCandidate(db, actor, venue, job)).toBeNull();
  });
  it('upload and background claims cannot bill twice for the same ingredient', async () => {
    const { venue, job } = await seed(['lentil']);
    const claims = await Promise.all([
      claimCandidate(db, actor, venue, job),
      claimCandidate(second, null, venue, null),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  });
  it.each(['upload', 'background'] as const)(
    '%s claims an active ingredient beyond 500 already-current or reserved labels',
    async (mode) => {
      const current = Array.from(
        { length: 499 },
        (_, i) => `spice ${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}`,
      );
      const { venue, job } = await seed([...current, 'reserved', 'cardamom']);
      await admin.query(
        `INSERT INTO app_private.ingredient_artwork_current (tenant_id,label,stream_id,version,status)
        SELECT $1, label, gen_random_uuid(), 1, 'revoked' FROM unnest($2::text[]) label`,
        [venue, current],
      );
      await admin.query(
        `INSERT INTO app_private.ingredient_artwork_generation
        (tenant_id,label,id,job_id,status,expected_version)
        VALUES($1,'reserved',gen_random_uuid(),$2,'failed',0)`,
        [venue, job],
      );
      const upload = mode === 'upload';
      const claim = () => claimCandidate(db, upload ? actor : null, venue, upload ? job : null);
      expect(await claim()).toMatchObject({ label: 'cardamom' });
      expect(await claim()).toBeNull();
    },
  );
  it('a background timeout consumes a reservation and cannot retry automatically', async () => {
    const { venue, job } = await seed(['paprika']);
    const provider = vi.fn(async () => {
      throw new Error('response lost after billing');
    });
    expect(await generateNextCandidate(db, null, venue, null, env, provider)).toBe(true);
    expect(await generateNextCandidate(db, null, venue, null, env, provider)).toBe(false);
    expect(await generateNextCandidate(db, actor, venue, job, env, provider)).toBe(false);
    expect(
      await generateNextCandidate(db, null, venue, null, lunaEnv, provider, new Set(['paprika'])),
    ).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it('failed attempts exhaust the shared venue budget', async () => {
    const labels = Array.from(
      { length: 41 },
      (_, i) =>
        `spice ${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`,
    );
    const { venue } = await seed(labels);
    const provider = vi.fn(async () => new Response('', { status: 502 }));
    for (let i = 0; i < 40; i++)
      expect(await generateNextCandidate(db, null, venue, null, env, provider)).toBe(true);
    expect(await generateNextCandidate(db, null, venue, null, env, provider)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(40);
  });
  it('counts failed and uncertain reservations against the global cap', async () => {
    const { venue, job } = await seed(['turmeric']);
    const budgetVenue = await seed(['budget']);
    await admin.query(
      `INSERT INTO app_private.ingredient_artwork_generation
      (tenant_id,label,id,job_id,status,expected_version)
      SELECT $1, 'budget ' || i, gen_random_uuid(), $2, CASE WHEN i%2=0 THEN 'failed' ELSE 'generating' END, 0
      FROM generate_series(1,200) i`,
      [budgetVenue.venue, budgetVenue.job],
    );
    try {
      expect(await claimCandidate(db, actor, venue, job)).toBeNull();
      expect(await claimCandidate(db, null, venue, null)).toBeNull();
    } finally {
      await admin.query(
        'DELETE FROM app_private.ingredient_artwork_generation WHERE tenant_id=$1',
        [budgetVenue.venue],
      );
    }
  });
  it('retrying an approved candidate cannot undo a later revocation', async () => {
    const { venue, job } = await seed();
    await generateNextCandidate(db, actor, venue, job, env, async () => Response.json(asset));
    const [row] = await listCandidates(db, actor, venue, env);
    const [candidate] = await listCandidates(db, actor, venue, env, row!.id);
    const approval = candidate!.approval!;
    await reviewArtwork(db, actor, venue, approval, bucket);
    await reviewArtwork(
      db,
      actor,
      venue,
      {
        status: 'revoked',
        commandId: crypto.randomUUID(),
        expectedVersion: 1,
        label: 'coconut',
        reason: 'Owner withdrew illustration',
      },
      bucket,
    );
    await reviewArtwork(db, actor, venue, approval, bucket);
    expect((await readArtwork(db, venue, ['coconut']))[0]?.status).toBe('revoked');
    expect((await listCandidates(db, actor, venue, env, row!.id))[0]?.approval).toBeUndefined();
  });
  it('retrying an old approval preserves a newer approved revision', async () => {
    const { venue, job } = await seed();
    await generateNextCandidate(db, actor, venue, job, env, async () => Response.json(asset));
    const [row] = await listCandidates(db, actor, venue, env);
    const [candidate] = await listCandidates(db, actor, venue, env, row!.id);
    const approval = candidate!.approval!;
    await reviewArtwork(db, actor, venue, approval, bucket);
    await reviewArtwork(
      db,
      actor,
      venue,
      {
        ...approval,
        commandId: crypto.randomUUID(),
        expectedVersion: 1,
        reason: 'New owner approval',
      },
      bucket,
    );
    await reviewArtwork(db, actor, venue, approval, bucket);
    expect((await readArtwork(db, venue, ['coconut']))[0]?.version).toBe(2);
  });
  it('serializes distinct venues competing for the final global reservation', async () => {
    const first = await seed(['saffron']);
    const other = await seed(['sumac']);
    const filler = await seed(['budget']);
    const count = await admin.query('SELECT app_private.ingredient_artwork_attempts_today() AS n');
    await admin.query(
      `INSERT INTO app_private.ingredient_artwork_generation (tenant_id,label,id,job_id,status,expected_version)
      SELECT $1, 'budget ' || i, gen_random_uuid(), $2, 'failed', 0 FROM generate_series(1,$3::int) i`,
      [filler.venue, filler.job, 199 - count.rows[0].n],
    );
    try {
      const claims = await Promise.all([
        claimCandidate(db, actor, first.venue, first.job),
        claimCandidate(second, null, other.venue, null),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
    } finally {
      await admin.query(
        'DELETE FROM app_private.ingredient_artwork_generation WHERE tenant_id=$1',
        [filler.venue],
      );
    }
  });
});
