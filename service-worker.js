// ============================================================
// Rapporto Cantiere PRO v2.0 — Service Worker
// Copyright (c) 2026 Lazzaro Serva - Centola
// Via Tasso, 28 – 84051 CENTOLA (SA) – Italia
// http://www.graficaesiti.it/
// Tutti i diritti riservati – All rights reserved.
// ============================================================

const CACHE_NAME = 'rapporto-cantiere-v2.0';
const ASSETS = [
  './', './index.html', './style.css?v=2.0', './app.js?v=2.0', './manifest.json',
  './assets/icon-192.png', './assets/icon-512.png',
  './assets/icon-192-maskable.png', './assets/icon-512-maskable.png',
  './assets/apple-touch-icon.png', './assets/favicon.ico',
  './assets/favicon-16x16.png', './assets/favicon-32x32.png'
];

// ── Installazione: NON chiamare skipWaiting() qui.
// Il nuovo SW resta in stato "waiting" finché la pagina non lo autorizza
// tramite il messaggio SKIP_WAITING — così il banner di aggiornamento funziona.
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      cache.addAll(ASSETS).catch(() =>
        cache.addAll(['./index.html', './manifest.json'])
      )
    )
  );
  // ⚠️ skipWaiting() rimosso intenzionalmente
});

// ── Attivazione: pulizia cache vecchie ──
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ── Fetch: cache-first ──
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(r => {
        if (r && r.status === 200)
          caches.open(CACHE_NAME).then(c => c.put(event.request, r.clone()));
        return r;
      }).catch(() =>
        event.request.mode === 'navigate' ? caches.match('./index.html') : undefined
      );
    })
  );
});

// ── Messaggi dalla pagina ──
self.addEventListener('message', event => {
  const { type } = event.data || {};
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
});
