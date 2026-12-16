import { createHash } from 'node:crypto';
import type { Client } from 'pg';
import type { Bindings } from './index';
import { generateNextCandidate } from './ingredient-artwork-generation';

// Real Worker request construction, synthetic provider/storage/database only.
export default {
  async fetch(request: Request) {
    const redirectHop = new URL(request.url).searchParams.get('redirect');
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC';
    const sha256 = createHash('sha256').update(Buffer.from(pngBase64, 'base64')).digest('hex');
    let status = 'generating';
    let stored = 0;
    const hops: string[] = [];
    const db = {
      query: async (sql: string) => {
        if (sql.includes('ingredient_artwork_attempts_today')) return { rows: [{ count: 0 }] };
        if (sql.includes('AS per_job')) return { rows: [{ per_job: 0, per_day: 0 }] };
        if (sql.includes('SELECT g.id,g.label,g.status,g.expected_version,g.job_id'))
          return {
            rows: [
              {
                id: '33333333-3333-4333-8333-333333333333',
                label: 'chips',
                status: 'failed',
                expected_version: 0,
                job_id: null,
              },
            ],
          };
        if (sql.includes("SET status='needs_review'")) status = 'needs_review';
        if (sql.includes("SET status='failed'")) status = 'failed';
        return { rows: [] };
      },
    } as unknown as Client;
    const fetcher: typeof fetch = async (input, init) => {
      // Node fetch mocks miss invalid modes rejected before any actual outbound call.
      const outbound = new Request(input, init);
      const hop = new URL(outbound.url).hostname === 'api.openai.com' ? 'provider' : 'validation';
      hops.push(hop);
      if (outbound.redirect !== 'manual') throw new Error('Unsafe redirect mode');
      if (redirectHop === hop)
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://never-follow.invalid' },
        });
      return hop === 'provider'
        ? Response.json({
            status: 'completed',
            output: [{ type: 'image_generation_call', status: 'completed', result: pngBase64 }],
          })
        : Response.json({ sha256 });
    };
    await generateNextCandidate(
      db,
      null,
      '11111111-1111-4111-8111-111111111111',
      null,
      {
        EXTRACTION_SERVICE_URL: 'https://processor.example',
        EXTRACTION_SERVICE_SECRET: 'synthetic-service-secret',
        OWNER_AI_OPENAI_API_KEY: 'synthetic-key',
        OWNER_AI_OPENAI_PROJECT_ID: 'proj_synthetic',
        INGREDIENT_ARTWORK_BUCKET: {
          get: async () => null,
          put: async () => {
            stored++;
          },
        },
      } as unknown as Bindings,
      fetcher,
      new Set(['chips']),
    );
    return Response.json({ status, stored, hops });
  },
};
