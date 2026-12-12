import { type AngleEnv, angleRoute } from './portion-angle-provider';

export { PortionAngleGenerator } from './portion-angle-provider';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lS8AAAAASUVORK5CYII=';
// Synthetic provider only; exercise the actual DO, SQL transactions and R2 in workerd.
export default {
  async fetch(request: Request, env: AngleEnv) {
    globalThis.fetch = async (input, init) => {
      const outgoing = new Request(input, init);
      if (outgoing.url !== 'https://openrouter.ai/api/v1/images' || outgoing.redirect !== 'manual')
        throw new Error('Unexpected outbound request');
      // A test may ask the synthetic provider to refuse with a given HTTP status.
      if (request.headers.get('x-test-provider-refusal') === 'uncertain')
        throw new Error('synthetic network interruption');
      const refusal = Number(request.headers.get('x-test-provider-refusal'));
      if (refusal) return new Response('synthetic refusal', { status: refusal });
      return Response.json({ data: [{ b64_json: image, media_type: 'image/png' }] });
    };
    return angleRoute(request, env);
  },
};
