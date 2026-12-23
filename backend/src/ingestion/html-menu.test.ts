import { createHash } from 'node:crypto';
import { ReviewCandidateResultSchema } from '@peekaplate/contracts';
import { describe, expect, it, vi } from 'vitest';
import { type SafeFetchResult, safeFetch } from '../retrieval/fetcher';
import {
  persistStructuredHtmlMenu,
  retrieveStructuredHtmlMenu,
  structuredHtmlReviewResult,
} from './html-menu';
import type { DishDraftRow, MenuIngestionJobRow } from './repository';

vi.mock('../retrieval/fetcher', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../retrieval/fetcher')>()),
  safeFetch: vi.fn(),
}));
vi.mock('../owner-menu', () => ({
  withOwnerMenuTransaction: async (
    _client: unknown,
    _actor: string,
    _venue: string,
    work: () => Promise<unknown>,
  ) => work(),
}));

const venue = '00000000-0000-4000-8000-000000000123';
const website = 'https://restaurant.example/menu';
const html = `<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Menu","hasMenuItem":[
 {"@type":"MenuItem","name":"Miso Ramen","description":"Miso broth & noodles","offers":{"price":"18.50","priceCurrency":"USD"}},
 {"@type":"MenuItem","name":"Garlic Noodles"}]}
</script><nav>Privacy Policy</nav>`;

function source(content = html): SafeFetchResult {
  const bytes = new TextEncoder().encode(content);
  return {
    bytes,
    content,
    contentType: 'text/html; charset=utf-8',
    finalUrl: website,
    retrievedAt: '2026-11-16T20:00:00.000Z',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    redirectCount: 0,
    sizeBytes: bytes.length,
  };
}

function row(hash: string): MenuIngestionJobRow {
  return {
    id: '00000000-0000-4000-8000-000000000999',
    tenant_id: venue,
    source_type: 'url',
    source_url: website,
    source_hash: hash,
    source_storage_key: null,
    result_storage_key: null,
    idempotency_key: 'html-test-key-123456',
    status: 'queued',
    attempt_count: 0,
    max_attempts: 1,
    claim_token: null,
    lease_generation: '0',
    locked_at: null,
    locked_by: null,
    error_code: null,
    error_details: null,
    draft_count: 0,
    created_at: '2026-11-16T20:00:00.000Z',
    started_at: null,
    finished_at: null,
  };
}

describe('HTML MenuItem URL ingestion', () => {
  it('retrieves source-grounded dishes, not website navigation', async () => {
    vi.mocked(safeFetch).mockResolvedValueOnce(source());
    const found = await retrieveStructuredHtmlMenu(website);
    expect(found?.items).toEqual([
      {
        name: 'Miso Ramen',
        description: 'Miso broth & noodles',
        price: '18.50',
        currency: 'USD',
        sourceText: 'Miso Ramen — Miso broth & noodles — 18.50',
      },
      {
        name: 'Garlic Noodles',
        description: null,
        price: null,
        currency: null,
        sourceText: 'Garlic Noodles',
      },
    ]);
  });

  it.each([
    [html, 'jsonld_menu', 'html-jsonld'],
    [
      '<script>const MENU = [{items:[{name:"Miso Ramen",price:18.50},{name:"Garlic Noodles"}]}]</script>',
      'inline_menu_literal',
      'html-inline-menu',
    ],
  ])(
    'persists pending website drafts under the matching source kind',
    async (content, kind, suffix) => {
      vi.mocked(safeFetch).mockResolvedValueOnce(source(content));
      const found = await retrieveStructuredHtmlMenu(website);
      expect(found.kind).toBe(kind);
      const job = row(source(content).sha256);
      const calls: { sql: string; params?: unknown[] }[] = [];
      const client = {
        async query(sql: string, params?: unknown[]) {
          calls.push(params ? { sql, params } : { sql });
          if (sql.includes('INSERT INTO app_private.menu_ingestion_jobs'))
            return { rows: [job], rowCount: 1 };
          if (sql.includes('UPDATE app_private.menu_ingestion_jobs'))
            return {
              rows: [{ ...job, status: 'complete', draft_count: 2, source_uploaded: true }],
              rowCount: 1,
            };
          return {
            rows: [],
            rowCount: sql.includes('INSERT INTO app_private.dish_drafts') ? 1 : 0,
          };
        },
      };
      const saved = await persistStructuredHtmlMenu(
        client as never,
        'owner',
        venue,
        website,
        'html-test-key-123456',
        found!,
      );
      expect(saved.status).toBe('complete');
      const inserts = calls.filter((call) =>
        call.sql.includes('INSERT INTO app_private.dish_drafts'),
      );
      expect(inserts).toHaveLength(2);
      expect(inserts[0]?.params?.[5]).toBe('Miso Ramen');
      expect(inserts[1]?.params?.[5]).toBe('Garlic Noodles');
      expect(inserts[1]?.params?.[8]).toBeNull();
      expect(inserts[0]?.sql).toContain("'needs_review','pending'");
      expect(JSON.parse(inserts[0]?.params?.[12] as string)).toMatchObject({
        source_kind: kind,
        source_sha256: job.source_hash,
      });
      const complete = calls.find((call) =>
        call.sql.includes('UPDATE app_private.menu_ingestion_jobs'),
      );
      expect(complete?.params?.[2]).toBe(2);
      expect(JSON.parse(complete?.params?.[3] as string)).toMatchObject({ kind });
      expect(complete?.params?.[4]).toBe(`reports/${venue}/${job.id}/${suffix}`);
    },
  );

  it.each(['jsonld_menu', 'inline_menu_literal'])(
    'creates schema-valid Screen 9 candidates with %s evidence',
    (kind) => {
      const src = source();
      const job = {
        ...row(src.sha256),
        status: 'complete',
        draft_count: 1,
        started_at: '2026-11-16T20:00:00.000Z',
        finished_at: '2026-11-16T20:00:01.000Z',
        result_storage_key: `reports/${venue}/00000000-0000-4000-8000-000000000999/html-jsonld`,
        source_provenance: {
          kind,
          retrievedAt: '2026-11-16T20:00:00.000Z',
          sizeBytes: src.bytes.length,
        },
      } as MenuIngestionJobRow;
      const text = 'Miso Ramen — Miso broth & noodles — 18.50';
      const dish = {
        candidate_id: 'html-item-1',
        draft_index: 0,
        name: 'Miso Ramen',
        description: 'Miso broth & noodles',
        category: null,
        price_amount: '18.50',
        price_text: '18.50',
        price_currency: 'USD',
        ingredients: null,
        source_id: `sha256:${src.sha256}`,
        source_text: text,
        image_id: null,
        review_warnings: ['Review required'],
      } as DishDraftRow;
      const result = structuredHtmlReviewResult(job, [dish]);
      const checked = ReviewCandidateResultSchema.parse(result);
      expect(checked.segments[0]?.metadata.source_kind).toBe(kind);
      expect(checked.candidates[0]?.evidence[0]?.end).toBe(Array.from(text).length);
      expect(checked.candidates[0]?.missing_fields).toEqual(['category', 'ingredients']);
      expect(checked.candidates[0]?.original.status).toBe('needs_review');
      expect(() => structuredHtmlReviewResult(job, [])).toThrow('review_draft_mismatch');
    },
  );

  const taco = '{name:{en:"Taco 🌮",es:"Taco"},price:4,d:{es:"Tortilla<br>Frijoles &amp; salsa"}}';
  const menu = `const MENU = [{sec:"tacos",items:[${taco},{name:"Canned Soda",price:"2.50",currency:"MXN"}]}]`;

  it('imports grouped static rows with exact evidence and no inferred currency', async () => {
    vi.mocked(safeFetch).mockResolvedValueOnce(source(`<script>${menu}</script>`));
    const found = await retrieveStructuredHtmlMenu(website);
    expect(found.kind).toBe('inline_menu_literal');
    expect(found.items).toEqual([
      {
        name: 'Taco 🌮',
        description: 'Tortilla Frijoles & salsa',
        price: '4',
        currency: null,
        sourceText: taco,
      },
      {
        name: 'Canned Soda',
        description: null,
        price: '2.50',
        currency: 'MXN',
        sourceText: '{name:"Canned Soda",price:"2.50",currency:"MXN"}',
      },
    ]);
  });

  it('stores all-capital website dish names in readable case and keeps the printed evidence', async () => {
    const caps = `<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Menu","hasMenuItem":[
 {"@type":"MenuItem","name":"MISO RAMEN","offers":{"price":"18.50","priceCurrency":"USD"}},
 {"@type":"MenuItem","name":"BBQ Pork Bun"}]}
</script>`;
    vi.mocked(safeFetch).mockResolvedValueOnce(source(caps));
    const found = await retrieveStructuredHtmlMenu(website);
    expect(found.items.map((item) => item.name)).toEqual(['Miso Ramen', 'BBQ Pork Bun']);
    expect(found.items[0]!.sourceText).toContain('MISO RAMEN');
  });

  it('keeps a 160-character capital name as printed when readable case would make it longer', async () => {
    const longName = `ẞ${'A'.repeat(159)}`; // title case turns ẞ into SS: 161 characters
    const caps = `<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Menu","hasMenuItem":[{"@type":"MenuItem","name":"${longName}"}]}
</script>`;
    vi.mocked(safeFetch).mockResolvedValueOnce(source(caps));
    const found = await retrieveStructuredHtmlMenu(website);
    expect(found.items.map((item) => item.name)).toEqual([longName]);
    expect(Array.from(found.items[0]!.name)).toHaveLength(160);
  });

  it('keeps Schema.org evidence and linked files ahead of inline content', async () => {
    const inline = `<script>${menu}</script>`;
    vi.mocked(safeFetch).mockResolvedValueOnce(source(inline + html));
    expect((await retrieveStructuredHtmlMenu(website)).kind).toBe('jsonld_menu');
    vi.mocked(safeFetch).mockResolvedValueOnce(source(`${inline}<a href="/menu.pdf">Menu PDF</a>`));
    expect(await retrieveStructuredHtmlMenu(website)).toMatchObject({
      kind: null,
      items: [],
      fileUrls: ['https://restaurant.example/menu.pdf'],
    });
  });

  it.each([
    `<!-- <script>${menu}</script> -->`,
    `<template><script>${menu}</script></template>`,
    `<noscript><script>${menu}</script></noscript>`,
    `<textarea><script>${menu}</script></textarea>`,
    `<script src="">${menu}</script>`,
    `<script type="application/json">${menu}</script>`,
    `<script>// ${menu}\nconst actual = []</script>`,
    `<script>const html = \`${menu}\`; </script>`,
    '<script>const MENU = [{name:"static"}, {name: buildName()}];</script>',
    '<script>const MENU = [{get name() { return "dish" }}];</script>',
    '<script>const MENU = [{name:"first",name:"second"}];</script>',
    '<script>const MENU = [{name:"broken\\u0000"}];</script>',
    `<script>const MENU = [${Array(151).fill(taco).join(',')}];</script>`,
    `<script>${menu}</script><script>${menu}</script>`,
  ])('ignores inert, dynamic, over-limit or ambiguous data', async (content) => {
    vi.mocked(safeFetch).mockResolvedValueOnce(source(content));
    expect(await retrieveStructuredHtmlMenu(website)).toMatchObject({ kind: null, items: [] });
  });
});
