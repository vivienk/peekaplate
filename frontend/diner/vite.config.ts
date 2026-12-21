import { defineConfig } from 'vite';
import { dinerBudget } from '../../scripts/check-bundle.mjs';
import { localModelPlugin } from '../../scripts/local-model-proxy.mjs';

export default defineConfig({
  define: {
    'import.meta.env.VITE_PORTION_DEMO': JSON.stringify(
      process.env.PEEKAPLATE_PREVIEW_DEMOS === 'true',
    ),
  },
  plugins: [dinerBudget(), localModelPlugin()],
  optimizeDeps: { include: ['three', 'three/addons/loaders/GLTFLoader.js'] },
  build: {
    manifest: true,
    // three.js (three.module, ~720 kB, ~185 kB gzip) is one shared chunk for the lazy-loaded 3D
    // features: the published 3D model viewer (publishedModel3d.ts) and AR (portionAR.ts). Both are
    // imported on demand from portionPreview.ts, so menu load never fetches it. The initial-load
    // JS budget (150,000 B gzip) is enforced separately by dinerBudget().
    chunkSizeWarningLimit: 750,
  },
});
