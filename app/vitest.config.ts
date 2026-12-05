import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Separate from `vite.config.ts` on purpose: that config sets `root: 'src/client'`
 * and loads the React and Tailwind plugins, none of which apply to the server-side
 * pure functions under test here.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
