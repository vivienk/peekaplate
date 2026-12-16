import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { generateLunaArtwork } from './ingredient-artwork-luna';

const input = { label: 'maple syrup', apiKey: 'test-key', projectId: 'proj_test' };
const pngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC';
const image = { type: 'image_generation_call', status: 'completed', result: pngBase64 };
const completed = { status: 'completed', output: [{ type: 'reasoning' }, image] };

describe('Luna ingredient artwork adapter', () => {
  it('makes one scoped OpenAI request and returns exact PNG bytes for existing review', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(completed));
    const asset = await generateLunaArtwork({ ...input, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [endpoint, request] = fetchImpl.mock.calls[0]!;
    expect(endpoint).toBe('https://api.openai.com/v1/responses');
    expect(request).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: 'Bearer test-key', 'OpenAI-Project': 'proj_test' },
      signal: expect.any(AbortSignal),
    });
    const requestBody = JSON.parse(String(request?.body));
    expect(requestBody).toMatchObject({
      model: 'gpt-6-luna',
      input: expect.stringContaining('"maple syrup"'),
      store: false,
      parallel_tool_calls: false,
      max_tool_calls: 1,
      tool_choice: { type: 'image_generation' },
      tools: [
        {
          type: 'image_generation',
          model: 'gpt-image-2.5-flare',
          action: 'generate',
          background: 'transparent',
          output_format: 'png',
          size: '832x832',
          quality: 'low',
        },
      ],
    });
    expect(requestBody.tools).toHaveLength(1);
    const sha256 = createHash('sha256').update(Buffer.from(pngBase64, 'base64')).digest('hex');
    expect(asset).toEqual({
      label: input.label,
      status: 'needs_review',
      pngBase64,
      sha256,
      sourceAssetId: expect.stringMatching(/^[a-f0-9]{64}$/),
      styleVersion: 'figma-149-2169.v1',
      rightsConfirmed: true,
      recipe: expect.any(String),
    });
    expect(JSON.parse(asset.recipe)).toMatchObject({
      provider: 'openai',
      model: requestBody.model,
      imageTool: requestBody.tools[0],
      prompt: requestBody.input,
    });
    expect(asset.recipe).not.toContain(input.apiKey);
    expect(asset.recipe).not.toContain(input.projectId);
    expect(await generateLunaArtwork({ ...input, fetchImpl })).toEqual(asset);
  });

  it('accepts one finished image alongside an empty generating placeholder', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        status: 'completed',
        output: [image, { type: 'image_generation_call', status: 'generating', id: 'pending' }],
      }),
    );
    expect((await generateLunaArtwork({ ...input, fetchImpl })).pngBase64).toBe(pngBase64);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('rejects invalid credentials and labels before contacting OpenAI', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const override of [{ apiKey: undefined }, { projectId: 'bad' }, { label: 'Maple syrup' }])
      await expect(generateLunaArtwork({ ...input, ...override, fetchImpl })).rejects.toThrow(
        'Luna ingredient artwork unavailable',
      );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects incomplete, multiple, and malformed image results', async () => {
    for (const output of [
      { status: 'incomplete', output: [image] },
      { status: 'completed', output: [image, image] },
      { status: 'completed', output: [image, { ...image, status: 'generating' }] },
      { status: 'completed', output: [{ type: 'image_generation_call', status: 'generating' }] },
      { status: 'completed', output: [{ ...image, status: 'in_progress' }] },
      { status: 'completed', output: [{ ...image, result: 'YWJj' }] },
    ]) {
      const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(output));
      await expect(generateLunaArtwork({ ...input, fetchImpl })).rejects.toThrow(
        'Luna ingredient artwork unavailable',
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it('cancels an oversized streamed reply and does not retry', async () => {
    const cancel = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(500_000));
        },
        cancel,
      });
      return new Response(body);
    });
    await expect(generateLunaArtwork({ ...input, fetchImpl })).rejects.toThrow(
      'Luna ingredient artwork unavailable',
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('does not expose provider errors or retry unsuccessful requests', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response('private provider diagnostic', { status: 403 }),
    );
    await expect(generateLunaArtwork({ ...input, fetchImpl })).rejects.toMatchObject({
      message: 'Luna ingredient artwork unavailable',
      reason: 'openai_http_error',
      httpStatus: 403,
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'credit_balance_exhausted',
      'req_' + 'a'.repeat(32),
      'credit_balance_exhausted',
      'req_' + 'a'.repeat(32),
    ],
    ['private-provider-detail', 'untrusted-request-header', undefined, undefined],
  ])(
    'keeps only allowlisted provider diagnostics',
    async (code, requestId, expectedCode, expectedId) => {
      const fetchImpl = vi.fn<typeof fetch>(async () =>
        Response.json(
          { error: { code, message: 'private response body' } },
          {
            status: 429,
            headers: { 'x-request-id': requestId },
          },
        ),
      );
      await expect(generateLunaArtwork({ ...input, fetchImpl })).rejects.toMatchObject({
        message: 'Luna ingredient artwork unavailable',
        reason: 'openai_http_error',
        httpStatus: 429,
        errorCode: expectedCode,
        requestId: expectedId,
      });
      expect(fetchImpl).toHaveBeenCalledOnce();
    },
  );
});
