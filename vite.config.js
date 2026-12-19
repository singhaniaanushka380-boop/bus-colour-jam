import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

// One id per deployed commit: Vercel (web) and the GitHub Action (Android) both build the same commit, so they get the same id.
const BUILD_ID = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || String(Date.now());
const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const ANDROID_URL = process.env.ANDROID_UPDATE_URL || 'https://github.com/singhaniaanushka380-boop/bus-colour-jam/releases/download/latest-apk/app-release.apk';

/** Writes dist/version.json - the game fetches it on start to learn whether a newer build is live. */
const versionFile = () => ({
  name: 'bcj-version-file',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID, version: VERSION, androidUrl: ANDROID_URL }) });
  },
});

// Relative base keeps every asset path valid on Vercel (root domain) and on sub-path hosts.
export default defineConfig({
  base: './',
  plugins: [versionFile()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID), __APP_VERSION__: JSON.stringify(VERSION) },
  // HMR is pinned to localhost so the live-reload WebSocket does not break behind VPNs/proxies/IPv6 quirks.
  // To test on a phone, run: npm run dev -- --host
  server: { port: 5173, hmr: { host: 'localhost' } },
  preview: { host: true, port: 4173 },
  build: {
    target: 'es2018',
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        // Phaser and Three.js are large and rarely changes: keep it in its own long-cached chunk.
        manualChunks: { phaser: ['phaser'], three: ['three'] },
      },
    },
  },
});
