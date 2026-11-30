import { createHash } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Bindings } from './index';
import { readArtwork, reviewArtwork } from './ingredient-artwork';
import {
  claimCandidate,
  generateNextCandidate,
  listCandidates,
} from './ingredient-artwork-generation';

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
      objects.set(key, typeof value === 'string' ? new TextEncoder().encode(value).buffer : value);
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
      `INSERT INTO app_private.dish_drafts(id,tenant_id,job_id,draft_id,draft_index,name,ingredients,source_id,source_text,evidence)
      VALUES($1,$2,$3,'synthetic',0,'Synthetic dish',$4::jsonb,'synthetic','Synthetic ingredient text','{}')`,
      [crypto.randomUUID(), venue, job, JSON.stringify(labels)],
    );
    return { venue, job };
  }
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
  it('concurrent requests claim one label only once', async () => {
    const { venue, job } = await seed();
    const claims = await Promise.all([
      claimCandidate(db, actor, venue, job),
      claimCandidate(second, actor, venue, job),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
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
      `INSERT INTO app_private.dish_drafts(id,tenant_id,job_id,draft_id,draft_index,name,ingredients,source_id,source_text,evidence)
      VALUES($1,$2,$3,'later',0,'Synthetic dish','["coconut"]','synthetic','Synthetic text','{}')`,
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
  it('bounds attempts to twenty per uploaded source', async () => {
    const { venue, job } = await seed(
      Array.from({ length: 21 }, (_, i) => `ingredient ${String.fromCharCode(97 + i)}`),
    );
    for (let i = 0; i < 20; i++) expect(await claimCandidate(db, actor, venue, job)).not.toBeNull();
    expect(await claimCandidate(db, actor, venue, job)).toBeNull();
  });
});
