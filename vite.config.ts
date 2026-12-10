import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Exclude workspace-only attachment screenshots under public/assets/aistudio
 * from production dist/ bundles and synced Android APKs without modifying public/.
 */
function excludeAiStudioAttachments(): Plugin {
  return {
    name: 'exclude-aistudio-attachments',
    apply: 'build',
    async closeBundle() {
      const target = path.resolve(process.cwd(), 'dist', 'assets', 'aistudio');
      await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), excludeAiStudioAttachments()],
  server: {
    hmr: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-firestore',
              test: /[\\/]node_modules[\\/]@firebase[\\/]firestore[\\/]/,
              priority: 35,
            },
            {
              name: 'vendor-firebase',
              test: /[\\/]node_modules[\\/](firebase|@firebase)[\\/]/,
              priority: 30,
            },
            {
              name: 'vendor-react',
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 25,
            },
            {
              name: 'vendor-ui',
              test: /[\\/]node_modules[\\/](lucide-react|prismjs|@capacitor)[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
