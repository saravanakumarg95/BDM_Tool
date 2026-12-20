// Beat service worker: keeps a copy of the app on the phone so it opens without signal.
// API calls (/api/...) are never cached here; the app keeps its own offline data.
const CACHE = "beat-v1";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const page = await fetch("/", { cache: "no-store" });
    const html = await page.clone().text();
    await cache.put("/", page);
    // The page's own scripts and styles (their names change with every build)
    const files = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]);
    await cache.addAll([...new Set([...files, "/favicon.svg", "/manifest.webmanifest"])]);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    // Pages: the newest from the server when online, else the copy on the phone
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        const cache = await caches.open(CACHE);
        await cache.put("/", fresh.clone());
        // A new build has new script names: fetch them now so they are ready offline
        const html = await fresh.clone().text();
        const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
        event.waitUntil(Promise.all(files.map(async (file) => {
          if (!(await cache.match(file))) await cache.add(file).catch(() => {});
        })));
        return fresh;
      } catch {
        return (await caches.match("/")) || Response.error();
      }
    })());
    return;
  }

  // Scripts, styles, fonts, icons: the copy on the phone first, else the server (and keep a copy)
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    const fresh = await fetch(request);
    if (fresh.ok) (await caches.open(CACHE)).put(request, fresh.clone());
    return fresh;
  })());
});
