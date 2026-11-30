import { Component } from 'react';
import { CircleAlert } from 'lucide-react';
import { reportError, newReference } from '../../services/errorReporter';

/**
 * Catches a crash while rendering a page, so one broken component shows this message instead of a
 * blank screen. The crash is reported with a reference that's also shown here, so if the shopper
 * contacts support, the report can be found. App.jsx gives it `key={pathname}`, so going to another
 * page starts fresh.
 *
 * `appLevel`: the outermost boundary (main.jsx), around the app-wide providers. A crash there almost
 * always comes from saved data that reloading would read again, so it also offers to clear the site's
 * own saved data (`nova:` keys) before reloading. Everything here is plain HTML: no router or context,
 * since those may be what crashed.
 */
const clearSavedDataAndReload = () => {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('nova:')) localStorage.removeItem(key);
    for (const key of Object.keys(sessionStorage)) if (key.startsWith('nova:')) sessionStorage.removeItem(key);
  } catch {
    /* storage unavailable: reloading is all we can do */
  }
  window.location.assign('/');
};

export class ErrorBoundary extends Component {
  state = { reference: null };

  static getDerivedStateFromError() {
    return { reference: newReference() };
  }

  componentDidCatch(error, info) {
    reportError({ kind: 'render', error, componentStack: info.componentStack, reference: this.state.reference });
  }

  render() {
    if (!this.state.reference) return this.props.children;
    return (
      <main id="main" className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center px-6 py-24 text-center">
        <CircleAlert className="size-12 text-danger" strokeWidth={1.5} aria-hidden="true" />
        <h1 className="mt-6 text-title font-bold tracking-tight">Something went wrong on this page</h1>
        <p className="mt-3 text-body leading-relaxed text-muted">
          We’ve been told about it. Try reloading, or head back to the shop. Your bag and account are safe.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex h-12 items-center rounded-full bg-ink px-6 text-body font-semibold text-white can-hover:bg-ink-soft"
          >
            Reload the page
          </button>
          {this.props.appLevel && (
            <button
              type="button"
              onClick={clearSavedDataAndReload}
              className="inline-flex h-12 items-center rounded-full px-6 text-body font-semibold ring-1 ring-inset ring-line-strong can-hover:ring-ink"
            >
              Clear saved data and reload
            </button>
          )}
          <a href="/" className="inline-flex h-12 items-center rounded-full px-6 text-body font-semibold ring-1 ring-inset ring-line-strong can-hover:ring-ink">
            Go to the home page
          </a>
        </div>
        {this.props.appLevel && (
          <p className="mt-6 text-caption text-muted">Clearing saved data empties your bag and signs you out on this device.</p>
        )}
        <p className="mt-8 text-caption text-muted">
          If it keeps happening, contact us and quote reference <span className="font-mono font-medium text-ink">{this.state.reference}</span>.
        </p>
      </main>
    );
  }
}
