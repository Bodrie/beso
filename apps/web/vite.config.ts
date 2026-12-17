import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const API_PROXY_TARGET = process.env.VITE_DEV_API_URL ?? 'http://localhost:3000';

// Same-origin in development and in `vite preview` (e2e): cookies stay first-party and CORS never applies.
const apiProxy = {
  '/api': { target: API_PROXY_TARGET, changeOrigin: false },
  '/socket.io': { target: API_PROXY_TARGET, ws: true },
};

// Long-lived framework code gets its own chunk so it caches across releases. The small runtimes
// every screen needs (the theme, lucide's icon factory but not the icons, the class-name
// helpers) ride with it: left to the bundler, they land in a chunk of their own whenever a lazy
// chunk's imports change shape, and the glue of one more initial file is what then breaks the
// first-paint budget.
const REACT_PACKAGES = [
  'react',
  'react-dom',
  'scheduler',
  'react-router',
  'next-themes',
  'clsx',
  'tailwind-merge',
];
// What the first paint needs of Radix for the navigation sheet (the dialog, its focus trap and
// scroll lock) and the button's variants. Lazy screens use the same modules, and the bundler
// cut them out of the entry into initial files of their own when the games screens arrived
// (2026-12-11: 24 files, 249.7 kB against a budget of 248). Pinned beside React they are one
// request and compress together: 18 files, 246.6 kB. Only modules the first paint really loads
// belong here; a primitive that lazy screens alone use would be added to every first visit.
const PINNED_WITH_REACT = [
  '@radix-ui/react-dialog',
  '@radix-ui/react-focus-scope',
  '@radix-ui/react-focus-guards',
  'react-remove-scroll',
  'react-remove-scroll-bar',
  'react-style-singleton',
  'use-callback-ref',
  'use-sidecar',
  'aria-hidden',
  'class-variance-authority',
];
const isIconRuntime = (id: string): boolean =>
  id.includes('/node_modules/lucide-react/') && !id.includes('/icons/');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  build: {
    rollupOptions: {
      output: {
        // Long-lived vendor chunks cache across releases; the app code changes far more often.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (REACT_PACKAGES.some((name) => id.includes(`/node_modules/${name}/`))) return 'react';
          if (isIconRuntime(id)) return 'react';
          // TanStack Query is on every page and changes as rarely: one chunk of its own, or
          // the bundler cuts its core into a new initial file whenever a lazy chunk's imports
          // change shape (seen with the passkey chunk, 2026-12-08: +0.4 kB of glue).
          if (id.includes('/node_modules/@tanstack/')) return 'query';
          if (PINNED_WITH_REACT.some((name) => id.includes(`/node_modules/${name}/`)))
            return 'react';
          if (id.includes('socket.io') || id.includes('engine.io')) return 'socket';
          return undefined;
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['e2e/**'],
    css: false,
    // Dialog flows type into several fields; on a loaded CI runner they can pass 5 s.
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
