/* ==========================================================================
   EL TRIBUNAL DEL NOVIO · sw.js (Service Worker)
   - App shell: "stale-while-revalidate" (abre al instante y se actualiza solo).
   - Librerías CDN y fuentes: "cache-first" (versiones fijas, nunca cambian).
   - Firebase (Realtime Database / Auth): NUNCA se cachea, siempre red.
   Sube VERSION cada vez que publiques cambios para limpiar cachés viejas.
   ========================================================================== */
const VERSION = 'tribunal-v1.0.1';
const CACHE_APP = `${VERSION}-app`;
const CACHE_CDN = `${VERSION}-cdn`;

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

const CDN_PRECACHE = [
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js',
  'https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js',
  'https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/dist/confetti.browser.min.js',
];

const HOSTS_CDN = ['www.gstatic.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const HOSTS_SIN_CACHE = ['firebaseio.com', 'firebasedatabase.app', 'googleapis.com', 'firebaseapp.com'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const app = await caches.open(CACHE_APP);
    await app.addAll(APP_SHELL);
    const cdn = await caches.open(CACHE_CDN);
    // Si un CDN falla en la instalación no se bloquea el SW: se cacheará en el primer uso.
    await Promise.allSettled(CDN_PRECACHE.map((url) => cdn.add(new Request(url, { mode: 'cors' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const llaves = await caches.keys();
    await Promise.all(llaves.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 1) Firebase y APIs de Google (salvo fuentes y gstatic SDK): siempre red.
  const esCdn = HOSTS_CDN.includes(url.hostname);
  if (!esCdn && HOSTS_SIN_CACHE.some((h) => url.hostname.endsWith(h))) return;

  // 2) CDN con versión fija: cache-first.
  if (esCdn) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_CDN);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
      return res;
    })());
    return;
  }

  // 3) Mismo origen: stale-while-revalidate. Navegaciones (incluye ?sala=1234) → index.html.
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_APP);
      const esNavegacion = req.mode === 'navigate';
      const clave = esNavegacion ? './index.html' : req;
      const hit = await cache.match(clave, { ignoreSearch: esNavegacion });
      const red = fetch(req).then((res) => {
        if (res && res.ok) cache.put(esNavegacion ? './index.html' : req, res.clone());
        return res;
      }).catch(() => null);
      if (hit) {
        event.waitUntil(red);
        return hit;
      }
      const res = await red;
      return res || new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    })());
  }
});
