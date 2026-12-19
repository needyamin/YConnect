/* YConnect phone PWA service worker.
   Registered ONLY on https:// or localhost (see registerSw in app.js): the
   plain-HTTP LAN origin used in Phase 6 is not a secure context and would
   throw on registration.

   The PC is the source of truth and is normally reachable on the LAN, so the
   worker is NETWORK-FIRST: every page load and asset comes from the PC when it
   answers (new builds are picked up immediately) and the cache is only an
   offline fallback. The cache name is bumped on every shell change; on
   activate old caches are deleted and open pages are reloaded once so an old
   app.js cached by a previous worker can never linger and dial the wrong port. */
'use strict';

var CACHE = 'yconnect-pwa-v2';
var SHELL = [
  '/',
  '/index.html',
  '/style.css',
  '/app.js',
  '/manifest.webmanifest',
  '/vendor/nacl-fast.min.js',
  '/vendor/sha256.min.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) { return cache.addAll(SHELL); }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  var reload = false;
  var done = caches.keys().then(function (keys) {
    var old = keys.filter(function (k) { return k !== CACHE; });
    reload = old.length > 0;
    return Promise.all(old.map(function (k) { return caches.delete(k); }));
  }).then(function () {
    return self.clients.claim();
  });
  event.waitUntil(done);
  // Pages already open may hold a stale app.js served by the previous worker.
  // Reload them once AFTER activation: awaiting navigate() inside activate
  // would deadlock, because the navigation's fetch waits for this worker to
  // finish activating. Fire-and-forget, so the reload never blocks.
  done.then(function () {
    if (!reload) return null;
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      list.forEach(function (c) {
        if (!c.navigate) return;
        try { c.navigate(c.url).catch(function () { return null; }); } catch (e) { }
      });
      return null;
    });
  });
});

// Never cached: live API data, the certificate download, the Windows installer
// (its query string carries a one-time pairing fragment) and the worker itself.
function isLive(url) {
  if (url.pathname.indexOf('/api/') === 0) return true;
  if (url.pathname === '/yconnect-ca.cer') return true;
  if (url.pathname === '/yconnect-connect.cmd') return true;
  if (url.pathname === '/sw.js') return true;
  return false;
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isLive(url)) return;
  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok && res.type === 'basic') {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') {
          return caches.match('/index.html').then(function (h) {
            return h || new Response('', { status: 504, statusText: 'Offline' });
          });
        }
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    })
  );
});
