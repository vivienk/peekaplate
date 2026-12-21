import { createHash } from 'node:crypto';
import type { PublicPortion } from '@peekaplate/contracts';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

const rendererState = vi.hoisted(() => ({
  scene: undefined as THREE.Scene | undefined,
  canvas: undefined as unknown,
}));

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();
  class MockWebGLRenderer {
    domElement = rendererState.canvas;
    setPixelRatio = vi.fn();
    setSize = vi.fn();
    render = vi.fn((scene: THREE.Scene) => {
      rendererState.scene = scene;
    });
    dispose = vi.fn();
  }
  return { ...actual, WebGLRenderer: MockWebGLRenderer };
});

import {
  mountSurfaceReview,
  type PortionSurface,
  portionTiltCap,
  portionTiltStep,
} from './portion-surface';

const bgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>');
const fgBytes = Buffer.from('synthetic-webp-layer');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

type Listener = (event?: unknown) => void;

class FakeElement {
  tagName: string;
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  children: FakeElement[] = [];
  textContent = '';
  type = '';
  min = '';
  max = '';
  step = '';
  value = '';
  removed = false;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: FakeElement[]) {
    this.children.push(...nodes);
  }

  addEventListener(name: string, listener: Listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }

  dispatch(name: string, event: unknown = {}) {
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }

  remove() {
    this.removed = true;
  }
}

function makeSurface(motion?: PublicPortion['motion']): PortionSurface {
  const portion: PublicPortion = {
    schema_version: 1,
    dish_id: '11111111-1111-4111-8111-111111111111',
    dish_revision_id: '22222222-2222-4222-8222-222222222222',
    width: 64,
    height: 64,
    ...(motion ? { motion } : {}),
    layers: [
      {
        url: 'https://assets.example.test/bg.svg',
        sha256: sha(bgBytes),
        size_bytes: bgBytes.byteLength,
        depth: 0,
      },
      {
        url: 'https://assets.example.test/dish.webp',
        sha256: sha(fgBytes),
        size_bytes: fgBytes.byteLength,
        depth: 1,
      },
    ],
  };
  return {
    portion,
    layers: [
      `data:image/svg+xml;base64,${bgBytes.toString('base64')}`,
      `data:image/webp;base64,${fgBytes.toString('base64')}`,
    ],
    reviewToken: 'a'.repeat(64),
  };
}

function installDomMocks() {
  rendererState.scene = undefined;
  rendererState.canvas = new FakeElement('canvas');

  class FakeImage {
    src = '';
    naturalWidth = 64;
    naturalHeight = 64;
    async decode() {}
  }

  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('document', {
    createElement: (tag: string) => new FakeElement(tag),
  });

  return {
    getGroup: () => rendererState.scene?.children[0] as THREE.Group | undefined,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Screen 9 portion surface tilt cap', () => {
  it('derives the tilt cap from saved motion metadata with a 3° legacy fallback and 5° upper bound', () => {
    expect(portionTiltCap({ max_yaw_degrees: 3, max_pitch_degrees: 3 })).toBe(3);
    expect(portionTiltCap({ max_yaw_degrees: 5, max_pitch_degrees: 5 })).toBe(5);
    expect(portionTiltCap({ max_yaw_degrees: 7, max_pitch_degrees: 7 })).toBe(5);
    expect(portionTiltCap({ max_yaw_degrees: 0, max_pitch_degrees: 0 })).toBe(0);
    expect(portionTiltCap(undefined)).toBe(3);
  });

  it('caps the Screen 9 slider to -3..3 and clamps 5 down to 3 when motion is omitted on a legacy manifest', async () => {
    const { getGroup } = installDomMocks();
    const host = new FakeElement('div');
    const controller = new AbortController();
    const onReady = vi.fn();

    const dispose = await mountSurfaceReview(
      host as unknown as HTMLElement,
      makeSurface(undefined),
      controller.signal,
      onReady,
    );

    expect(onReady).toHaveBeenCalledWith(true);
    const slider = host.children[1]!.children[0]!;
    expect(slider.type).toBe('range');
    expect(slider.min).toBe('-3');
    expect(slider.max).toBe('3');

    slider.value = '5';
    slider.dispatch('input');
    expect(slider.value).toBe('3');
    expect(getGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(3));

    slider.value = '-5';
    slider.dispatch('input');
    expect(slider.value).toBe('-3');
    expect(getGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(-3));

    dispose();
  });

  it('falls back to step="any" when high-precision fractional caps do not exactly align to a decimal step', () => {
    expect(portionTiltStep(0.09999999999)).toBe('any');
    expect(portionTiltStep(2.4999999999)).toBe('any');
    expect(portionTiltStep(2.5000000001)).toBe('any');
    expect(portionTiltStep(2.5)).toBe('0.25');
    expect(portionTiltStep(0.25)).toBe('0.25');
    expect(portionTiltStep(0.1)).toBe('0.1');
    expect(portionTiltStep(3)).toBe('0.25');
    expect(portionTiltStep(5)).toBe('0.25');
  });

  it('caps the Screen 9 slider to -3..3 and clamps 5 down to 3 for saved 3° previews', async () => {
    const { getGroup } = installDomMocks();
    const host = new FakeElement('div');
    const controller = new AbortController();
    const onReady = vi.fn();

    const dispose = await mountSurfaceReview(
      host as unknown as HTMLElement,
      makeSurface({ max_yaw_degrees: 3, max_pitch_degrees: 3 }),
      controller.signal,
      onReady,
    );

    expect(onReady).toHaveBeenCalledWith(true);
    const label = host.children[1]!;
    const slider = label.children[0]!;
    expect(slider.type).toBe('range');
    expect(slider.min).toBe('-3');
    expect(slider.max).toBe('3');
    expect(slider.getAttribute('aria-label')).toBe('Tilt 2.5D review');

    slider.value = '5';
    slider.dispatch('input');
    expect(slider.value).toBe('3');
    expect(getGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(3));

    slider.value = '-5';
    slider.dispatch('input');
    expect(slider.value).toBe('-3');
    expect(getGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(-3));

    dispose();
  });

  it('allows -5..5 on the Screen 9 slider for saved 5° previews', async () => {
    const { getGroup } = installDomMocks();
    const host = new FakeElement('div');
    const controller = new AbortController();

    const dispose = await mountSurfaceReview(
      host as unknown as HTMLElement,
      makeSurface({ max_yaw_degrees: 5, max_pitch_degrees: 5 }),
      controller.signal,
      vi.fn(),
    );

    const slider = host.children[1]!.children[0]!;
    expect(slider.min).toBe('-5');
    expect(slider.max).toBe('5');

    slider.value = '5';
    slider.dispatch('input');
    expect(slider.value).toBe('5');
    expect(getGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(5));

    dispose();
  });

  it.each([2.5, 0.25])(
    'keeps neutral 0° on-grid for fractional %s° Screen 9 tilt caps',
    async (cap) => {
      const { getGroup } = installDomMocks();
      const host = new FakeElement('div');
      const controller = new AbortController();

      const dispose = await mountSurfaceReview(
        host as unknown as HTMLElement,
        makeSurface({ max_yaw_degrees: cap, max_pitch_degrees: cap }),
        controller.signal,
        vi.fn(),
      );

      const slider = host.children[1]!.children[0]!;
      expect(slider.min).toBe(String(-cap));
      expect(slider.max).toBe(String(cap));
      expect(slider.value).toBe('0');
      const step = Number(slider.step);
      expect(Number.isFinite(step) && step > 0).toBe(true);
      const zeroStepsFromMin = (0 - Number(slider.min)) / step;
      const maxStepsFromMin = (Number(slider.max) - Number(slider.min)) / step;
      expect(Math.abs(zeroStepsFromMin - Math.round(zeroStepsFromMin))).toBeLessThan(1e-9);
      expect(Math.abs(maxStepsFromMin - Math.round(maxStepsFromMin))).toBeLessThan(1e-9);
      expect(Math.round(maxStepsFromMin)).toBeGreaterThanOrEqual(2);

      slider.value = String(cap);
      slider.dispatch('input');
      expect(slider.value).toBe(String(cap));
      expect(getGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(cap));

      slider.value = '0';
      slider.dispatch('input');
      expect(slider.value).toBe('0');
      expect(getGroup()!.rotation.y).toBeCloseTo(0);

      dispose();
    },
  );

  it('falls back to step="any" for non-decimal fractional caps so 0° stays reachable', () => {
    expect(portionTiltStep(1 / 3)).toBe('any');
    expect(portionTiltStep(0.25)).toBe('0.25');
    expect(portionTiltStep(2.5)).toBe('0.25');
    expect(portionTiltStep(0)).toBe('1');
  });
});
