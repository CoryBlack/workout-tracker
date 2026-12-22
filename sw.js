// Bump this on every deploy that touches a cached file — changing this string changes
// the byte content of sw.js itself, which is what makes the browser notice there's a
// new service worker to install (comparing cached shell contents alone doesn't).
// Also bump the ?v= on app.js/style.css in index.html (and in SHELL below) to match.
const CACHE = 'workout-shell-v10';
const SHELL = [
  './',
  './index.html',
  './style.css?v=10',
  './app.js?v=10',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

// Network-first for the app shell: always try to fetch the latest version while online,
// and only fall back to the cached copy if the network request fails (i.e. offline).
// This is the opposite of cache-first — it trades a little bit of load time for never
// showing a stale version while there's a connection, which matters more for a PWA that
// gets updated occasionally and reopened from an iOS home-screen icon (where "reopen"
// often resumes a suspended page rather than triggering a real reload).
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // Never cache GitHub API calls — always go to network so data stays fresh.
  if (url.hostname === 'api.github.com') return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    // cache: 'no-cache' makes the browser revalidate with the server instead of reusing
    // its HTTP cache (GitHub Pages sends max-age=600), so a fresh index.html never gets
    // paired with a stale app.js from up to 10 minutes earlier.
    fetch(event.request, { cache: 'no-cache' })
      .then(res => {
        if (res.ok) caches.open(CACHE).then(c => c.put(event.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(event.request).then(hit => hit || caches.match(event.request, { ignoreSearch: true })))
  );
});
