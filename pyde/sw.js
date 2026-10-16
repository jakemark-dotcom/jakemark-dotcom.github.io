/* Service worker: stores the whole app (including Python itself) on the device so it works offline. */
const VERSION = "6134edc8a325";            // replaced at build time - changes whenever any file changes
const CACHE = `pyde-${VERSION}`;
const ASSETS = [
  "./",
  "app.css",
  "app.js",
  "apple-touch-icon.png",
  "course.js",
  "editor.js",
  "icon-192.png",
  "icon-512.png",
  "index.html",
  "manifest.webmanifest",
  "numpy-2.2.5-cp313-cp313-pyemscripten_2025_0_wasm32.whl",
  "pandas-2.3.3-cp313-cp313-pyemscripten_2025_0_wasm32.whl",
  "python_dateutil-2.9.0.post0-py2.py3-none-any.whl",
  "pytz-2025.2-py2.py3-none-any.whl",
  "six-1.17.0-py2.py3-none-any.whl",
  "sqlite3-1.0.0-cp313-cp313-pyemscripten_2025_0_wasm32.whl",
  "worker.js",
  "pyodide.js",
  "pyodide.asm.js",
  "pyodide.asm.wasm",
  "python_stdlib.zip",
  "pyodide-lock.json"
];               // every file in the app, filled in at build time
const IMMUTABLE = new Set(["pyodide.js", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json", "numpy-2.2.5-cp313-cp313-pyemscripten_2025_0_wasm32.whl", "pandas-2.3.3-cp313-cp313-pyemscripten_2025_0_wasm32.whl", "python_dateutil-2.9.0.post0-py2.py3-none-any.whl", "pytz-2025.2-py2.py3-none-any.whl", "six-1.17.0-py2.py3-none-any.whl", "sqlite3-1.0.0-cp313-cp313-pyemscripten_2025_0_wasm32.whl"]); // Python runtime files never change for a given version

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // add one at a time so a slow connection doesn't time out a single giant request
    for (const url of ASSETS) {
      if (await cache.match(url)) continue;
      const previous = IMMUTABLE.has(url) ? await caches.match(url) : null;   // reuse from an older version
      if (previous) {
        await cache.put(url, previous);
      } else {
        // runtime files can come from the browser's HTTP cache (the app may have just downloaded them);
        // app files always come fresh from the server
        const resp = await fetch(new Request(url, { cache: IMMUTABLE.has(url) ? "default" : "reload" }));
        if (!resp.ok) throw new Error(`failed to download ${url}: ${resp.status}`);
        await cache.put(url, resp);
      }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("pyde-") && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === "navigate") {
      return (await cache.match("./")) || (await cache.match("index.html")) || fetch(req);
    }
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const resp = await fetch(req);
      if (resp.ok) cache.put(req, resp.clone());
      return resp;
    } catch (err) {
      return new Response("Offline and not cached: " + req.url, { status: 503 });
    }
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "status") {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE);
      let cached = 0;
      for (const url of ASSETS) if (await cache.match(url)) cached += 1;
      event.source.postMessage({ type: "offline-status", cached, total: ASSETS.length, version: VERSION });
    })());
  }
});
