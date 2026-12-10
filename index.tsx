/// <reference types="vite/client" />
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);

// The model bench lives at /#compare on the dev server only. The DEV check
// is replaced at build time, so the bench never reaches a production bundle.
const onCompare = import.meta.env.DEV && location.hash === '#compare';
if (onCompare) {
  const ModelCompare = React.lazy(() => import('./components/dev/ModelCompare'));
  root.render(
    <React.StrictMode>
      <React.Suspense fallback={null}>
        <ModelCompare />
      </React.Suspense>
    </React.StrictMode>
  );
} else {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

if (import.meta.env.DEV) {
  window.addEventListener('hashchange', () => {
    if ((location.hash === '#compare') !== onCompare) location.reload();
  });
}
