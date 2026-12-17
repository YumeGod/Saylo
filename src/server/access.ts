import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

const sessionSeconds = 30 * 24 * 60 * 60;
const lifetime = 10 * 60 * 1000;
const maxExport = 8 * 1024 * 1024;
const hash = (value: string) => createHash("sha256").update(value).digest();
const json = (value: object, status = 200, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers: { "Cache-Control": "private, no-store", ...headers } });
const locked = (error = "请先输入访问密码。") => json({ error, locked: true }, 401);
const invalidCode = () => json({ error: "分享码无效、已使用或已过期，请重新导出。" }, 400);

type Packet = {
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
  expiresAt: number;
  timer: NodeJS.Timeout;
};

// A single server handles both devices. Reuse state through Next.js module reloads,
// never across process restarts or a change to the configured password.
function newState(password: Buffer) {
  return {
    password,
    key: randomBytes(32),
    sessions: new Map<string, number>(),
    packets: new Map<string, Packet>(),
    exporting: 0,
    failedUnlocks: [] as number[],
    failedImports: [] as number[],
  };
}
type State = ReturnType<typeof newState>;
const runtime = globalThis as typeof globalThis & { __sayloAccess?: State };
function stateFor(password: string) {
  const previous = runtime.__sayloAccess;
  const digest = hash(password);
  if (previous && timingSafeEqual(previous.password, digest)) return previous;
  if (previous) {
    for (const packet of previous.packets.values()) clearTimeout(packet.timer);
    previous.packets.clear();
    previous.sessions.clear();
    previous.key.fill(0);
  }
  return (runtime.__sayloAccess = newState(digest));
}

// The password is shared. Count failures across the whole instance instead of
// trusting caller-controlled forwarding headers. Successful requests cost no quota.
function throttled(failures: number[], unlock: boolean) {
  const now = Date.now();
  while (failures.length && failures[0] <= now - 60_000) failures.shift();
  if (failures.length < 8) return null;
  const seconds = Math.ceil((failures[0] + 60_000 - now) / 1000);
  return json(
    { error: `尝试次数过多，请在 ${seconds} 秒后重试。`, ...(unlock && { locked: true }) },
    429,
    { "Retry-After": String(seconds) },
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Read with an actual byte limit, including for chunked requests without Content-Length.
async function readJson(request: Request, limit: number): Promise<Record<string, unknown> | Response> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return json({ error: "请发送 JSON 数据。" }, 415);
  const tooLarge = () =>
    json({ error: limit === maxExport ? "导出内容超过 8 MiB。" : "提交的内容过长。" }, 413);
  if (Number(request.headers.get("content-length")) > limit) return tooLarge();
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (reader) {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          void reader.cancel().catch(() => {});
          return tooLarge();
        }
        chunks.push(value);
      }
    }
    const input: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (isObject(input)) return input;
  } catch {
    // Do not expose password, transfer contents or parser diagnostics.
  } finally {
    reader?.releaseLock();
  }
  return json({ error: "数据格式不正确，请重试。" }, 400);
}

function issue(state: State, data: unknown) {
  if (!isObject(data)) return json({ error: "缺少可导出的学习数据。" }, 400);
  if (state.packets.size >= 16) return json({ error: "待领取的分享码过多，请稍后重试。" }, 429);
  let body: string;
  try {
    body = JSON.stringify(data);
  } catch {
    return json({ error: "无法导出，请检查数据格式。" }, 400);
  }
  let code: string;
  do {
    code = String(randomInt(1_000_000)).padStart(6, "0");
  } while (state.packets.has(code));
  const expiresAt = Date.now() + lifetime;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", state.key, iv);
  cipher.setAAD(Buffer.from(code));
  const ciphertext = Buffer.concat([cipher.update(body, "utf8"), cipher.final()]);
  const timer = setTimeout(() => state.packets.delete(code), lifetime);
  timer.unref();
  state.packets.set(code, { ciphertext, iv, tag: cipher.getAuthTag(), expiresAt, timer });
  return json({ code, expiresAt });
}

function claim(state: State, code: unknown) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code))
    return json({ error: "请输入六位数字分享码。" }, 400);
  // No await between lookup and deletion: concurrent claims can only win once.
  const packet = state.packets.get(code);
  if (packet) {
    state.packets.delete(code);
    clearTimeout(packet.timer);
  }
  if (!packet || packet.expiresAt <= Date.now()) {
    state.failedImports.push(Date.now());
    return invalidCode();
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", state.key, packet.iv);
    decipher.setAAD(Buffer.from(code));
    decipher.setAuthTag(packet.tag);
    const body = Buffer.concat([decipher.update(packet.ciphertext), decipher.final()]);
    // A caller can issue their own code. Redeeming it must not reset failed guesses.
    return json({ data: JSON.parse(body.toString("utf8")) });
  } catch {
    return invalidCode();
  }
}

export async function access(request: Request, action: string): Promise<Response | null> {
  const password = process.env.SAYLO_ACCESS_PASSWORD || "";
  const state = stateFor(password);
  const url = new URL(request.url);
  const secure =
    url.protocol === "https:" ||
    request.headers.get("x-forwarded-proto")?.split(",")[0].trim() === "https";
  const host = request.headers.get("host") || url.host;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  const name = secure ? "__Host-saylo" : "saylo_local";
  const cookie = (value: string, age: number) =>
    `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
  const token = request.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(name + "="))
    ?.slice(name.length + 1);
  const session = token ? hash(token).toString("hex") : "";
  const unlock = action === "unlock";
  const authorized = () => !password || (state.sessions.get(session) ?? 0) > Date.now();
  if (!unlock && !authorized()) return locked();
  if (!["unlock", "lock", "export", "import"].includes(action)) return null;
  if (request.method !== "POST") return json({ error: "请使用 POST 请求。" }, 405, { Allow: "POST" });
  if (!secure && !local) return json({ error: "请通过 HTTPS 或本机地址访问。" }, 403);
  if (action === "lock") {
    state.sessions.delete(session);
    return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
  }
  if (unlock && !password) return json({ ok: true });

  const exporting = action === "export";
  if (exporting && state.exporting >= 4) return json({ error: "正在处理其他导出，请稍后重试。" }, 429);
  if (exporting) state.exporting++;
  let input;
  try {
    input = await readJson(request, exporting ? maxExport : 4096);
  } finally {
    if (exporting) state.exporting--;
  }
  if (input instanceof Response) return input;
  if (stateFor(process.env.SAYLO_ACCESS_PASSWORD || "") !== state || (!unlock && !authorized()))
    return locked();
  if (exporting) return issue(state, input.data);
  const limited = throttled(unlock ? state.failedUnlocks : state.failedImports, unlock);
  if (limited) return limited;
  if (!unlock) return claim(state, input.code);
  if (typeof input.password !== "string" || !timingSafeEqual(hash(input.password), state.password)) {
    state.failedUnlocks.push(Date.now());
    return locked("访问密码不正确，请重试。");
  }
  state.failedUnlocks.length = 0;
  state.sessions.delete(session);
  for (const [key, until] of state.sessions) if (until <= Date.now()) state.sessions.delete(key);
  if (state.sessions.size >= 64) state.sessions.delete(state.sessions.keys().next().value!);
  const fresh = randomBytes(32).toString("base64url");
  state.sessions.set(hash(fresh).toString("hex"), Date.now() + sessionSeconds * 1000);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(fresh, sessionSeconds) });
}
