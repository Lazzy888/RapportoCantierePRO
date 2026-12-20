// ============================================================
// Rapporto Cantiere PRO v2.7.1 — Service Worker
// Copyright (c) 2026 Lazzaro Serva - Centola
// Via Tasso, 28 – 84051 CENTOLA (SA) – Italia
// http://www.graficaesiti.it/
// Tutti i diritti riservati – All rights reserved.
// ============================================================

const CACHE_NAME = 'rapporto-cantiere-v2.7.1'; // ← cambia ad ogni rilascio
const ASSETS = [
  './', './style.css?v=2.7.1', './app.js?v=2.7.1', './manifest.json',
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
        cache.addAll(['./', './manifest.json'])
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

// ── Fetch: esclusioni → navigazioni network-first → asset cache-first ──
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;                             // origini esterne: MAI in cache
  if (url.pathname.startsWith('/api/')) return;                                // API licenze: MAI in cache
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return; // pannello admin: sempre rete, mai in cache

  if (req.mode === 'navigate') {                                               // navigazione: network-first
    event.respondWith(
      fetch(req).then(r => {
        if (r && r.status === 200) { const c = r.clone(); caches.open(CACHE_NAME).then(x => x.put('./', c)); }
        return r;
      }).catch(() => caches.match('./'))
    );
    return;
  }
  event.respondWith(                                                           // asset: cache-first
    caches.match(req).then(cached => {
      if (cached) return cached;
      return fetch(req).then(r => {
        if (r && r.status === 200) { const c = r.clone(); caches.open(CACHE_NAME).then(x => x.put(req, c)); }
        return r;
      });
    })
  );
});

// ── Messaggi dalla pagina ──
self.addEventListener('message', event => {
  const { type } = event.data || {};
  // La pagina ha ricevuto consenso dall'utente → prendi il controllo
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
