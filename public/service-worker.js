 
const CACHE_NAME = 'altfragen-io-v1';
const urlsToCache = [
  '/',
  '/index.html',
  '/favicon.svg',
  '/favicon.ico',
  '/pwa-icon.png',
];

// Install service worker
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(urlsToCache))
      .then(() => self.skipWaiting())
  );
});

// Activate service worker
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch event - Network first, falling back to cache
self.addEventListener('fetch', (event) => {
  // Leave everything but the app's own files to the browser: nothing else is
  // cached, and passing it on from here only hides the browser's own error.
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.status === 200) {
          // Clone the response
          const responseClone = response.clone();
          
          // Cache the fetched response (don't await, just fire and forget)
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseClone);
          }).catch(() => {
            // Silently fail if caching fails
          });
        }
        
        return response;
      })
      .catch(() => caches.match(request))
  );
});

// Background sync event (optional, for future use)
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-questions') {
    event.waitUntil(
      // Implement your sync logic here
      Promise.resolve()
    );
  }
});

