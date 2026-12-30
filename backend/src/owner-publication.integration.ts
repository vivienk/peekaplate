import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admitMenuBundleHandoff } from './bundle-producer/repository';
import { PREPARED_BUNDLE_PATH } from './owner-prepare';
import { listPreparedMenus } from './owner-publication';
import { otherPreparedMenus } from './public-menu';
import {
  approveMenuRevision,
  publishMenu,
  readDinerLink,
  withdrawMenu,
} from './publication-command';

const runtimeUrl = process.env.PEEKAPLATE_DB_TEST_URL;
const adminUrl = process.env.PEEKAPLATE_DB_ADMIN_URL;
describe.skipIf(!runtimeUrl || !adminUrl)('prepared menus through restricted runtime', () => {
  const admin = new Client({ connectionString: adminUrl });
  const runtime = new Client({ connectionString: runtimeUrl });
  const venueId = crypto.randomUUID();
  const other = crypto.randomUUID();
  const owner = crypto.randomUUID();
  const editor = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  const handoff = {
    tenantId: venueId,
    menuId: crypto.randomUUID(),
    menuRevisionId: crypto.randomUUID(),
    contentApprovalId: crypto.randomUUID(),
    assetApprovalId: crypto.randomUUID(),
    contentHash: 'b'.repeat(64),
    assetManifestHash: 'a'.repeat(64),
    bundleUrl: 'https://68d424e7.peekaplate-diner-staging.pages.dev/fixtures/test.json',
  };
  beforeAll(async () => {
    await admin.connect();
    await runtime.connect();
    await admin.query(
      "INSERT INTO app_private.venues(id,name) VALUES($1,'Synthetic preview cafe'),($2,'Other private cafe')",
      [venueId, other],
    );
    await admin.query(
      "INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission) VALUES($1,$2,'owner'),($1,$3,'editor'),($1,$4,'viewer')",
      [venueId, owner, editor, viewer],
    );
    await admitMenuBundleHandoff(admin, handoff);
  });
  afterAll(async () => {
    await runtime.end();
    await admin.end();
  });
  it('requires current owner permission and never leaks other-restaurant admission', async () => {
    for (const actor of [editor, viewer, crypto.randomUUID()])
      await expect(listPreparedMenus(runtime, actor, venueId)).rejects.toMatchObject({
        status: 403,
      });
    await expect(listPreparedMenus(runtime, owner, other)).rejects.toMatchObject({ status: 403 });
    const [menu] = await listPreparedMenus(runtime, owner, venueId);
    expect(menu).toMatchObject({
      menuId: handoff.menuId,
      menuRevisionId: handoff.menuRevisionId,
      reviewVersion: 0,
      publicationVersion: 0,
      publishedRevisionId: null,
    });
  });
  it('pages 101 tied revisions under the current owner and approves the newest by exact ID', async () => {
    const venue = crypto.randomUUID();
    const menuId = crypto.randomUUID();
    await admin.query("INSERT INTO app_private.venues(id,name) VALUES($1,'Synthetic paged menu')", [
      venue,
    ]);
    await admin.query(
      "INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission) VALUES($1,$2,'owner')",
      [venue, owner],
    );
    await admin.query(
      `WITH history AS (
      INSERT INTO app_private.menu_review_subject(tenant_id,menu_id,menu_revision_id,content_approval_id,content_hash,asset_approval_id,asset_manifest_hash)
      SELECT $1,$2,gen_random_uuid(),gen_random_uuid(),repeat('b',64),gen_random_uuid(),repeat('a',64) FROM generate_series(1,101)
      RETURNING tenant_id,menu_id,menu_revision_id
    ) INSERT INTO app_private.public_menu_bundle(tenant_id,menu_id,menu_revision_id,bundle_url)
      SELECT tenant_id,menu_id,menu_revision_id,$3 FROM history`,
      [venue, menuId, handoff.bundleUrl],
    );
    const first = (await listPreparedMenus(runtime, owner, venue)).slice(0, 100);
    const after = { menuId, menuRevisionId: first[99]!.menuRevisionId };
    const rest = await listPreparedMenus(runtime, owner, venue, { after });
    expect(rest).toHaveLength(1);
    expect(new Set([...first, ...rest].map((item) => item.menuRevisionId)).size).toBe(101);
    const exact = { menuId, menuRevisionId: rest[0]!.menuRevisionId };
    expect(await listPreparedMenus(runtime, owner, venue, { exact })).toEqual(rest);
    await expect(listPreparedMenus(runtime, editor, venue, { exact })).rejects.toMatchObject({
      status: 403,
    });
    const newest = first[0]!;
    const approved = await approveMenuRevision(runtime, owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 0,
      menuId,
      menuRevisionId: newest.menuRevisionId,
      contentApprovalId: newest.contentApprovalId,
      assetApprovalId: newest.assetApprovalId,
    });
    expect(approved.approvalId).toBeTruthy();
  });

  it('pages other hosted publications once each, excluding the primary and withdrawn pointers', async () => {
    const venue = crypto.randomUUID();
    await admin.query("INSERT INTO app_private.venues(id,name) VALUES($1,'Synthetic archive')", [
      venue,
    ]);
    await admin.query(
      "INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission) VALUES($1,$2,'owner')",
      [venue, owner],
    );
    const ids = Array.from({ length: 35 }, () => crypto.randomUUID());
    for (const menuId of ids) {
      const menuRevisionId = crypto.randomUUID();
      const approvals = {
        contentApprovalId: crypto.randomUUID(),
        assetApprovalId: crypto.randomUUID(),
      };
      await admitMenuBundleHandoff(admin, {
        ...handoff,
        ...approvals,
        tenantId: venue,
        menuId,
        menuRevisionId,
        bundleUrl: `https://api.example.test${PREPARED_BUNDLE_PATH}/${venue}/${menuId}/${menuRevisionId}.json`,
      });
      const { approvalId } = await approveMenuRevision(runtime, owner, venue, {
        commandId: crypto.randomUUID(),
        expectedVersion: 0,
        menuId,
        menuRevisionId,
        ...approvals,
      });
      await publishMenu(runtime, owner, venue, {
        commandId: crypto.randomUUID(),
        expectedVersion: 0,
        menuId,
        approvalId,
      });
    }
    await withdrawMenu(runtime, owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 1,
      menuId: ids[1]!,
    });
    const actual = [];
    for await (const row of otherPreparedMenus(runtime, venue, ids[0]!, PREPARED_BUNDLE_PATH))
      actual.push(row.menuId);
    expect(actual).toEqual(ids.slice(2).sort());
  });

  it('supports preview → approval → publication → stable link, replay and withdrawal', async () => {
    const [menu] = await listPreparedMenus(runtime, owner, venueId);
    if (!menu) throw new Error('missing fixture');
    const approval = await approveMenuRevision(runtime, owner, venueId, {
      commandId: crypto.randomUUID(),
      expectedVersion: menu.reviewVersion,
      menuId: menu.menuId,
      menuRevisionId: menu.menuRevisionId,
      contentApprovalId: menu.contentApprovalId,
      assetApprovalId: menu.assetApprovalId,
    });
    const command = {
      commandId: crypto.randomUUID(),
      expectedVersion: menu.publicationVersion,
      menuId: menu.menuId,
      approvalId: approval.approvalId,
    };
    const publication = await publishMenu(runtime, owner, venueId, command);
    expect(await publishMenu(runtime, owner, venueId, command)).toEqual(publication);
    expect(await readDinerLink(runtime, owner, venueId, menu.menuId)).toMatchObject({
      path: expect.stringMatching(/^\/diner\/synthetic_preview_cafe/),
    });
    expect((await listPreparedMenus(runtime, owner, venueId))[0]).toMatchObject({
      reviewVersion: 1,
      publicationVersion: 1,
      publishedRevisionId: menu.menuRevisionId,
    });
    await expect(
      publishMenu(runtime, owner, venueId, { ...command, commandId: crypto.randomUUID() }),
    ).rejects.toMatchObject({ code: 'version_conflict' });
    await withdrawMenu(runtime, owner, venueId, {
      commandId: crypto.randomUUID(),
      expectedVersion: 1,
      menuId: menu.menuId,
    });
    expect((await listPreparedMenus(runtime, owner, venueId))[0]).toMatchObject({
      publicationVersion: 2,
      publishedRevisionId: null,
    });
    await admin.query(
      "UPDATE app_private.staff_membership SET permission='viewer' WHERE tenant_id=$1 AND actor_id=$2",
      [venueId, owner],
    );
    await expect(listPreparedMenus(runtime, owner, venueId)).rejects.toMatchObject({ status: 403 });
    await expect(publishMenu(runtime, owner, venueId, command)).rejects.toMatchObject({
      status: 403,
    });
  });
});
