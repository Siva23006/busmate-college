'use client';

import { useEffect } from 'react';

/** After an update, an old open tab can ask for files that are gone: load the page once more by itself. */
export default function GlobalError({ error }: { error: Error }) {
  useEffect(() => {
    if (!/chunk/i.test(`${error.name} ${error.message}`)) return;
    try {
      const last = Number(sessionStorage.getItem('bm-reload') || 0);
      if (Date.now() - last < 30000) return; // never reload in a loop
      sessionStorage.setItem('bm-reload', String(Date.now()));
    } catch { return; }
    window.location.reload();
  }, [error]);

  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', display: 'grid', placeItems: 'center', minHeight: '100vh', margin: 0, background: '#EEF1F7', color: '#0C1322' }}>
        <div style={{ textAlign: 'center', padding: 24 }}>
          <h1 style={{ fontSize: 22, margin: '0 0 8px' }}>This page did not load</h1>
          <p style={{ margin: '0 0 18px' }}>Your data is safe. Load the page again.</p>
          <button type="button" onClick={() => window.location.reload()}
            style={{ background: '#F5B301', border: 0, borderRadius: 12, padding: '12px 22px', fontSize: 16, fontWeight: 800, cursor: 'pointer' }}>
            Load again
          </button>
        </div>
      </body>
    </html>
  );
}
