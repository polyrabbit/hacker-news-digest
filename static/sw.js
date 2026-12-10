// Pages come from the network, falling back to the last copy when slow or offline;
// our assets come from the cache and are refreshed in the background. CDN assets are left to the
// browser's HTTP cache, as an opaque copy saved for a no-cors request would break CORS ones like SRI stylesheets.
const PAGES = 'pages-v1', ASSETS = 'assets-v1';
const own = url => new URL(url).origin === location.origin;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => event.waitUntil(
    caches.keys()
        .then(names => Promise.all(names.filter(name => name !== PAGES && name !== ASSETS).map(name => caches.delete(name))))
        .then(() => self.clients.claim())
));

self.addEventListener('fetch', event => {
    const request = event.request;
    // Requests bypassing caches, like the story poller, go straight to the network
    if (request.method !== 'GET' || request.cache === 'no-store') return;
    if (request.mode === 'navigate') {
        event.respondWith(networkFirst(event));
    } else if (own(request.url)) {
        event.respondWith(staleWhileRevalidate(event));
    }
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    const {page, comments} = event.notification.data;
    if (event.action === 'comments') return event.waitUntil(clients.openWindow(comments));
    const url = new URL(page, location.origin).href;
    // Jump to the story in a tab already on that page, or open one
    event.waitUntil(clients.matchAll({type: 'window'}).then(tabs => {
        const tab = tabs.find(client => pageKey(client.url) === pageKey(url));
        return tab ? tab.focus().then(tab => tab.navigate(url)) : clients.openWindow(url);
    }));
});

// Pages and assets the page loaded before this worker took control
self.addEventListener('message', event => {
    const [page, ...assets] = event.data;
    event.waitUntil(Promise.allSettled([
        fetch(page).then(response => response.ok && put(PAGES, pageKey(page), response, 30)),
        ...assets.filter(own)
            .map(url => fetch(url).then(response => response.ok && put(ASSETS, url, response, 300))),
    ]));
});

const pageKey = href => {
    const url = new URL(href);
    return url.origin + url.pathname;  // Ignore queries like ?utm_source=pwa
};

// When the page was generated, as shown in its footer
const builtAt = response => response.text().then(html => html.match(/Last updated: <span>([^<]*)/)?.[1]);

async function networkFirst(event) {
    const key = pageKey(event.request.url);
    const network = fetch(event.request);
    const saved = network.then(response => response.ok && put(PAGES, key, response.clone(), 30));
    event.waitUntil(saved.catch(() => {}));
    try {
        // Server errors and slow responses fall back to the last saved copy
        const fresh = network.then(response => response.status < 500 ? response : Promise.reject());
        return await Promise.race([fresh, new Promise((_, reject) => setTimeout(reject, 5000))]);
    } catch {
        const cached = await caches.match(key, {cacheName: PAGES});
        if (!cached) return network;
        // Once a newer copy is saved, reload the page into it. Pages carry no ETag, and Cloudflare scrambles
        // obfuscated emails in every response, so the footer's build time tells copies apart without reload loops
        const stale = cached.clone();
        event.waitUntil(saved.then(() => network)
            .then(async response => response.ok && await builtAt(response) !== await builtAt(stale)
                && self.clients.get(event.resultingClientId))
            .then(client => client && client.postMessage('reload')).catch(() => {}));
        return cached;
    }
}

async function staleWhileRevalidate(event) {
    const network = fetch(event.request);
    event.waitUntil(network.then(response => response.ok && put(ASSETS, event.request, response.clone(), 300)).catch(() => {}));
    return await caches.match(event.request, {cacheName: ASSETS}) || network;
}

// Re-putting moves an entry to the end, so trimming from the front drops the least recently fetched
async function put(name, key, response, limit) {
    const cache = await caches.open(name);
    await cache.put(key, response);
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, -limit).map(old => cache.delete(old)));
}
