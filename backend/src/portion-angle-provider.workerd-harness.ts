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
      if (request.headers.get('x-test-provider-failure') === '1')
        return new Response('synthetic unavailable', { status: 503 });
      return Response.json({ data: [{ b64_json: image, media_type: 'image/png' }] });
    };
    return angleRoute(request, env);
  },
};
