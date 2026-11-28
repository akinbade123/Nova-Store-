import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { installGlobalErrorHandlers } from './services/errorReporter';
import { startSentryWhenIdle } from './services/sentry';

installGlobalErrorHandlers();
startSentryWhenIdle();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
