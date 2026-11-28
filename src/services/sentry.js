/**
 * Error tracking with Sentry: grouped errors, the release that introduced them, and alerts.
 *
 * - Off unless VITE_SENTRY_DSN is set (Vercel → Settings → Environment Variables), and off in
 *   `npm run dev`. The DSN is public by design: it only lets browsers send errors to the project.
 * - The SDK loads after the page has loaded and the browser is idle, as a separate chunk, so it
 *   costs nothing on the critical path (LCP, blocking time). Errors before then are queued.
 * - errorReporter.js is the one entry point. Sentry's own global handlers are switched off, because
 *   errorReporter already catches the same errors and they'd be reported twice.
 * - Nothing personal: no IP or cookies from the SDK (sendDefaultPii: false), the signed-in user's id
 *   but never their email, and tokens removed from every URL (utils/redact.js).
 */
import { redactUrl } from '../utils/redact';

const DSN = import.meta.env.VITE_SENTRY_DSN;
export const SENTRY_ENABLED = Boolean(DSN) && !import.meta.env.DEV;

let sdk = null;
let loading = null;
const waiting = [];

function scrub(event) {
  if (event.request) {
    event.request.url = redactUrl(event.request.url);
    if (event.request.headers?.Referer) event.request.headers.Referer = redactUrl(event.request.headers.Referer);
  }
  for (const value of event.exception?.values ?? []) value.value = redactUrl(value.value);
  if (event.message) event.message = redactUrl(event.message);
  for (const crumb of event.breadcrumbs ?? []) scrubBreadcrumb(crumb);
  return event;
}

function scrubBreadcrumb(crumb) {
  // Console breadcrumbs keep the raw arguments of the console call, such as a whole error object, which
  // nothing else here redacts. The breadcrumb's message (redacted below) says the same thing.
  if (crumb.category === 'console' && crumb.data) delete crumb.data.arguments;
  if (crumb.message) crumb.message = redactUrl(crumb.message);
  for (const key of ['url', 'from', 'to']) if (crumb.data?.[key]) crumb.data[key] = redactUrl(crumb.data[key]);
  return crumb;
}

function load() {
  loading ??= import('@sentry/browser').then((Sentry) => {
    Sentry.init({
      dsn: DSN,
      release: import.meta.env.VITE_RELEASE,
      environment: import.meta.env.VITE_DEPLOY_ENV,
      sendDefaultPii: false,
      integrations: (defaults) => defaults.filter((integration) => !['GlobalHandlers', 'BrowserApiErrors'].includes(integration.name)),
      beforeSend: scrub,
      beforeBreadcrumb: scrubBreadcrumb,
    });
    sdk = Sentry;
    for (const run of waiting.splice(0)) run(Sentry);
    return Sentry;
  });
  return loading;
}

/** Call once at startup: loads the SDK when the page has finished loading and the browser is idle. */
export function startSentryWhenIdle() {
  if (!SENTRY_ENABLED) return;
  const start = () => (window.requestIdleCallback ? window.requestIdleCallback(() => load(), { timeout: 5000 }) : setTimeout(load, 2000));
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

/** Runs `use(Sentry)` now if the SDK is loaded, or once it is. */
function withSentry(use) {
  if (!SENTRY_ENABLED) return;
  if (sdk) use(sdk);
  else waiting.push(use);
}

/** Sends one error. An error that arrives before the SDK has loaded makes it load straight away. */
export function captureToSentry({ error, message, tags, context }) {
  if (!SENTRY_ENABLED) return;
  withSentry((Sentry) =>
    Sentry.withScope((scope) => {
      for (const [key, value] of Object.entries(tags)) if (value) scope.setTag(key, value);
      if (context) scope.setContext('report', context);
      if (error instanceof Error) Sentry.captureException(error);
      else Sentry.captureMessage(message, 'error');
    }),
  );
  if (!sdk) load();
}

/** The signed-in user's id (never their email), so errors can be grouped by who they affect. */
export function setSentryUser(id) {
  withSentry((Sentry) => Sentry.setUser(id ? { id } : null));
}
