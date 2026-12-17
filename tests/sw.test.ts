import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

const origin = "https://saylo.test";
const source = readFileSync("public/sw.js", "utf8");

function worker(cache = new Map<string, Response>()) {
  const events: Record<string, (event: unknown) => void> = {};
  const calls: string[] = [];
  const deleted: string[] = [];
  let online = true;
  let protectedSite = false;
  let denied = false;
  let delay: Promise<void> | undefined;

  runInNewContext(source, {
    URL,
    Response,
    crypto,
    TextEncoder,
    self: {
      location: { origin },
      clients: { claim() {} },
      addEventListener(name: string, handler: (event: unknown) => void) {
        events[name] = handler;
      },
    },
    caches: {
      keys: async () => ["saylo-offline-v0", "saylo-offline-v1", "saylo-offline-v2", "another-site"],
      delete: async (key: string) => deleted.push(key),
      open: async () => ({
        match: async (key: string) => cache.get(key)?.clone(),
        put: async (key: string, response: Response) => cache.set(key, response),
        keys: async () => Array.from(cache.keys(), (key) => new Request(new URL(key, origin))),
        delete: async (request: Request | string) =>
          cache.delete(typeof request === "string" ? request : new URL(request.url).pathname),
      }),
    },
    fetch: async (request: string | Request) => {
      const path = typeof request === "string" ? request : new URL(request.url).pathname;
      calls.push(path);
      if (!online) throw Error("offline");
      if (denied && path.startsWith("/api/")) return Response.json({ locked: true }, { status: 401 });
      if (path === "/") return new Response("app", { headers: { "Content-Type": "text/html" } });
      if (path === "/api/library") {
        const response = Response.json({
          lessons: [{ id: "food-1" }],
          protected: protectedSite,
          days: 1,
          saved: [{ en: "private" }],
          connected: true,
          fromEnv: true,
          progress: [{ id: "food-1", done: false, run: { stage: 3, messages: ["private"] } }],
        });
        if (delay) await delay;
        return response;
      }
      if (path === "/api/speech")
        return new Response("sound", { headers: { "Content-Type": "audio/mpeg" } });
      return Response.json({ path });
    },
  });

  async function dispatch(type: string, data: object = {}) {
    const work: Promise<unknown>[] = [];
    let output: Promise<Response> | undefined;
    events[type]({
      origin,
      ...data,
      waitUntil(task: Promise<unknown>) {
        work.push(task);
      },
      respondWith(task: Promise<Response>) {
        output = task;
      },
    });
    const [result] = await Promise.all([output, ...work]);
    return result as Response | undefined;
  }
  const get = (path: string) => dispatch("fetch", { request: new Request(new URL(path, origin)) });
  const speak = (text: string, voice: number, demo = true) =>
    dispatch("fetch", {
      request: new Request(origin + "/api/speech", {
        method: "POST",
        headers: { "x-saylo-demo": demo ? "1" : "0" },
        body: JSON.stringify({ text, voice }),
      }),
    });
  return {
    cache,
    calls,
    deleted,
    dispatch,
    get,
    speak,
    protect() {
      protectedSite = true;
    },
    deny() {
      denied = true;
    },
    delayLibrary(until: Promise<void>) {
      delay = until;
    },
    offline() {
      online = false;
    },
  };
}

test("preloads only app resources, pruning only older Saylo caches", async () => {
  const w = worker();
  await w.dispatch("activate");
  expect(w.deleted).toEqual(["saylo-offline-v0", "saylo-offline-v1"]);
  await w.dispatch("message", {
    data: {
      type: "PRECACHE",
      urls: [
        origin + "/_next/static/chunks/app.js",
        "/_next/static/media/body.woff2",
        "https://example.org/_next/static/a.js",
        "/api/daily",
        "/unknown",
        "http://[",
        "/api/lesson/food-1",
        "/api/lesson/food-1?private=1",
      ],
    },
  });
  expect(w.calls.sort()).toEqual(
    [
      "/",
      "/api/library",
      "/coffee.webp",
      "/more.webp",
      "/icon-180.png",
      "/mark.svg",
      "/places.webp",
      "/icon-192.png",
      "/icon-512.png",
      "/_next/static/chunks/app.js",
      "/_next/static/media/body.woff2",
      "/api/lesson/food-1",
    ].sort(),
  );
  expect(await w.cache.get("/")?.text()).toBe("app");
  w.offline();
  const cached = await (await w.get("/api/library"))?.json();
  expect(cached).toEqual({
    lessons: [{ id: "food-1" }],
    offline: true,
    connected: false,
    fromEnv: false,
  });
  expect(await (await w.get("/api/lesson/food-1"))?.json()).toEqual({ path: "/api/lesson/food-1" });
});

test("returns intact live results and allows only previously visited lessons offline", async () => {
  const w = worker();
  expect(await (await w.get("/api/library"))?.text()).toContain("private");
  expect(await (await w.get("/api/lesson/food-1"))?.json()).toEqual({ path: "/api/lesson/food-1" });
  w.offline();
  expect(await (await w.get("/api/lesson/food-1"))?.json()).toEqual({ path: "/api/lesson/food-1" });
  await expect(w.get("/api/lesson/food-2")).rejects.toThrow("offline");
  expect(await w.get("https://example.org/api/library")).toBeUndefined();
  for (const path of ["/api/daily", "/api/key", "/api/export", "/api/import"]) {
    await expect(w.get(path)).rejects.toThrow("offline");
  }
});

test("demo speech is network-first, scoped by voice and text, and never caches private speech", async () => {
  const w = worker();
  await w.get("/api/library");
  expect(await (await w.speak("private", 0, false))?.text()).toBe("sound");
  expect(await (await w.speak("Hello", 0))?.text()).toBe("sound");
  await w.speak("Hello", 0);
  expect(w.calls).toEqual(["/api/library", "/api/speech", "/api/speech", "/api/speech"]);
  expect([...w.cache.keys()]).toEqual([
    "/api/library",
    expect.stringMatching(/^\/__saylo_demo\/[a-f0-9]{64}$/),
  ]);
  w.offline();
  await expect(w.speak("private", 0)).rejects.toThrow("offline");
  expect(await (await w.speak("Hello", 0))?.text()).toBe("sound");
  await expect(w.speak("Hello", 1)).rejects.toThrow("offline");
  await expect(w.speak("Hi", 0)).rejects.toThrow("offline");
});

test("a protected catalog clears offline courses and speech even for a signed-in device", async () => {
  const w = worker();
  await w.get("/api/library");
  await w.get("/api/lesson/food-1");
  await w.speak("Hello", 0);
  expect(w.cache.size).toBe(3);
  w.protect();
  expect((await w.get("/api/library"))?.status).toBe(200);
  await w.get("/api/lesson/food-1");
  await w.speak("Hello", 0);
  expect([...w.cache.keys()]).toEqual(["/api/library"]);
  const restarted = worker(w.cache);
  restarted.offline();
  for (const response of [
    await restarted.get("/api/library"),
    await restarted.get("/api/lesson/food-1"),
    await restarted.speak("Hello", 0),
  ]) {
    expect(response?.status).toBe(401);
    expect(await response?.json()).toMatchObject({ locked: true });
  }
});

test.each(["/api/library", "/api/lesson/food-1", "/api/daily"])(
  "a 401 on %s prevents stale access",
  async (path) => {
    const w = worker();
    await w.get("/api/library");
    await w.get("/api/lesson/food-1");
    let release!: () => void;
    w.delayLibrary(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const slow = w.get("/api/library");
    w.deny();
    expect((await w.get(path))?.status).toBe(401);
    release();
    await slow;
    expect([...w.cache.keys()]).toEqual(["/api/library"]);
    w.offline();
    expect((await w.get("/api/library"))?.status).toBe(401);
    expect((await w.get("/api/lesson/food-1"))?.status).toBe(401);
  },
);
