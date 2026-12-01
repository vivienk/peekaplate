import { createHash } from 'node:crypto';
import { ArtworkLabelSchema } from '@peekaplate/contracts';
import { z } from 'zod';
import { isOwnerAiProjectId, readOpenAiErrorCode } from './owner-ai/provider';

const responseLimit = 1_400_000;
const pngLimit = 1_000_000;
const model = 'gpt-6-luna';
const styleVersion = 'figma-149-2169.v1';

export class LunaArtworkFailure extends Error {
  constructor(
    readonly reason: 'openai_http_error' | 'openai_transport_error' | 'openai_invalid_response',
    readonly httpStatus: number | undefined,
    readonly requestId: string | undefined,
    readonly errorCode?: string,
  ) {
    super('Luna ingredient artwork unavailable');
  }
}
const imageTool = {
  type: 'image_generation',
  model: 'gpt-image-2.5-flare',
  action: 'generate',
  background: 'transparent',
  output_format: 'png',
  size: '832x832',
  quality: 'low',
} as const;

const responseSchema = z.object({
  status: z.literal('completed'),
  output: z.array(z.looseObject({ type: z.string() })),
});
const imageSchema = z.object({
  status: z.literal('completed'),
  result: z
    .string()
    .min(1)
    .max(Math.ceil(pngLimit / 3) * 4),
});

async function readBoundedResponse(response: Response) {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('Luna image request failed');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > responseLimit) throw new Error('Oversized Luna image response');
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return responseSchema.parse(JSON.parse(Buffer.concat(chunks, size).toString('utf8')));
}

export async function generateLunaArtwork({
  label,
  apiKey,
  projectId,
  fetchImpl = fetch,
}: {
  label: string;
  apiKey: string | undefined;
  projectId: string | undefined;
  fetchImpl?: typeof fetch;
}) {
  if (
    !ArtworkLabelSchema.safeParse(label).success ||
    !apiKey ||
    !projectId ||
    !isOwnerAiProjectId(projectId)
  )
    throw new Error('Luna ingredient artwork unavailable');

  const prompt =
    'Create one decorative ingredient illustration for PeekaPlate in the style of Figma ingredients ' +
    'set 149:2169. Use a clean silhouette, restrained flat or faceted shading, and muted natural ' +
    'colors readable at 24 pixels. Single centered subject with generous space on a transparent ' +
    'square canvas. No words, border, plate, background, or other objects. Ingredient: ' +
    JSON.stringify(label);
  const signal = AbortSignal.timeout(120_000);
  let response: Response | undefined;
  let requestId: string | undefined;

  try {
    response = await fetchImpl('https://api.openai.com/v1/responses', {
      method: 'POST',
      redirect: 'manual',
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'OpenAI-Project': projectId,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        input: prompt,
        tools: [imageTool],
        tool_choice: { type: imageTool.type },
        store: false,
        parallel_tool_calls: false,
        max_tool_calls: 1,
      }),
    });
    const candidateId = response.headers.get('x-request-id');
    requestId = candidateId && /^req_[a-f0-9]{32}$/.test(candidateId) ? candidateId : undefined;
    if (!response.ok) {
      const diagnosticsSignal = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
      const code = await readOpenAiErrorCode(response, diagnosticsSignal);
      throw new LunaArtworkFailure(
        'openai_http_error',
        response.status,
        requestId,
        code ?? undefined,
      );
    }
    const result = await readBoundedResponse(response);
    const calls = result.output.filter(({ type }) => type === 'image_generation_call');
    const images = calls.filter(({ status }) => status === 'completed');
    // A completed response can include an empty generating placeholder. It is
    // not another delivered image; never accept extra results or unknown states.
    if (
      images.length !== 1 ||
      calls.some(
        (call) => call.status !== 'completed' && (call.status !== 'generating' || 'result' in call),
      )
    )
      throw new Error('Expected one Luna image');
    const { result: pngBase64 } = imageSchema.parse(images[0]);
    const png = Buffer.from(pngBase64, 'base64');
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (
      png.length > pngLimit ||
      png.toString('base64') !== pngBase64 ||
      !png.subarray(0, 8).equals(pngSignature)
    )
      throw new Error('Invalid Luna image');

    const sha256 = createHash('sha256').update(png).digest('hex');
    const recipe = JSON.stringify({
      schemaVersion: 'luna-ingredient-artwork.v1',
      provider: 'openai',
      model,
      imageTool,
      label,
      styleVersion,
      prompt,
    });
    const sourceAssetId = createHash('sha256').update(recipe).update(sha256).digest('hex');
    return {
      label,
      status: 'needs_review' as const,
      sha256,
      pngBase64,
      sourceAssetId,
      styleVersion,
      rightsConfirmed: true as const,
      recipe,
    };
  } catch (error) {
    if (error instanceof LunaArtworkFailure) throw error;
    if (signal.aborted) throw new DOMException('Luna image request timed out', 'TimeoutError');
    throw new LunaArtworkFailure(
      response ? 'openai_invalid_response' : 'openai_transport_error',
      response?.status,
      requestId,
    );
  }
}
