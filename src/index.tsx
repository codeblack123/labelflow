
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import './tailwind.css';
import './theme.css';

declare global {
  interface Window {
    __LABELFLOW_BOOTED__?: () => void;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// Tell the boot watchdog in index.html that the app really mounted, so the
// "gagal dimuat" fallback stays hidden.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    if (typeof window.__LABELFLOW_BOOTED__ === 'function') {
      window.__LABELFLOW_BOOTED__();
    }
  });
});
