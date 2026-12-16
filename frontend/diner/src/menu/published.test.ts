import { sha256 } from '@peekaplate/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPublishedMenuSource,
  deliveryToMenu,
  parsePublishedDelivery,
  publicBundleToWire,
} from './published';

const validDelivery = {
  response: {
    schemaVersion: 1,
    venueId: '11111111-1111-4111-8111-111111111111',
    menuId: '22222222-2222-4222-8222-222222222222',
    menuRevisionId: '33333333-3333-4333-8333-333333333333',
    publicationId: '44444444-4444-4444-8444-444444444444',
    publicationHash: 'a'.repeat(64),
    availabilityVersion: 1,
    tier: 'T0',
    bundle: {
      url: 'https://example.test/bundle.json',
      contentHash: 'b'.repeat(64),
      assetManifestHash: 'c'.repeat(64),
    },
    menuToken: 'token',
    tokenExpiresAt: '2026-11-01T00:00:00.000Z',
  },
  content: {
    schema_version: 1,
    venue_id: '11111111-1111-4111-8111-111111111111',
    menu_id: '22222222-2222-4222-8222-222222222222',
    menu_revision_id: '33333333-3333-4333-8333-333333333333',
    restaurant: { name: 'Test Restaurant', logo: null },
    categories: [
      {
        category_id: '55555555-5555-4555-8555-555555555555',
        name: 'Breakfast',
        dishes: [
          {
            dish_id: '66666666-6666-4666-8666-666666666666',
            dish_revision_id: '77777777-7777-4777-8777-777777777777',
            complete: false,
          },
          {
            dish_id: '88888888-8888-4888-8888-888888888888',
            dish_revision_id: '99999999-9999-4999-8999-999999999999',
            complete: true,
            name: 'Toast',
            description: 'Toast',
            price: { amount: '1.00', currency: 'USD' },
            ingredients: [
              {
                ingredient_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                name: 'Bread',
                description: null,
              },
            ],
            allergens: null,
            dietary: ['vegan'],
            images: {
              card: { url: 'https://example.test/card.jpg', width: 1, height: 1, alt: 'card' },
              detail: {
                url: 'https://example.test/detail.jpg',
                width: 1,
                height: 1,
                alt: 'detail',
              },
            },
          },
        ],
      },
    ],
  },
};

validDelivery.response.bundle.contentHash = await sha256(JSON.stringify(validDelivery.content));

describe('published adapter', () => {
  it('carries the approved serving count through the published delivery loader', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    const dish = delivery.content.categories[0]!.dishes[1]!;
    if (!dish.complete) throw new Error('expected complete');
    dish.serving_count = 2;
    const result = deliveryToMenu(delivery);
    if (result.status !== 'ready') throw new Error('expected ready');
    expect(result.menu.categories[0]!.dishes[1]).toMatchObject({ servingCount: 2 });
  });
  it('maps a text-only published dish (no photo) to a dish without images', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    const dish = delivery.content.categories[0]!.dishes[1]!;
    if (!dish.complete) throw new Error('expected complete');
    dish.images = null;
    const result = deliveryToMenu(delivery);
    if (result.status !== 'ready') throw new Error('expected ready');
    expect(result.menu.categories[0]!.dishes[1]).toMatchObject({ images: null });
  });
  it('validates a valid delivery', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    expect(delivery.response.publicationId).toBe('44444444-4444-4444-8444-444444444444');
  });

  it('maps a valid delivery into the internal menu', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    const result = deliveryToMenu(delivery);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('expected ready');
    expect(result.menu.source).toBe('published');
    expect(result.menu.notice).toBeNull();
  });

  it('rejects an unknown key', () => {
    const invalid = structuredClone(validDelivery) as Record<string, unknown>;
    (invalid.content as Record<string, unknown>).unknown_field = true;
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('rejects a missing alt', () => {
    const invalid = structuredClone(validDelivery) as any;
    invalid.content.categories[0].dishes[1].images.card.alt = '';
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('rejects a non-https image URL', () => {
    const invalid = structuredClone(validDelivery) as any;
    invalid.content.categories[0].dishes[1].images.card.url = 'http://example.test/card.jpg';
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('rejects a duplicate dish ID', () => {
    const invalid = structuredClone(validDelivery) as any;
    invalid.content.categories[0].dishes[1].dish_id =
      invalid.content.categories[0].dishes[0].dish_id;
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('rejects a missing price', () => {
    const invalid = structuredClone(validDelivery) as any;
    delete invalid.content.categories[0].dishes[1].price;
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('rejects a missing currency', () => {
    const invalid = structuredClone(validDelivery) as any;
    delete invalid.content.categories[0].dishes[1].price.currency;
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('rejects a missing ingredients array', () => {
    const invalid = structuredClone(validDelivery) as any;
    delete invalid.content.categories[0].dishes[1].ingredients;
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('rejects an invalid currency', () => {
    const invalid = structuredClone(validDelivery) as any;
    invalid.content.categories[0].dishes[1].price.currency = 'usd';
    expect(() => parsePublishedDelivery(invalid)).toThrow();
  });

  it('maps allergens null to an omitted allergen list', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    const result = deliveryToMenu(delivery);
    if (result.status !== 'ready') throw new Error('expected ready');
    const dish = result.menu.categories[0]?.dishes[1];
    if (!dish || dish.kind !== 'complete') throw new Error('expected complete');
    expect(dish.allergens).toEqual([]);
    expect(dish.allergensConfirmed).toBe(false);
  });

  it('keeps a reviewed empty list distinct from an unconfirmed list on published dishes', () => {
    const source = structuredClone(validDelivery);
    Object.assign(source.content.categories[0]!.dishes[1]!, { allergens: [] });
    const result = deliveryToMenu(parsePublishedDelivery(source));
    if (result.status !== 'ready') throw new Error('expected ready');
    expect(result.menu.categories[0]?.dishes[1]).toMatchObject({
      allergens: [],
      allergensConfirmed: true,
    });
  });

  it('maps dietary codes to display values', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    const result = deliveryToMenu(delivery);
    if (result.status !== 'ready') throw new Error('expected ready');
    const dish = result.menu.categories[0]?.dishes[1];
    if (!dish || dish.kind !== 'complete') throw new Error('expected complete');
    expect(dish.dietary).toEqual(['Vegan']);
  });

  it('keeps publicBundleToWire as the single mapping', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    const wire = publicBundleToWire(delivery.content);
    expect(wire.venue_id).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('treats a complete dish with empty ingredients as incomplete placeholder', () => {
    const delivery = parsePublishedDelivery(validDelivery);
    const secondDish = delivery.content.categories[0]?.dishes[1];
    if (!secondDish || !secondDish.complete) throw new Error('expected complete dish at index 1');
    secondDish.ingredients = [];
    const result = deliveryToMenu(delivery);
    if (result.status !== 'ready') throw new Error('expected ready');
    const dish = result.menu.categories[0]?.dishes[1];
    expect(dish?.kind).toBe('incomplete');
    expect(dish).not.toHaveProperty('name');
    expect(dish).not.toHaveProperty('price');
  });
});

describe('published source (mocked fetch)', () => {
  const V = validDelivery.response.venueId;
  const M = validDelivery.response.menuId;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const make = (handler: (url: string) => Response | Promise<Response>) =>
    createPublishedMenuSource({
      apiBase: 'https://api.example.test/',
      venueId: V,
      menuId: M,
      fetcher: (async (input: RequestInfo | URL) => handler(String(input))) as typeof fetch,
    });
  const ok = (url: string) =>
    url.includes('/public/venues/') ? reply(validDelivery.response) : reply(validDelivery.content);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('accepts exact fetched bytes with the real shared verifier by default', async () => {
    const bytes = JSON.stringify(validDelivery.content);
    const response = structuredClone(validDelivery.response);
    response.bundle.contentHash = await sha256(bytes);
    const onDelivery = vi.fn();
    const source = createPublishedMenuSource({
      apiBase: 'https://api.example.test',
      venueId: V,
      menuId: M,
      onDelivery,
      fetcher: (async (input: RequestInfo | URL) =>
        String(input).includes('/public/venues/')
          ? reply(response)
          : new Response(bytes)) as typeof fetch,
    });
    expect((await source.load()).status).toBe('ready');
    expect(onDelivery).toHaveBeenCalledOnce();
  });

  it('fetches the pointer, then the bundle, and returns a ready published menu', async () => {
    const urls: string[] = [];
    const result = await make((url) => {
      urls.push(url);
      return ok(url);
    }).load();
    expect(urls).toEqual([
      `https://api.example.test/public/venues/${V}/menus/${M}`,
      'https://example.test/bundle.json',
    ]);
    expect(result.status).toBe('ready');
  });

  it('fails closed when the published digest does not match', async () => {
    const source = createPublishedMenuSource({
      apiBase: 'https://api.example.test',
      venueId: V,
      menuId: M,
      fetcher: (async (input: RequestInfo | URL) =>
        String(input).includes('/public/venues/')
          ? reply({
              ...validDelivery.response,
              bundle: { ...validDelivery.response.bundle, contentHash: '0'.repeat(64) },
            })
          : reply(validDelivery.content)) as typeof fetch,
    });
    expect((await source.load()).status).toBe('error');
  });

  it('maps a 404 to unavailable', async () => {
    expect((await make(() => reply({ error: 'not_found' }, 404)).load()).status).toBe(
      'unavailable',
    );
  });

  it('maps a server error to error', async () => {
    expect((await make(() => reply({}, 500)).load()).status).toBe('error');
  });

  it('maps a failed network request to error when the browser is online', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    const source = make(() => {
      throw new TypeError('Failed to fetch');
    });
    expect((await source.load()).status).toBe('error');
  });

  it('maps a failed network request to offline when the browser reports offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const source = make(() => {
      throw new TypeError('Failed to fetch');
    });
    expect((await source.load()).status).toBe('offline');
  });

  it('rejects a bundle with an unknown key', async () => {
    const bad = { ...validDelivery.content, unknown_field: true };
    const result = await make((url) =>
      url.includes('/public/venues/') ? reply(validDelivery.response) : reply(bad),
    ).load();
    expect(result.status).toBe('error');
  });

  it('rejects a response for a different menu', async () => {
    const other = { ...validDelivery.response, menuId: '99999999-9999-4999-8999-999999999990' };
    const result = await make((url) =>
      url.includes('/public/venues/') ? reply(other) : reply(validDelivery.content),
    ).load();
    expect(result.status).toBe('error');
  });

  it.each(['reformatted', 'tampered', 'utf8', 'json', 'schema', 'identity'])(
    'rejects %s bytes before exposing a token',
    async (kind) => {
      const response = structuredClone(validDelivery.response);
      let body: string | Uint8Array = JSON.stringify(validDelivery.content, null, 2);
      if (kind === 'tampered')
        body = JSON.stringify(validDelivery.content).replace('Toast', 'Changed');
      if (kind === 'utf8') body = new Uint8Array([0xff]);
      if (kind === 'json') body = '{';
      if (kind === 'schema')
        body = JSON.stringify({ ...validDelivery.content, private_field: true });
      if (kind === 'identity')
        body = JSON.stringify({ ...validDelivery.content, menu_revision_id: V });
      if (!['reformatted', 'tampered'].includes(kind))
        response.bundle.contentHash = await sha256(body);
      const onDelivery = vi.fn();
      const source = createPublishedMenuSource({
        apiBase: 'https://api.example.test',
        venueId: V,
        menuId: M,
        onDelivery,
        fetcher: (async (input: RequestInfo | URL) =>
          String(input).includes('/public/venues/')
            ? reply(response)
            : new Response(body as BodyInit)) as typeof fetch,
      });
      expect((await source.load()).status).toBe('error');
      expect(onDelivery).not.toHaveBeenCalled();
    },
  );

  it('reports the token, expiry and publication id after a successful load', async () => {
    const seen: unknown[] = [];
    const source = createPublishedMenuSource({
      apiBase: 'https://api.example.test',
      venueId: V,
      menuId: M,
      fetcher: (async (input: RequestInfo | URL) => ok(String(input))) as typeof fetch,
      onDelivery: (info) => seen.push(info),
    });
    expect((await source.load()).status).toBe('ready');
    expect(seen).toEqual([
      {
        token: 'token',
        expiresAt: Date.parse('2026-11-01T00:00:00.000Z'),
        publicationId: '44444444-4444-4444-8444-444444444444',
      },
    ]);
  });
});
