import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// A static site: the GitHub tools run in the visitor's browser, so there is no server to build.
// `base` lets the same build serve from a GitHub Pages project path, such as /repo-explainer/.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  plugins: [react()],
});
