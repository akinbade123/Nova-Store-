import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import './index.css';
import { installGlobalErrorHandlers } from './services/errorReporter';
import { startSentryWhenIdle } from './services/sentry';

installGlobalErrorHandlers();
startSentryWhenIdle();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {/* Outermost: catches crashes in the app-wide providers too (the per-page boundary is in App.jsx). */}
    <ErrorBoundary appLevel>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
