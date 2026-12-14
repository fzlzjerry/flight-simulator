import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, vi } from 'vitest';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export function loadLocalModels() {
  beforeAll(() => {
    const context = new Proxy({
      getImageData: () => ({ data: new Uint8ClampedArray() }),
      measureText: (text: string) => ({ width: text.length * 7 }),
    }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    vi.stubGlobal('window', { innerHeight: 720 });
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }));
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(function (this: GLTFLoader, url) {
      const bytes = readFileSync(resolve('public', url.replace(/^\//, '')));
      return this.parseAsync(Uint8Array.from(bytes).buffer, '');
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}
