import { z } from "zod";
import { dayKey, norm, type Idea, type Lesson } from "@/lib/model";
import { AI, AIError, lookupInput, rehearsalInput } from "@/server/ai";
import { access } from "@/server/access";
import { getKey, store } from "@/server/store";
import { speech } from "@/server/speech";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (obj: unknown, status = 200) =>
  Response.json(obj, { status, headers: { "Cache-Control": "private, no-store" } });
const error = (msg: string, status = 400) => json({ error: msg }, status);
const missing = () => error("服务端尚未配置 OpenRouter。", 403);
const text = z.string().trim().min(1).max(1000);
const line = z.object({ en: text, zh: z.string().max(1000) });
const messages = z.array(line.extend({ role: z.enum(["user", "assistant"]) })).max(80);
const generation = new Map<string, Promise<{ lesson: Lesson; duplicate: boolean }>>();
const recommendations = new Map<string, Promise<Idea[]>>();
function daily(ai: AI, day: string) {
  const db = store(),
    cached = db.today(day);
  if (cached) return cached;
  const pending = recommendations.get(day);
  if (pending) return pending;
  const job = ai
    .ideas(db.cards(), db.pastPicks())
    .then((picks) => db.savePicks(day, picks))
    .finally(() => recommendations.delete(day));
  recommendations.set(day, job);
  return job;
}

async function handler(request: Request) {
  const url = new URL(request.url);
  const [, , action, id] = url.pathname.split("/");
  const origin = request.headers.get("origin");
  if (
    (origin && new URL(origin).host !== request.headers.get("host")) ||
    request.headers.get("sec-fetch-site") === "cross-site"
  )
    return error("仅支持从本站访问。", 403);
  const gate = await access(request, action);
  if (gate) return gate;
  if (["key", "progress", "favorite"].includes(action)) return error("找不到该内容。", 404);
  const db = store(),
    key = getKey(),
    ai = key ? new AI(key) : undefined;
  if (request.method === "GET") {
    if (action === "library") return json(db.library());
    if (action === "lesson") return db.lesson(id) ? json(db.lesson(id)) : error("场景不存在。", 404);
    if (action === "daily") {
      const now = new Date();
      const day = dayKey(now);
      // Use the server's next local midnight, including on 23- and 25-hour days.
      const midnight = now.setHours(24, 0, 0, 0);
      const ideas = ai ? await daily(ai, day) : [];
      return json({ ideas, day, refreshAfterMs: Math.max(0, midnight - Date.now()) });
    }
    return error("找不到该内容。", 404);
  }
  if (action === "feedback" || action === "transcribe") {
    if (!ai) return missing();
    if (!request.headers.get("content-type")?.includes("audio/wav")) return error("录音格式不支持。");
    const wav = Buffer.from(await request.arrayBuffer());
    if (wav.length < 3244 || wav.length > 2_000_000 || wav.toString("ascii", 0, 4) !== "RIFF")
      return error("没有听清，请重新录音。");
    if (action === "transcribe") return json({ text: await ai.transcribe(wav) });
    const ref = db.lesson(id)?.lines[Number(url.searchParams.get("line"))];
    if (!ref) return error("找不到跟读原句。");
    return json(await ai.feedback(wav, ref.en));
  }
  if (!request.headers.get("content-type")?.includes("application/json")) return error("请求格式错误。");
  const input = await request.json();
  if (action === "define") {
    if (!ai) return missing();
    const result = lookupInput.safeParse(input);
    if (!result.success) return error("请从原句中选择 1 至 6 个连续的英文单词，最多 80 个字符。");
    const { word, sentence } = result.data;
    return json(await ai.define(word, sentence));
  }
  if (action === "generate") {
    const prompt = z.string().trim().min(2).max(350).parse(input.prompt);
    if (!norm(prompt)) return error("请简单描述你想练习的情境。");
    const existing = db.existing(prompt);
    if (existing) return json({ lesson: existing, duplicate: true });
    if (!ai) return missing();
    const k = norm(prompt);
    let job = generation.get(k);
    if (!job) {
      const selected = db.today()?.find((p) => norm(p.title) === k);
      job = ai
        .course(selected ? JSON.stringify(selected) : prompt)
        .then((course) => db.add(prompt, selected ? { ...course, ...selected } : course))
        .finally(() => generation.delete(k));
      generation.set(k, job);
    }
    return json(await job);
  }
  if (action === "speech") {
    const { text: content, voice } = z
      .object({ text, voice: z.union([z.literal(0), z.literal(1)]) })
      .parse(input);
    const demo = request.headers.get("x-saylo-demo") === "1" && db.isDemo(content);
    const bytes = await speech(content, voice, ai, demo);
    return new Response(new Uint8Array(bytes), {
      headers: { "Content-Type": ai ? "audio/mpeg" : "audio/wav", "Cache-Control": "private, no-store" },
    });
  }
  const lesson = id && db.lesson(id);
  if (!lesson) return error("场景不存在。", 404);
  if (!ai) return missing();
  if (action === "check") {
    const drill = lesson.drills[z.int().parse(input.index)];
    if (!drill) return error("找不到该练习。");
    return json(await ai.check(drill, text.parse(input.answer)));
  }
  if (action === "rehearse") return json(await ai.rehearse(lesson, rehearsalInput.parse(input)));
  if (action === "reply") return json(await ai.reply(lesson, messages.parse(input.messages)));
  if (action === "review") {
    const count = lesson.goals.length;
    const achieved = z
      .array(
        z
          .int()
          .min(0)
          .max(count - 1),
      )
      .max(count)
      .default([])
      .parse(input.achieved);
    return json(await ai.review(lesson, messages.parse(input.messages), achieved));
  }
  return error("找不到该内容。", 404);
}
async function route(request: Request) {
  try {
    return await handler(request);
  } catch (e) {
    if (e instanceof AIError) return error(e.message, 502);
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return error("内容格式有误，请检查后重试。");
    return error("服务暂时不可用，请稍后重试。", 500);
  }
}
export { route as GET, route as POST };
