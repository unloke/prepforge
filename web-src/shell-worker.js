/* global release, assets */
// Vite prepends the release digest and its exact hashed asset list.
const prefix = "prepforge-shell-";
const name = prefix + release;
const files = new Set(assets);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const shell = await fetch("/", { cache: "reload", credentials: "omit", redirect: "error" });
    if (!shell.ok || shell.headers.get("Cross-Origin-Opener-Policy") !== "same-origin" ||
        shell.headers.get("Cross-Origin-Embedder-Policy") !== "require-corp") {
      throw new Error("Invalid app shell");
    }
    const html = await shell.clone().text();
    const links = [...html.matchAll(/(?:src|href)="(\/static\/assets\/[^"]+\.(?:js|css|woff2))"/g)];
    if (!links.some(([, path]) => path.endsWith(".js")) || links.some(([, path]) => !files.has(path))) {
      throw new Error("Release changed");
    }
    const cache = await caches.open(name);
    await cache.addAll(assets);
    await cache.put("/", shell);
  })());
});

// Use the browser's waiting phase. No forced reload or takeover during a game.
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith(prefix) && k !== name).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.search ||
      request.headers.has("Range") || request.headers.has("Authorization")) return;
  if (request.mode === "navigate" && url.pathname === "/") {
    event.respondWith(fetch(request).catch(async error => {
      const shell = await (await caches.open(name)).match("/");
      if (!shell) throw error;
      return shell;
    }));
  } else if (files.has(url.pathname)) {
    event.respondWith(caches.open(name).then(async cache => (await cache.match(request)) || fetch(request)));
  }
});
