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
    // three.js (~720 kB) is a lazy chunk loaded only when AR opens (portionPreview.ts imports
    // ./portionAR on demand). The initial-load budget is enforced separately by dinerBudget().
    chunkSizeWarningLimit: 750,
  },
});
