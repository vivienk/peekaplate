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
    xr = { enabled: false, setReferenceSpaceType: vi.fn(), setSession: vi.fn() };
    setPixelRatio = vi.fn();
    setClearColor = vi.fn();
    setSize = vi.fn();
    setAnimationLoop = vi.fn((cb: ((time: number, frame?: unknown) => void) | null) => {
      if (cb) cb(0);
    });
    render = vi.fn((scene: THREE.Scene) => {
      rendererState.scene = scene;
    });
    dispose = vi.fn();
  }
  return { ...actual, WebGLRenderer: MockWebGLRenderer };
});

import { bindPortionAR } from './portionAR';

type Listener = (event?: unknown) => void;

class FakeNode {
  tagName: string;
  className = '';
  textContent = '';
  type = '';
  min = '';
  max = '';
  step = '';
  value = '';
  disabled = false;
  hidden = false;
  muted = false;
  src = '';
  alt = '';
  srcObject: unknown = null;
  isConnected = true;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  children: FakeNode[] = [];
  classList = {
    classes: new Set<string>(),
    add: (...names: string[]) => {
      for (const name of names) this.classList.classes.add(name);
    },
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classList.classes.has(name);
      if (next) this.classList.classes.add(name);
      else this.classList.classes.delete(name);
      return next;
    },
  };
  private _innerHTML = '';
  private _refs = new Map<string, FakeNode>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    const tiltMatch = html.match(
      /<input[^>]*aria-label="Tilt dish"[^>]*min="([^"]+)"[^>]*max="([^"]+)"[^>]*step="([^"]+)"[^>]*value="([^"]+)"/,
    );
    const make = (tag: string, selector: string, init?: (node: FakeNode) => void) => {
      const node = new FakeNode(tag);
      init?.(node);
      this._refs.set(selector, node);
      return node;
    };
    make('video', 'video');
    make('div', '.pp-ar__canvas');
    make('header', '.pp-ar__header');
    make('div', '.pp-ar__panel');
    make('p', '.pp-ar__message');
    make('p', '.pp-ar__scale-status');
    make('span', '[data-rotation-label]', (n) => {
      n.textContent = 'Tilt dish';
    });
    for (const action of ['close', 'landscape', 'original', 'start', 'place', 'reset', 'mode']) {
      make('button', `[data-action="${action}"]`);
    }
    make('input', '[aria-label="Tilt dish"]', (n) => {
      n.type = 'range';
      n.min = tiltMatch?.[1] ?? '';
      n.max = tiltMatch?.[2] ?? '';
      n.step = tiltMatch?.[3] ?? '';
      n.value = tiltMatch?.[4] ?? '0';
      n.disabled = true;
      n.setAttribute('aria-label', 'Tilt dish');
    });
    make('input', '[aria-label="Visual size"]', (n) => {
      n.type = 'range';
      n.min = '50';
      n.max = '150';
      n.value = '100';
      n.disabled = true;
    });
  }

  querySelector(selector: string) {
    return this._refs.get(selector) ?? null;
  }

  querySelectorAll(selector: string) {
    if (selector.includes('.pp-ar__header')) {
      return [this._refs.get('.pp-ar__header')!];
    }
    return [];
  }

  closest() {
    return new FakeNode('label');
  }

  getBoundingClientRect() {
    return { width: 390, height: 844, top: 0, bottom: 56, left: 0, right: 390 };
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: FakeNode[]) {
    this.children.push(...nodes);
  }

  prepend(...nodes: FakeNode[]) {
    this.children.unshift(...nodes);
  }

  addEventListener(name: string, listener: Listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }

  removeEventListener(name: string, listener: Listener) {
    const list = this.listeners.get(name);
    if (!list) return;
    this.listeners.set(
      name,
      list.filter((entry) => entry !== listener),
    );
  }

  dispatch(name: string, event: unknown = {}) {
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }

  showModal() {}
  close() {}
  focus() {}
  remove() {}
  setPointerCapture() {}
}

function installEnvironment() {
  const body = new FakeNode('body');
  let dialog: FakeNode | undefined;
  rendererState.scene = undefined;
  rendererState.canvas = new FakeNode('canvas');

  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('screen', { orientation: {} });
  vi.stubGlobal('navigator', { mediaDevices: undefined, xr: undefined });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('document', {
    hidden: false,
    body,
    createElement: (tag: string) => {
      const node = new FakeNode(tag);
      if (tag === 'dialog') dialog = node;
      return node;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });

  return {
    getDialog: () => dialog!,
    getContentGroup: () => {
      const anchor = rendererState.scene?.children.find((child) => child instanceof THREE.Group);
      return anchor?.children[0] as THREE.Group | undefined;
    },
  };
}

function fakeImage(): HTMLImageElement {
  return { complete: true, naturalWidth: 64, naturalHeight: 64 } as unknown as HTMLImageElement;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('camera AR tilt slider cap', () => {
  it('caps the camera slider to -3..3 and clamps 5 down to 3 for saved 3° previews', async () => {
    const env = installEnvironment();
    const controls = new FakeNode('div');
    const image = fakeImage();
    const ar = bindPortionAR(
      controls as unknown as HTMLElement,
      () => image,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        layers: () => [{ image, depth: 1 }],
        motion: { max_yaw_degrees: 3, max_pitch_degrees: 3 },
      },
    );

    ar.show();
    await Promise.resolve();

    const slider = env.getDialog().querySelector('[aria-label="Tilt dish"]')!;
    expect(slider.min).toBe('-3');
    expect(slider.max).toBe('3');
    expect(slider.disabled).toBe(false);

    slider.value = '5';
    slider.dispatch('input');
    expect(slider.value).toBe('3');
    expect(env.getContentGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(3));

    slider.value = '-5';
    slider.dispatch('input');
    expect(slider.value).toBe('-3');
    expect(env.getContentGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(-3));

    ar.dispose();
  });

  it('caps the camera slider to -3..3 and clamps 5 down to 3 when motion is omitted on a legacy manifest', async () => {
    const env = installEnvironment();
    const controls = new FakeNode('div');
    const image = fakeImage();
    const ar = bindPortionAR(
      controls as unknown as HTMLElement,
      () => image,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        layers: () => [{ image, depth: 1 }],
      },
    );

    ar.show();
    await Promise.resolve();

    const slider = env.getDialog().querySelector('[aria-label="Tilt dish"]')!;
    expect(slider.min).toBe('-3');
    expect(slider.max).toBe('3');
    expect(slider.disabled).toBe(false);

    slider.value = '5';
    slider.dispatch('input');
    expect(slider.value).toBe('3');
    expect(env.getContentGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(3));

    slider.value = '-5';
    slider.dispatch('input');
    expect(slider.value).toBe('-3');
    expect(env.getContentGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(-3));

    ar.dispose();
  });

  it('allows -5..5 on the camera slider for saved 5° previews', async () => {
    const env = installEnvironment();
    const controls = new FakeNode('div');
    const image = fakeImage();
    const ar = bindPortionAR(
      controls as unknown as HTMLElement,
      () => image,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        layers: () => [{ image, depth: 1 }],
        motion: { max_yaw_degrees: 5, max_pitch_degrees: 5 },
      },
    );

    ar.show();
    await Promise.resolve();

    const slider = env.getDialog().querySelector('[aria-label="Tilt dish"]')!;
    expect(slider.min).toBe('-5');
    expect(slider.max).toBe('5');

    slider.value = '5';
    slider.dispatch('input');
    expect(slider.value).toBe('5');
    expect(env.getContentGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(5));

    ar.dispose();
  });

  it.each([2.5, 0.25])(
    'keeps neutral 0° on-grid for fractional %s° camera tilt caps',
    async (cap) => {
      const env = installEnvironment();
      const controls = new FakeNode('div');
      const image = fakeImage();
      const ar = bindPortionAR(
        controls as unknown as HTMLElement,
        () => image,
        () => undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          layers: () => [{ image, depth: 1 }],
          motion: { max_yaw_degrees: cap, max_pitch_degrees: cap },
        },
      );

      ar.show();
      await Promise.resolve();

      const slider = env.getDialog().querySelector('[aria-label="Tilt dish"]')!;
      expect(slider.min).toBe(String(-cap));
      expect(slider.max).toBe(String(cap));
      expect(slider.value).toBe('0');
      const step = Number(slider.step);
      expect(Number.isFinite(step) && step > 0).toBe(true);
      // Native <input type="range"> steps start at min (-cap); neutral 0 and +cap must be on-grid.
      const zeroStepsFromMin = (0 - Number(slider.min)) / step;
      const maxStepsFromMin = (Number(slider.max) - Number(slider.min)) / step;
      expect(Math.abs(zeroStepsFromMin - Math.round(zeroStepsFromMin))).toBeLessThan(1e-9);
      expect(Math.abs(maxStepsFromMin - Math.round(maxStepsFromMin))).toBeLessThan(1e-9);
      expect(Math.round(maxStepsFromMin)).toBeGreaterThanOrEqual(2);

      slider.value = String(cap);
      slider.dispatch('input');
      expect(slider.value).toBe(String(cap));
      expect(env.getContentGroup()!.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(cap));

      slider.value = '0';
      slider.dispatch('input');
      expect(slider.value).toBe('0');
      expect(env.getContentGroup()!.rotation.y).toBeCloseTo(0);

      ar.dispose();
    },
  );
});
