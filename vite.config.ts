import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';
import path from 'path';
import { componentTagger } from 'lovable-tagger';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import type { ConfigEnv, UserConfig } from 'vite';

// https://vitejs.dev/config/
export default defineConfig(({ mode }: ConfigEnv): UserConfig => ({
  server: {
    host: '::',
    port: 8080,
  },
  plugins: [
    react(),
    mode === 'development' && componentTagger(),
    // Readable stack traces in GlitchTip. Reads SENTRY_URL, SENTRY_ORG and
    // SENTRY_PROJECT from the environment; without the token it does nothing.
    sentryVitePlugin({
      disable: !process.env.SENTRY_AUTH_TOKEN,
      telemetry: false,
      // Otherwise it also sends the git history, authors included.
      release: { setCommits: false },
      // A failed upload must not stop a deploy.
      errorHandler: (error) => console.warn('Source map upload failed:', error.message),
    }),
  ].filter(Boolean),
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
}));
