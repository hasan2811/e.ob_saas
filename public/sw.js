const APP_SHELL_CACHE = 'eobs-app-shell-v10';
const RUNTIME_ASSET_CACHE = 'eobs-runtime-assets-v10';

const APP_SHELL_FILES = [
    '/',
    '/index.html',
    '/tracker.html',
    '/manifest.webmanifest',
    '/icons/icon.svg',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(APP_SHELL_CACHE)
            .then((cache) => cache.addAll(APP_SHELL_FILES))
            .then(() => self.skipWaiting())
            .catch(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys
                    .filter((key) => key !== APP_SHELL_CACHE && key !== RUNTIME_ASSET_CACHE)
                    .map((key) => caches.delete(key))
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);

    // Jangan intercept API calls di SW (ditangani IndexedDB SWR + Netlify Edge Cache)
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) {
        return;
    }

    // Navigation request (index.html): Network-First dengan fallback App Shell Cache saat offline
    if (req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('/index.html')) {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        caches.open(APP_SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
                    }
                    return res;
                })
                .catch(() => caches.match('/index.html').then((cached) => cached || caches.match('/')))
        );
        return;
    }

    // Static assets (CDN Tailwind, fonts, icons): Stale-While-Revalidate
    if (
        url.hostname.includes('fonts.googleapis.com') ||
        url.hostname.includes('fonts.gstatic.com') ||
        url.hostname.includes('cdn.tailwindcss.com') ||
        url.hostname.includes('unpkg.com') ||
        url.hostname.includes('cdnjs.cloudflare.com')
    ) {
        event.respondWith(
            caches.open(RUNTIME_ASSET_CACHE).then((cache) =>
                cache.match(req).then((cached) => {
                    const networkFetch = fetch(req)
                        .then((res) => {
                            if (res && (res.ok || res.type === 'opaque')) {
                                cache.put(req, res.clone());
                            }
                            return res;
                        })
                        .catch(() => cached);
                    return cached || networkFetch;
                })
            )
        );
    }
});
