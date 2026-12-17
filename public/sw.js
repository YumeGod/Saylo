/* Saylo runs from a single document. The production client supplies the hashed
   chunk and font URLs it actually loaded once this worker takes control. */
const PREFIX = "saylo-offline-";
const CACHE = PREFIX + "v2";
const FILES = [
  "/coffee.webp",
  "/places.webp",
  "/more.webp",
  "/mark.svg",
  "/icon-180.png",
  "/icon-192.png",
  "/icon-512.png",
];
const LIBRARY = "/api/library";

self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  ),
);

function asset(url) {
  if (url.origin !== self.location.origin || url.username || url.password) return false;
  return (
    (!url.search && FILES.includes(url.pathname)) ||
    /^\/_next\/static\/.+\.(js|css|woff2?)$/.test(url.pathname)
  );
}

function kind(url, navigation) {
  if (asset(url)) return "asset";
  if (url.search || url.origin !== self.location.origin) return;
  if (navigation && url.pathname === "/") return "html";
  if (url.pathname === LIBRARY) return "library";
  if (/^\/api\/lesson\/[a-zA-Z0-9-]+$/.test(url.pathname)) return "lesson";
}

// The original POST never goes into Cache Storage. Only public demonstration
// lines are eligible. Both voice and text must match for offline playback.
async function speechKey(request) {
  const { text, voice } = await request.json();
  if (typeof text !== "string" || !text.trim() || text.length > 500 || (voice !== 0 && voice !== 1))
    return;
  const data = new TextEncoder().encode(JSON.stringify([voice, text]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return "/__saylo_demo/" + Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Serialize content writes so a slow response started before a lock cannot
// repopulate the previous catalog. The cached 401 survives worker restarts.
let generation = 0;
let writes = Promise.resolve();
function changeContent(fn) {
  writes = writes.then(fn).catch(() => {});
  return writes;
}

function lockContent() {
  generation++;
  return changeContent(async () => {
    const cache = await caches.open(CACHE);
    const locked = Response.json(
      { locked: true, error: "此站点需要访问密码，请联网后解锁。" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
    // Revoke the public fallback even when storing the marker hits quota.
    await cache.delete(LIBRARY);
    const keys = await cache.keys();
    await Promise.all(
      keys.map((key) => {
        const path = new URL(key.url).pathname;
        if (path.startsWith("/api/lesson/") || path.startsWith("/__saylo_demo/"))
          return cache.delete(key);
      }),
    );
    await cache.put(LIBRARY, locked);
  });
}

async function remember(key, response, type, start) {
  const content = type === "library" || type === "lesson" || type === "audio";
  if (content && response.status === 401) return lockContent();
  if (!key || response.status !== 200 || response.redirected) return;
  const mime = response.headers.get("content-type") || "";
  if (type === "html" && !mime.startsWith("text/html")) return;
  if (type === "asset" && mime.startsWith("text/html")) return;
  if (type === "audio" && !/^audio\/(mpeg|mp3|wav|wave|x-wav)\b/i.test(mime)) return;
  if ((type === "library" || type === "lesson") && !mime.includes("application/json")) return;
  if (type === "library") {
    const catalog = await response.json();
    if (catalog.protected || catalog.locked) return lockContent();
    if (!Array.isArray(catalog.lessons)) return;
    response = Response.json({
      lessons: catalog.lessons,
      offline: true,
      connected: false,
      fromEnv: false,
    });
  }
  const cache = await caches.open(CACHE);
  if (!content) return cache.put(key, response);
  return changeContent(async () => {
    if (start !== generation) return;
    if (type !== "library" && (await cache.match(LIBRARY))?.status !== 200) return;
    await cache.put(key, response);
  });
}

self.addEventListener("message", (event) => {
  if (event.origin !== self.location.origin || event.data?.type !== "PRECACHE") return;
  const start = generation;
  const urls = new Set(["/", ...FILES]);
  if (Array.isArray(event.data.urls)) {
    for (const raw of event.data.urls) {
      if (typeof raw !== "string") continue;
      let url;
      try {
        url = new URL(raw, self.location.origin);
      } catch {
        continue;
      }
      // A direct lesson link can finish loading before the first worker is ready.
      if (asset(url) || kind(url, false) === "lesson") urls.add(url.pathname + url.search);
    }
  }
  const catalog = fetch(LIBRARY, { mode: "same-origin" })
    .then((response) => remember(LIBRARY, response, "library", start))
    .catch(() => {});
  event.waitUntil(
    Promise.allSettled([
      catalog,
      ...[...urls].map(async (key) => {
        const type = kind(new URL(key, self.location.origin), true);
        if (
          type === "asset" &&
          key.startsWith("/_next/") &&
          (await (await caches.open(CACHE)).match(key))
        )
          return;
        if (type === "lesson") await catalog;
        await remember(key, await fetch(key, { mode: "same-origin" }), type, start);
      }),
    ]),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    url.origin !== self.location.origin ||
    request.headers.has("authorization") ||
    request.headers.has("range") ||
    request.headers.has("rsc")
  )
    return;
  let type, key;
  if (request.method === "GET") {
    type = kind(url, request.mode === "navigate");
    key = Promise.resolve(url.pathname + url.search);
  } else if (
    request.method === "POST" &&
    url.pathname === "/api/speech" &&
    !url.search &&
    request.headers.get("x-saylo-demo") === "1"
  ) {
    type = "audio";
    key = speechKey(request.clone()).catch(() => undefined);
  }
  if (!type) {
    // Observe authorization failures on other API paths without cloning or
    // caching any of their requests or responses.
    if (!url.pathname.startsWith("/api/")) return;
    const network = fetch(request);
    event.waitUntil(
      network
        .then((response) => {
          if (response.status === 401 || (url.pathname === "/api/lock" && response.ok))
            return lockContent();
        })
        .catch(() => {}),
    );
    event.respondWith(network);
    return;
  }

  // Never hide an HTTP error or hold up a successful response for a cache write.
  const start = generation;
  const network = fetch(request);
  event.waitUntil(
    network
      .then((response) => {
        const copy = response.clone();
        return key.then((value) => remember(value, copy, type, start));
      })
      .catch(() => {}),
  );
  event.respondWith(
    network.catch(async (error) => {
      const value = await key;
      const cache = await caches.open(CACHE);
      if (type === "library" || type === "lesson" || type === "audio") {
        await writes;
        const catalog = await cache.match(LIBRARY);
        if (!catalog) throw error;
        if (catalog.status === 401 || type === "library") return catalog;
      }
      const cached = value && (await cache.match(value));
      if (!cached) throw error;
      return cached;
    }),
  );
});
