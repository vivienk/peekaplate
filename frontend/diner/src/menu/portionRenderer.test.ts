import type { PublicPortion } from '@peekaplate/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./portionAssets', () => ({
  readLayer: vi.fn(async () => new Blob(['synthetic'], { type: 'image/png' })),
  retryDelay: vi.fn(async () => {}),
}));

import { mount } from './portionRenderer';

class FakeElement {
  tagName: string;
  className = '';
  width = 0;
  height = 0;
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  removed = false;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  append(...nodes: FakeElement[]) {
    this.children.push(...nodes);
  }

  remove() {
    this.removed = true;
  }

  getContext() {
    return { drawImage: vi.fn() };
  }

  toBlob(callback: (blob: Blob | null) => void) {
    callback(new Blob(['flattened'], { type: 'image/png' }));
  }
}

class FakeImage {
  alt = '';
  draggable = true;
  naturalWidth = 64;
  naturalHeight = 64;
  style: Record<string, string> = {};
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private _src = '';

  get src() {
    return this._src;
  }

  set src(value: string) {
    this._src = value;
    queueMicrotask(() => this.onload?.());
  }

  removeAttribute(name: string) {
    if (name === 'src') this._src = '';
  }

  async decode() {}
}

function makeManifest(motion?: PublicPortion['motion']): PublicPortion {
  return {
    schema_version: 1,
    dish_id: '11111111-1111-4111-8111-111111111111',
    dish_revision_id: '22222222-2222-4222-8222-222222222222',
    width: 64,
    height: 64,
    ...(motion ? { motion } : {}),
    layers: [
      {
        url: 'https://assets.example.test/bg.svg',
        sha256: 'a'.repeat(64),
        size_bytes: 64,
        depth: 0,
      },
      {
        url: 'https://assets.example.test/dish.webp',
        sha256: 'b'.repeat(64),
        size_bytes: 64,
        depth: 1,
      },
    ],
  };
}

function installDomMocks() {
  let urlSeq = 0;
  vi.stubGlobal('CSS', { supports: () => true });
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('document', {
    createElement: (tag: string) => new FakeElement(tag),
  });
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-${++urlSeq}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('diner card portionRenderer tilt caps', () => {
  it('defaults to ±3° when motion is omitted on a valid legacy manifest', async () => {
    installDomMocks();
    const host = new FakeElement('div');
    const controller = new AbortController();
    const renderer = await mount(
      host as unknown as HTMLElement,
      makeManifest(undefined),
      controller.signal,
    );

    const card = host.children[0]!;
    renderer.update(1, 1);
    expect(card.style.transform).toBe('perspective(900px) rotateX(-3deg) rotateY(3deg)');

    renderer.update(-1, -1);
    expect(card.style.transform).toBe('perspective(900px) rotateX(3deg) rotateY(-3deg)');

    renderer.dispose();
  });

  it('retains ±5° as the upper bound for explicit motion metadata', async () => {
    installDomMocks();
    const host = new FakeElement('div');
    const controller = new AbortController();
    const renderer = await mount(
      host as unknown as HTMLElement,
      makeManifest({ max_yaw_degrees: 5, max_pitch_degrees: 5 }),
      controller.signal,
    );

    const card = host.children[0]!;
    renderer.update(1, 1);
    expect(card.style.transform).toBe('perspective(900px) rotateX(-5deg) rotateY(5deg)');

    renderer.update(-1, -1);
    expect(card.style.transform).toBe('perspective(900px) rotateX(5deg) rotateY(-5deg)');

    renderer.dispose();
  });

  it('respects explicit ±3° motion metadata', async () => {
    installDomMocks();
    const host = new FakeElement('div');
    const controller = new AbortController();
    const renderer = await mount(
      host as unknown as HTMLElement,
      makeManifest({ max_yaw_degrees: 3, max_pitch_degrees: 3 }),
      controller.signal,
    );

    const card = host.children[0]!;
    renderer.update(1, 1);
    expect(card.style.transform).toBe('perspective(900px) rotateX(-3deg) rotateY(3deg)');

    renderer.dispose();
  });
});
