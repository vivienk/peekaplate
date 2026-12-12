import { createHash } from 'node:crypto';
import {
  type ArtworkCommand,
  ArtworkStateSchema,
  PublicArtworkSchema,
} from '@peekaplate/contracts';
import { Hono } from 'hono';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthenticationError } from './auth';
import type { Bindings } from './index';
import {
  artworkCandidateKey,
  readArtwork,
  rejectArtworkCandidate,
  replayArtwork,
  reviewArtwork,
} from './ingredient-artwork';
import { cleanupOrphanedIngredientArtwork } from './ingredient-artwork-retention';
import { registerArtworkRoutes } from './ingredient-artwork-routes';
import { authorizeStaffVenue } from './staff-venue';

const runtimeUrl = process.env.PEEKAPLATE_DB_TEST_URL;
const adminUrl = process.env.PEEKAPLATE_DB_ADMIN_URL;
describe.skipIf(!runtimeUrl || !adminUrl)('Hosted ingredient artwork database', () => {
  const admin = new Client({ connectionString: adminUrl });
  const db = new Client({ connectionString: runtimeUrl });
  const venue = crypto.randomUUID(),
    other = crypto.randomUUID(),
    actor = crypto.randomUUID(),
    viewer = crypto.randomUUID();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC',
    'base64',
  );
  const input = (label = 'grilled chicken'): ArtworkCommand => ({
    commandId: crypto.randomUUID(),
    label,
    expectedVersion: 0,
    status: 'approved',
    sha256: createHash('sha256').update(png).digest('hex'),
    pngBase64: png.toString('base64'),
    reason: 'Synthetic test approval',
    sourceAssetId: 'a'.repeat(64),
    rightsConfirmed: true,
    styleVersion: 'figma-149-2169.v1',
    recipe: 'Synthetic fixture',
  });
  const objects = new Map<string, ArrayBuffer>();
  const storage = {
    put: vi.fn(async (key: string, bytes: ArrayBuffer) => {
      objects.set(key, bytes);
    }),
    get: async (key: string) => {
      const data = objects.get(key);
      return data ? { size: data.byteLength, arrayBuffer: async () => data } : null;
    },
  };
  const env: Bindings = {
    INGREDIENT_ARTWORK_ENABLED: 'true',
    INGESTION_REPORTS_BUCKET: storage as never,
  };
  const app = new Hono<{ Bindings: Bindings }>();
  registerArtworkRoutes(app, {
    verify: async (header) => {
      if (header !== 'Bearer test') throw new AuthenticationError();
      return actor;
    },
    authorizeVenue: async (a, v) => authorizeStaffVenue(db, a, v),
    database: async (_env, work) => work(db),
  });
  app.onError((error, c) =>
    c.json({ error: 'rejected' }, 'status' in error ? (error.status as never) : 500),
  );
  beforeAll(async () => {
    await admin.connect();
    await db.connect();
    await admin.query(
      "INSERT INTO app_private.venues(id,name) VALUES($1,'Synthetic art'),($2,'Other art')",
      [venue, other],
    );
    await admin.query(
      "INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission) VALUES($1,$2,'owner'),($1,$3,'viewer')",
      [venue, actor, viewer],
    );
  });
  afterAll(async () => {
    await db.end();
    await admin.end();
  });

  async function candidate(label: string) {
    const approval = input(label);
    await admin.query(
      `INSERT INTO app_private.ingredient_artwork_generation(tenant_id,label,id,status,expected_version)
      VALUES($1,$2,$3,'needs_review',0)`,
      [venue, label, approval.commandId],
    );
    objects.set(
      artworkCandidateKey(venue, approval.commandId),
      Uint8Array.from(Buffer.from(JSON.stringify(approval))).buffer,
    );
    return approval;
  }

  it('rejects competing generated approvals, including legacy review, after a rejection wins during upload', async () => {
    const approval = await candidate('watermelon');
    let reachedUpload!: () => void;
    const uploadStarted = new Promise<void>((resolve) => {
      reachedUpload = resolve;
    });
    let releaseUpload!: () => void;
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const second = new Client({ connectionString: runtimeUrl });
    await second.connect();
    try {
      const reviewing = expect(
        reviewArtwork(
          db,
          actor,
          venue,
          approval,
          {
            ...storage,
            put: async (key, bytes) => {
              reachedUpload();
              await uploadGate;
              return storage.put(key, bytes);
            },
          },
          true,
        ),
      ).rejects.toMatchObject({ code: 'candidate_conflict' });
      await Promise.race([
        uploadStarted,
        reviewing.then(() => Promise.reject(new Error('Upload was not reached'))),
      ]);
      await rejectArtworkCandidate(second, actor, venue, approval.commandId);
      releaseUpload();
      await reviewing;
      await expect(reviewArtwork(db, actor, venue, approval, storage)).rejects.toMatchObject({
        code: 'candidate_conflict',
      });
      expect(await readArtwork(db, venue, [approval.label])).toEqual([]);
      const response = await app.request(
        `/venues/${venue}/ingredient-icons/candidates/${approval.commandId}`,
        { headers: { Authorization: 'Bearer test' } },
        env,
      );
      expect(await response.json()).toEqual({
        id: approval.commandId,
        label: approval.label,
        status: 'rejected',
      });
    } finally {
      releaseUpload();
      await second.end();
    }
  });

  it('binds generated approval to the preview and returns the same receipt after approval wins', async () => {
    const approval = await candidate('cranberry');
    const headers = { Authorization: 'Bearer test', 'Content-Type': 'application/json' };
    const candidateUrl = `/venues/${venue}/ingredient-icons/candidates/${approval.commandId}`;
    const approve = (command: ArtworkCommand) =>
      app.request(
        `${candidateUrl}/approve`,
        { method: 'POST', headers, body: JSON.stringify(command) },
        env,
      );
    if (approval.status !== 'approved') throw new Error('Expected an approval fixture');
    const differentPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgAQMAAABJtOi3AAAABlBMVEUAAAD/eFCXci8oAAAAAXRSTlMAQObYZgAAAA9JREFUeJxjYKA6aKCmYQAnIACBGPqPSwAAAABJRU5ErkJggg==',
      'base64',
    );
    const otherHash = createHash('sha256').update(differentPng).digest('hex');
    const putCount = storage.put.mock.calls.length;
    expect((await approve({ ...approval, label: 'blueberry' })).status).toBe(409);
    expect((await approve({ ...approval, expectedVersion: 1 })).status).toBe(409);
    expect(
      (
        await approve({
          ...approval,
          sha256: otherHash,
          pngBase64: differentPng.toString('base64'),
        })
      ).status,
    ).toBe(409);
    expect(storage.put.mock.calls).toHaveLength(putCount);

    const accepted = await approve(approval);
    expect(accepted.status).toBe(200);
    const result = (await accepted.json()) as { state: unknown };
    expect(result).toEqual({
      state: { label: approval.label, status: 'approved', version: 1, sha256: approval.sha256 },
    });
    expect(
      (await app.request(`${candidateUrl}/reject`, { method: 'POST', headers }, env)).status,
    ).toBe(409);
    expect(await (await approve(approval)).json()).toEqual(result);
    expect(await reviewArtwork(db, actor, venue, approval, storage)).toEqual(result.state);
    expect(await (await app.request(candidateUrl, { headers }, env)).json()).toEqual({
      id: approval.commandId,
      label: approval.label,
      status: 'approved',
    });
  });

  it('approval API makes exact bytes available immediately; revocation withdraws both catalogue and old URL', async () => {
    const command = input();
    const publicUrl = `/public/venues/${venue}/ingredient-icons?label=grilled+chicken`;
    expect(
      PublicArtworkSchema.parse(await (await app.request(publicUrl, {}, env)).json()).icons,
    ).toEqual([]);
    const approved = await app.request(
      `/venues/${venue}/ingredient-icons/review`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
      },
      env,
    );
    expect(approved.status).toBe(200);
    const state = ArtworkStateSchema.parse(((await approved.json()) as { state: unknown }).state);
    const catalogue = await app.request(publicUrl, {}, env);
    expect(catalogue.headers.get('Cache-Control')).toBe('no-store');
    expect(PublicArtworkSchema.parse(await catalogue.json()).icons).toEqual([state]);
    const imageUrl = `/public/venues/${venue}/ingredient-icons/image?label=grilled+chicken&sha256=${state.sha256}`;
    const image = await app.request(imageUrl, {}, env);
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
    const puts = storage.put.mock.calls.length;
    expect(await reviewArtwork(db, actor, venue, command, storage)).toEqual(state);
    expect(storage.put.mock.calls.length).toBe(puts);
    await expect(
      reviewArtwork(db, actor, venue, { ...command, reason: 'changed' }, storage),
    ).rejects.toMatchObject({ code: 'command_conflict' });
    await reviewArtwork(
      db,
      actor,
      venue,
      {
        commandId: crypto.randomUUID(),
        expectedVersion: 1,
        label: 'grilled chicken',
        status: 'revoked',
        reason: 'Withdraw style',
      },
      storage,
    );
    expect(
      PublicArtworkSchema.parse(await (await app.request(publicUrl, {}, env)).json()).icons,
    ).toEqual([]);
    expect((await app.request(imageUrl, {}, env)).status).toBe(404);
    // An old approval retry returns its receipt but never restores the revoked pointer.
    expect(await reviewArtwork(db, actor, venue, command, storage)).toEqual(state);
    expect((await app.request(imageUrl, {}, env)).status).toBe(404);
    const events = await admin.query(
      `SELECT tenant_id,stream_id,version,schema_version,event_type,payload
       FROM app_private.es_event
       WHERE tenant_id=$1 AND stream_type='ingredient_artwork' AND payload->>'label'=$2
       ORDER BY version`,
      [venue, command.label],
    );
    expect(replayArtwork(events.rows)).toEqual(
      (await readArtwork(db, venue, ['grilled chicken']))[0],
    );
  });
  it('unauthorized, cross-venue and viewer writes fail; reads remain tenant-scoped', async () => {
    const command = input('coconut');
    expect(
      (await app.request(`/venues/${venue}/ingredient-icons/review`, { method: 'POST' }, env))
        .status,
    ).toBe(401);
    await expect(reviewArtwork(db, viewer, venue, command, storage)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(reviewArtwork(db, actor, other, command, storage)).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(await readArtwork(db, other, ['grilled chicken'])).toEqual([]);
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [other]);
    expect(
      (
        await db.query('SELECT * FROM app_private.ingredient_artwork_current WHERE tenant_id=$1', [
          venue,
        ])
      ).rowCount,
    ).toBe(0);
    await db.query('ROLLBACK');
  });
  it('restores exact bytes when cleanup deletes the Phase B upload before approval commits', async () => {
    const isolatedVenue = crypto.randomUUID();
    await admin.query(
      "INSERT INTO app_private.venues(id,name) VALUES($1,'Synthetic artwork race')",
      [isolatedVenue],
    );
    await admin.query(
      "INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission) VALUES($1,$2,'owner')",
      [isolatedVenue, actor],
    );
    const command = input('mango');
    if (command.status !== 'approved') throw Error('Approval fixture required');
    const key = `ingredient-artwork/${isolatedVenue}/${command.sha256}.png`;
    const old = new Date(Date.now() - 7_200_000);
    let object: ArrayBuffer | null = Uint8Array.from(png).buffer;
    let headReached!: () => void;
    let releaseDelete!: () => void;
    let uploaded!: () => void;
    const headReady = new Promise<void>((resolve) => {
      headReached = resolve;
    });
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const uploadReady = new Promise<void>((resolve) => {
      uploaded = resolve;
    });
    const raceStorage = {
      list: async () => ({ objects: [{ key, uploaded: old }], truncated: false }),
      head: async () => {
        headReached();
        return { uploaded: old };
      },
      delete: async () => {
        await deleteGate;
        object = null;
      },
      put: async (_key: string, bytes: ArrayBuffer) => {
        object = bytes;
        uploaded();
        return {};
      },
      get: async () =>
        object ? { size: object.byteLength, arrayBuffer: async () => object as ArrayBuffer } : null,
    };
    const gcClient = new Client({ connectionString: runtimeUrl });
    await gcClient.connect();
    try {
      const gc = cleanupOrphanedIngredientArtwork({ client: gcClient, storage: raceStorage });
      await headReady;
      const review = reviewArtwork(db, actor, isolatedVenue, command, raceStorage);
      await uploadReady;
      releaseDelete();
      expect((await gc).deleted).toBe(1);
      expect((await review).status).toBe('approved');
      expect(
        object,
        'Approved pointer must resolve after the GC/upload interleaving',
      ).not.toBeNull();
      expect(Buffer.from(object as unknown as ArrayBuffer)).toEqual(png);
      expect((await readArtwork(db, isolatedVenue, ['mango']))[0]?.sha256).toBe(command.sha256);
    } finally {
      releaseDelete();
      await gcClient.end();
    }
  });
  it('failed upload leaves no approved state and concurrent first reviews conflict', async () => {
    const failed = input('apple');
    await expect(
      reviewArtwork(db, actor, venue, failed, {
        put: async () => {
          throw Error('storage down');
        },
      }),
    ).rejects.toThrow('storage down');
    expect(await readArtwork(db, venue, ['apple'])).toEqual([]);
    expect(
      (
        await admin.query(
          'SELECT * FROM app_private.es_command WHERE tenant_id=$1 AND idempotency_key=$2',
          [venue, failed.commandId],
        )
      ).rowCount,
    ).toBe(0);
    const second = new Client({ connectionString: runtimeUrl });
    await second.connect();
    try {
      const results = await Promise.allSettled([
        reviewArtwork(db, actor, venue, input('coconut'), storage),
        reviewArtwork(second, actor, venue, input('coconut'), storage),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toMatchObject({ code: 'version_conflict' });
    } finally {
      await second.end();
    }
  });
});
