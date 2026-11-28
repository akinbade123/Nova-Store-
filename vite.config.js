import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { sentryVitePlugin } from '@sentry/vite-plugin';

export default defineConfig(({ command, mode }) => {
  // A production deploy on Vercel must either talk to the real API or say plainly that it's a demo.
  // In sample-data mode, "accounts" and "orders" live only in each shopper's browser, so an unlabelled
  // live site in that mode would quietly take orders that never reach the server.
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  if (command === 'build' && process.env.VERCEL_ENV === 'production') {
    const sampleData = env.VITE_USE_MOCK_DATA !== 'false';
    const demo = env.VITE_DEMO_SITE === 'true';
    if (sampleData && !demo) {
      throw new Error(
        'Production build refused: it would use sample data. Set VITE_USE_MOCK_DATA=false in Vercel (Production) to use the real API, or VITE_DEMO_SITE=true in .env.production to publish a labelled demo.',
      );
    }
    if (!sampleData && demo) {
      throw new Error(
        'Production build refused: VITE_DEMO_SITE=true tells shoppers their orders aren’t real, but VITE_USE_MOCK_DATA=false sends them to the real API. Remove VITE_DEMO_SITE from .env.production for the launch.',
      );
    }
    // Until then, the contact addresses use the reserved placeholder example.com, which reaches no one.
    if (!demo && !env.VITE_SITE_DOMAIN) {
      throw new Error('Production build refused: set VITE_SITE_DOMAIN in Vercel (Production) to your domain, for example novashop.com. The support, privacy and legal email addresses use it.');
    }
  }

  // Readable stack traces in Sentry without publishing the source: with SENTRY_AUTH_TOKEN set (Vercel,
  // build only, secret), the build makes source maps that the bundle doesn't reference, uploads them
  // to Sentry for this release, and deletes them before anything is deployed. Without it: no maps.
  const release = process.env.VERCEL_GIT_COMMIT_SHA ?? 'local';
  const uploadSourceMaps = command === 'build' && Boolean(process.env.SENTRY_AUTH_TOKEN);

  return {
    plugins: [
      react(),
      tailwindcss(),
      uploadSourceMaps &&
        sentryVitePlugin({
          org: process.env.SENTRY_ORG,
          project: process.env.SENTRY_PROJECT,
          authToken: process.env.SENTRY_AUTH_TOKEN,
          release: { name: release },
          sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
          telemetry: false,
        }),
    ],
    build: { sourcemap: uploadSourceMaps ? 'hidden' : false },
    // Error reports name the release (the commit) and where it runs, so a new error can be traced to
    // the deploy that introduced it. Vercel provides both at build time.
    define: {
      'import.meta.env.VITE_RELEASE': JSON.stringify(release),
      'import.meta.env.VITE_DEPLOY_ENV': JSON.stringify(process.env.VERCEL_ENV ?? 'local'),
    },
    server: {
      // Development only: `/api` requests go to the API server (`npm run dev` in server/), so the
      // storefront and API share one origin, as they do in production. Only used when
      // VITE_USE_MOCK_DATA=false; sample-data mode never calls the API.
      proxy: { '/api': process.env.API_PROXY_TARGET ?? 'http://localhost:4000' },
    },
  };
});
