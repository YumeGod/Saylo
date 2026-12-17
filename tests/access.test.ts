import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { access } from "../src/server/access";

// Exercise leading zeroes and collisions deterministically. Encryption and session
// token generation still use the real Node crypto implementation.
const nextCode = vi.hoisted(() => vi.fn<() => number>());
vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomInt: nextCode,
}));

const origin = "http://127.0.0.1:3000";
const password = "test only 口令";
const data = { lessons: [{ id: "food-1", note: "拿铁 ☕️" }], words: ["coffee"] };
function request(action: string, obj?: unknown, cookie = "", site = origin) {
  return new Request(site + "/api/" + action, {
    method: obj === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Cookie: cookie },
    body: JSON.stringify(obj),
  });
}
function send(action: string, obj?: unknown, cookie?: string) {
  return access(request(action, obj, cookie), action);
}
async function unlock(site = origin) {
  const result = await access(request("unlock", { password }, "", site), "unlock");
  expect(result?.status).toBe(200);
  return result!.headers.get("set-cookie")!;
}
async function issue(cookie?: string): Promise<{ code: string; expiresAt: number }> {
  const response = await send("export", { data }, cookie);
  expect(response?.status).toBe(200);
  expect(response?.headers.get("cache-control")).toContain("no-store");
  return response!.json();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 2, 1, 12));
  let n = 0;
  nextCode.mockReset().mockImplementation(() => ++n);
  // Rotate the in-memory context, including timers, without accessing any files.
  vi.stubEnv("SAYLO_ACCESS_PASSWORD", "rotate");
  await send("library");
  vi.stubEnv("SAYLO_ACCESS_PASSWORD", "");
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("access gate", () => {
  it("leaves existing routes and their request bodies untouched without a password", async () => {
    const req = request("key", { value: "example" });
    expect(await access(req, "key")).toBeNull();
    expect(req.bodyUsed).toBe(false);
    expect(await send("library")).toBeNull();
    for (const action of ["unlock", "lock", "export", "import"]) {
      const response = await send(action);
      expect(response?.status).toBe(405);
      expect(response?.headers.get("allow")).toBe("POST");
    }
  });

  it("protects all API paths before processing any action or consuming a code", async () => {
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    for (const action of [
      "library",
      "lesson",
      "key",
      "generate",
      "import",
      "export",
      "speech",
      "unknown",
    ]) {
      const req = request(action, action === "library" ? undefined : {});
      const response = await access(req, action);
      expect(response?.status).toBe(401);
      expect(response?.headers.get("cache-control")).toContain("no-store");
      expect(await response?.json()).toMatchObject({ locked: true, error: expect.any(String) });
      expect(req.bodyUsed).toBe(false);
    }
    const bad = await send("unlock", { password: "wrong" });
    expect(bad?.status).toBe(401);
    expect(await bad?.json()).toEqual({ locked: true, error: expect.any(String) });
  });

  it("accepts loopback HTTP, sets an HttpOnly cookie and revokes this device on logout", async () => {
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    const header = await unlock();
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Max-Age=2592000");
    expect(header).not.toContain("Secure");
    expect(header).not.toContain(password);
    const cookie = header.split(";")[0];
    const other = (await unlock()).split(";")[0];
    expect(other).not.toEqual(cookie);
    expect(await send("library", undefined, "other=1; " + cookie)).toBeNull();
    expect((await send("library", undefined, cookie + "x"))?.status).toBe(401);
    expect((await send("lock", {}, cookie))?.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await send("library", undefined, cookie))?.status).toBe(401);
    expect(await send("library", undefined, other)).toBeNull();
  });

  it("uses a secure host cookie on HTTPS and behind a TLS reverse proxy", async () => {
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    const https = await unlock("https://saylo.test");
    expect(https).toMatch(/^__Host-saylo=/);
    expect(https).toContain("Secure");
    expect(https).not.toContain("Domain=");
    const req = request("unlock", { password }, "", "http://saylo.test");
    expect((await access(req.clone(), "unlock"))?.status).toBe(403);
    req.headers.set("x-forwarded-proto", "https");
    expect((await access(req, "unlock"))?.headers.get("set-cookie")).toContain("Secure");
    expect(
      await access(request("library", undefined, https.split(";")[0], "https://saylo.test"), "library"),
    ).toBeNull();
  });

  it("survives a module reload, expires at 30 days, and invalidates a previous password's sessions", async () => {
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    const cookie = (await unlock()).split(";")[0];
    vi.resetModules();
    const reloaded = await import("../src/server/access");
    expect(await reloaded.access(request("library", undefined, cookie), "library")).toBeNull();
    vi.advanceTimersByTime(30 * 86400 * 1000);
    expect((await send("library", undefined, cookie))?.status).toBe(401);
    const next = (await unlock()).split(";")[0];
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", "changed");
    expect((await send("library", undefined, next))?.status).toBe(401);
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    expect((await send("library", undefined, next))?.status).toBe(401);
  });

  it("counts failed passwords across callers and recovers after the retry window", async () => {
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    for (let i = 0; i < 10; i++) await unlock();
    const failures = await Promise.all(
      Array.from({ length: 9 }, () => send("unlock", { password: "invalid" })),
    );
    const limited = failures.filter((response) => response?.status === 429);
    expect(limited).toHaveLength(1);
    expect(limited[0]?.headers.get("retry-after")).toBe("60");
    expect(await limited[0]?.json()).toMatchObject({ locked: true });
    vi.advanceTimersByTime(60_000);
    await unlock();
  });
});

describe("one-time transfer", () => {
  it("binds a six-digit code to a packet for ten minutes and rejects concurrent replays", async () => {
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    const source = (await unlock()).split(";")[0];
    const target = (await unlock()).split(";")[0];
    const result = await issue(source);
    expect(result).toEqual({ code: "000001", expiresAt: Date.now() + 600_000 });
    const { code } = result;
    expect((await send("import", { code }))?.status).toBe(401);
    const responses = await Promise.all([
      send("import", { code }, target),
      send("import", { code }, target),
    ]);
    expect(responses.map((r) => r?.status).sort()).toEqual([200, 400]);
    expect(await responses.find((r) => r?.ok)?.json()).toEqual({ data });
    expect(responses[0]?.headers.get("cache-control")).toContain("no-store");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("avoids collisions and preserves both packets", async () => {
    const first = await issue();
    nextCode.mockReturnValueOnce(1);
    const second = await issue();
    expect(first.code).not.toBe(second.code);
    expect((await send("import", first))?.status).toBe(200);
    expect((await send("import", second))?.status).toBe(200);
  });

  it("removes packets proactively, and checks expiration even when timers have not fired", async () => {
    const first = await issue();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(600_000);
    expect(vi.getTimerCount()).toBe(0);
    expect((await send("import", first))?.status).toBe(400);
    const second = await issue();
    vi.setSystemTime(Date.now() + 600_000);
    expect((await send("import", second))?.status).toBe(400);
  });

  it("discards pending transfers when protection changes", async () => {
    const result = await issue();
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", password);
    const target = (await unlock()).split(";")[0];
    expect((await send("import", result, target))?.status).toBe(400);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("throttles incorrect guesses without charging successful imports", async () => {
    for (let i = 0; i < 10; i++) expect((await send("import", await issue()))?.status).toBe(200);
    const result = await issue();
    for (let i = 0; i < 8; i++) expect((await send("import", { code: "999999" }))?.status).toBe(400);
    expect((await send("import", result))?.status).toBe(429);
    vi.advanceTimersByTime(60_000);
    expect((await send("import", result))?.status).toBe(200);
  });

  it("validates the JSON envelope, code format and byte limits before issuing a code", async () => {
    for (const value of [null, "text", 1, [], undefined]) {
      expect((await send("export", { data: value }))?.status).toBe(400);
    }
    for (const code of [123456, "12345", "1234567", "abcdef"]) {
      expect((await send("import", { code }))?.status).toBe(400);
    }
    const req = request("export", { data });
    req.headers.set("content-length", String(8 * 1024 * 1024 + 1));
    expect((await access(req, "export"))?.status).toBe(413);
    expect(req.bodyUsed).toBe(false);
    const streamed = request("import", { code: "中".repeat(1600) });
    expect(streamed.headers.has("content-length")).toBe(false);
    expect((await access(streamed, "import"))?.status).toBe(413);
    expect((await send("export", { data: { note: "a".repeat(8 * 1024 * 1024) } }))?.status).toBe(413);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("caps pending transfers and releases capacity on collection", async () => {
    const first = await issue();
    for (let i = 1; i < 16; i++) await issue();
    expect((await send("export", { data }))?.status).toBe(429);
    expect((await send("import", first))?.status).toBe(200);
    await issue();
  });
});
