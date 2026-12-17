import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI, AIError, lookupInput, rehearsalInput } from "../src/server/ai";
import type { Course, Idea, Lesson, Message } from "../src/lib/model";

const ai = new AI("fake-test-key");
const http = vi.fn<typeof fetch>();
const wav = Buffer.from("RIFF test audio");
const sample: Idea = { category: "food", title: "点汤", en: "Ordering soup" };
const drill = { task: "点一份蔬菜汤", pattern: "Can I get ___?", example: "Can I get vegetable soup?" };
const course: Course = {
  ...sample,
  partner: "服务员",
  learner: "顾客",
  lines: Array(4)
    .fill([
      { en: "What would you like?", zh: "您想要什么？" },
      { en: "Tomato soup.", zh: "番茄汤。" },
    ])
    .flat(),
  drills: [drill, drill, drill],
  goals: ["说清口味", "选择分量"],
};
const lesson: Lesson = { ...course, id: "sample", added: 1 };
const messages: Message[] = [
  { role: "assistant", en: "What size?", zh: "要多大份？" },
  { role: "user", en: "I want a small.", zh: "" },
];
const pack = (value: unknown) =>
  Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
function body(index = 0) {
  return JSON.parse(String(http.mock.calls[index][1]?.body));
}

beforeEach(() => {
  http.mockReset();
  vi.stubGlobal("fetch", http);
  for (const name of ["CHAT_MODEL", "AUDIO_MODEL", "TTS_MODEL", "STT_MODEL", "VOICE_A", "VOICE_B"]) {
    vi.stubEnv("SAYLO_" + name, "");
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("OpenRouter connection", () => {
  it("checks the key in a header without placing credentials in a URL or body", async () => {
    http.mockResolvedValueOnce(Response.json({ data: { label: "sk-or-…" } }));
    await ai.verify();
    expect(http).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/key",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer fake-test-key" }),
        body: undefined,
        cache: "no-store",
        signal: expect.any(AbortSignal),
      }),
    );
    await expect(new AI(" ").verify()).rejects.toThrow("连接 OpenRouter");
    expect(http).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, "无效"],
    [402, "余额"],
    [403, "权限"],
    [429, "频繁"],
    [503, "不可用"],
  ] as const)("maps error %i to Chinese without echoing provider details", async (status, expected) => {
    http.mockResolvedValueOnce(new Response("secret", { status }));
    await expect(ai.verify()).rejects.toThrow(expected);
  });

  it("handles timeouts, transport errors, malformed responses and errors inside successful responses", async () => {
    http
      .mockRejectedValueOnce(new DOMException("", "TimeoutError"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("<html>"))
      .mockResolvedValueOnce(Response.json({ error: { code: 402, message: "no credit" } }));
    for (const text of ["超时", "网络", "不完整", "余额"]) {
      await expect(ai.verify()).rejects.toThrow(text);
    }
  });
});

describe("structured learning content", () => {
  it("looks up a whole phrase with up to six consecutive English words in its source sentence", async () => {
    const sentence = "I’d like to book a one-way ticket, please.";
    const word = "I'd like to book a one-way";
    for (const valid of [word, "I’d", "like to book", "one-way ticket", "PLEASE"]) {
      expect(lookupInput.safeParse({ word: valid, sentence }).success).toBe(true);
    }
    for (const invalid of [
      word + " ticket",
      "ticket please",
      "like book",
      "boo",
      "way",
      "I",
      "a one-way!",
      "like\nto",
      "",
    ]) {
      expect(lookupInput.safeParse({ word: invalid, sentence }).success).toBe(false);
    }
    const long = "x".repeat(81);
    expect(lookupInput.safeParse({ word: long, sentence: long }).success).toBe(false);
    const phrase = "one-way ticket";
    const result = {
      meaning: "单程票",
      ipa: "ˌwʌn ˈweɪ ˈtɪkɪt",
      example: "How much is a one-way ticket?",
      translation: "单程票多少钱？",
    };
    http.mockResolvedValueOnce(pack(result));
    expect(await ai.define(phrase, sentence)).toEqual(result);
    expect(JSON.parse(body().messages[1].content)).toEqual({ word: phrase, sentence });
    expect(body().messages[0].content).toContain("短语");
  });

  it("defines a word in the selected sentence and rejects incomplete or untranslated lookups", async () => {
    const definition = {
      meaning: "预订",
      ipa: "bʊk",
      example: "Can I book a table for two?",
      translation: "我可以预订一张双人桌吗？",
    };
    const sentence = "I'd like to book a room.";
    http.mockResolvedValueOnce(pack(definition));
    expect(await ai.define("book", sentence)).toEqual(definition);
    expect(JSON.parse(body().messages[1].content)).toEqual({ word: "book", sentence });
    expect(body().response_format.json_schema.name).toBe("define");
    for (const invalid of [
      { ipa: "" },
      { ipa: "音标" },
      { meaning: "reserve" },
      { translation: null },
    ]) {
      http.mockResolvedValueOnce(pack({ ...definition, ...invalid }));
      await expect(ai.define("book", sentence)).rejects.toThrow(AIError);
    }
  });

  it("uses structured completions and validates the whole course before use", async () => {
    http.mockResolvedValueOnce(pack(course));
    expect(await ai.course("练习点汤")).toEqual(course);
    expect(http.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(body()).toMatchObject({
      model: "google/gemini-3.8-flash",
      provider: { require_parameters: true },
      response_format: {
        type: "json_schema",
        json_schema: { strict: true, schema: { additionalProperties: false } },
      },
    });
    for (const malformed of [
      { lines: course.lines.slice(0, 6) },
      { lines: [...course.lines, course.lines[0]] },
      { drills: [] },
      { goals: ["点餐"] },
      { category: "invalid" },
      { drills: [{ ...drill, pattern: "No blank" }, drill, drill] },
    ]) {
      http.mockResolvedValueOnce(pack({ ...course, ...malformed }));
      await expect(ai.course("点汤")).rejects.toThrow(AIError);
    }
  });

  it("refills collisions with existing lessons, recent picks and other suggestions", async () => {
    const suggestions = ["菠菜", "萝卜", "南瓜", "蘑菇", "排骨"].map((title, n) => ({
      ...sample,
      title,
      en: "soup" + n,
    }));
    http
      .mockResolvedValueOnce(
        pack({
          ideas: [
            { ...sample, title: "点汤！" },
            { ...sample, title: "订餐", en: "Takeout" },
            suggestions[0],
            { ...suggestions[0], title: "其他", en: "SOUP 0" },
            suggestions[1],
          ],
        }),
      )
      .mockResolvedValueOnce(pack({ ideas: suggestions.slice(2) }));
    expect(await ai.ideas([lesson], ["订餐"])).toEqual(suggestions);
    expect(body(1).response_format.json_schema.schema.properties.ideas.minItems).toBe(3);
  });

  it("accepts a natural paraphrase and rejects invented progress", async () => {
    const check = { tip: "表达自然。", natural: "I'd like the veggie soup." };
    http.mockResolvedValueOnce(pack({ ...check, impact: "clear" }));
    expect(await ai.check(drill, "Vegetable soup, please.")).toEqual({
      ...check,
      ok: true,
      recommend: false,
    });
    const reply = { en: "Would you like bread?", zh: "要面包吗？", hint: "可以婉拒。", achieved: [1] };
    const actual = { goal: 1, quotes: ["a small"] };
    const withEvidence = { ...reply, achieved: [actual, { goal: 0, quotes: [messages[0].en] }] };
    http
      .mockResolvedValueOnce(pack(withEvidence))
      .mockResolvedValueOnce(pack(withEvidence))
      .mockResolvedValueOnce(pack({ ...reply, achieved: [{ ...actual, goal: 2 }] }))
      .mockResolvedValueOnce(
        pack({ ...reply, achieved: [actual, { goal: 0, quotes: ["Tomato soup."] }] }),
      );
    expect((await ai.reply(lesson, [])).achieved).toEqual([]);
    expect(await ai.reply(lesson, messages)).toEqual(reply);
    await expect(ai.reply(lesson, messages)).rejects.toThrow(AIError);
    expect(await ai.reply(lesson, messages)).toEqual(reply);
  });

  it("checks each part of a goal across turns and rejects evidence supplied only by the barista", async () => {
    const coffee = { ...lesson, goals: ["点一杯饮料并说明杯型", "选择奶的种类"] };
    const history: Message[] = [
      { role: "user", en: "May I have a cup of hot chocolate, please?", zh: "" },
      { role: "assistant", en: "Would you like a large?", zh: "要大杯吗？" },
      { role: "user", en: "I would like medium please.", zh: "" },
    ];
    for (const [size, expected] of [
      ["medium", [0]],
      ["large", []],
      ["small", []],
    ] as const) {
      http.mockResolvedValueOnce(
        pack({
          en: "What kind of milk?",
          zh: "要哪种奶？",
          hint: "说明奶的种类。",
          achieved: [{ goal: 0, quotes: ["hot chocolate", size] }],
        }),
      );
      expect((await ai.reply(coffee, history)).achieved).toEqual(expected);
    }
  });

  it("rechecks only the missing goals using the full dialogue in a single review request", async () => {
    const coffee = { ...lesson, goals: ["选牛奶", "说明堂食或外带", "点一杯饮料并说明杯型"] };
    const history: Message[] = [
      { role: "user", en: "Could I get a hot chocolate?", zh: "" },
      { role: "assistant", en: "What size?", zh: "要多大杯？" },
      { role: "user", en: "A medium, please.", zh: "" },
      { role: "assistant", en: "Whole milk?", zh: "全脂奶吗？" },
      { role: "user", en: "Oat milk, to go.", zh: "" },
    ];
    const feedback = { summary: "说清了饮料和杯型。", suggestions: [] };
    http.mockResolvedValueOnce(
      pack({
        ...feedback,
        recovered: [
          { goal: 2, quotes: ["hot chocolate", "medium"] },
          { goal: 0, quotes: ["Oat milk"] },
        ],
      }),
    );
    expect(await ai.review(coffee, history, [0, 1])).toEqual({
      ...feedback,
      recovered: [2],
      recommendation: null,
    });
    expect(http).toHaveBeenCalledTimes(1);
    const data = JSON.parse(body().messages[1].content);
    expect(data.pendingGoals).toEqual([{ goal: 2, task: coffee.goals[2] }]);
    expect(data.conversation).toEqual(history.map(({ role, en }) => ({ role, en })));
  });

  it("does not award a missing goal for partner-only or invented quotes at review", async () => {
    http.mockResolvedValueOnce(
      pack({
        summary: "请补充口味。",
        suggestions: [],
        recovered: [
          { goal: 0, quotes: ["What size?"] },
          { goal: 1, quotes: ["a small", "large"] },
        ],
      }),
    );
    expect((await ai.review(lesson, messages, [])).recovered).toEqual([]);
  });

  it("skips rechecking a full score and only shows corrections quoting the learner", async () => {
    const suggestion = { original: messages[1].en, natural: "A small, please.", reason: "更礼貌。" };
    http.mockResolvedValueOnce(
      pack({
        summary: "完成了点餐。",
        suggestions: [
          { ...suggestion, impact: "polish" },
          { ...suggestion, original: messages[0].en, impact: "meaning" },
        ],
      }),
    );
    const result = await ai.review(lesson, messages, [0, 1]);
    expect(result.suggestions).toEqual([suggestion]);
    expect(result.recommendation).toBeNull();
    expect(result.recovered).toEqual([]);
    expect(JSON.parse(body().messages[1].content)).not.toHaveProperty("pendingGoals");
    expect(body().response_format.json_schema.schema.properties).not.toHaveProperty("recovered");
  });
});

describe("expression book recommendations", () => {
  it.each([
    ["meaning", "Tomato soup, please.", { recommend: true, ok: false }],
    ["uncertain", "Um...", { recommend: false, ok: false }],
    ["meaning", "vegetable soup", { recommend: false, ok: true }],
    ["clear", "I'd like the veggie soup.", { recommend: false, ok: true }],
  ] as const)(
    "checks the impact and substance of a drill correction for %s / %s",
    async (impact, answer, expected) => {
      http.mockResolvedValueOnce(
        pack({ impact, natural: "A vegetable soup, please.", tip: "试试这样点汤。" }),
      );
      expect(await ai.check(drill, answer)).toMatchObject(expected);
    },
  );

  it("ignores superficial edits even if the model overstates their impact", async () => {
    const original = "I would like medium please.";
    const suggestion = { original, natural: "I would like a medium, please.", reason: "加上冠词。" };
    http.mockResolvedValueOnce(
      pack({
        summary: "选了中杯。",
        suggestions: [
          { ...suggestion, impact: "meaning" },
          { ...suggestion, impact: "meaning", natural: "I would like medium, please!" },
          { ...suggestion, impact: "polish", natural: "A medium, please." },
        ],
        recovered: [{ goal: 1, quotes: ["medium"] }],
      }),
    );
    const result = await ai.review(lesson, [{ role: "user", en: original, zh: "" }], [0]);
    expect(result).toMatchObject({ recommendation: null, recovered: [1] });
    expect(result.suggestions).toEqual([suggestion]);
  });

  it("selects only the first meaningful correction after filtering invented quotes", async () => {
    const history: Message[] = [
      ...messages,
      { role: "user", en: "No soup vegetables only soup.", zh: "" },
      { role: "user", en: "Take here away.", zh: "" },
    ];
    const first = {
      original: history[2].en,
      natural: "Just the broth, no vegetables.",
      reason: "说明只要汤。",
    };
    const second = { original: history[3].en, natural: "To go, please.", reason: "明确说要外带。" };
    http.mockResolvedValueOnce(
      pack({
        summary: "可以说清楚配菜和用餐方式。",
        suggestions: [
          { ...first, original: "Not what I said.", impact: "meaning" },
          { ...first, impact: "meaning" },
          { ...second, impact: "meaning" },
        ],
      }),
    );
    const result = await ai.review(lesson, history, [0, 1]);
    expect(result.suggestions).toEqual([first, second]);
    expect(result.recommendation).toBe(0);
    expect(http).toHaveBeenCalledTimes(1);
  });
});

describe("scenario rehearsal", () => {
  const phrase = {
    kind: "phrase",
    en: "I'd like a small bowl of soup.",
    zh: "点一小碗汤",
    context: "What size would you like?",
    answer: "A small one, please.",
  } as const;
  const pass = { ok: true, tip: "这样简短回答很自然。", natural: "A small bowl, please." };

  it.each(["phrase", "shadow", "drill", "expression"] as const)(
    "accepts a contextual paraphrase for %s and sends only the relevant scene and prompt",
    async (kind) => {
      http.mockResolvedValueOnce(pack(pass));
      const item = { ...phrase, kind, ...(kind === "expression" && { zh: "这样点单更礼貌。" }) };
      const input = rehearsalInput.parse({
        ...item,
        scene: "无关场景",
        cue: "上次作答",
        speaker: "店员",
      });
      expect(await ai.rehearse(lesson, input)).toEqual(pass);
      expect(JSON.parse(body().messages[1].content)).toEqual({ scene: lesson.title, ...item });
      expect(body().messages[0].content).toContain("同义表达");
      expect(body().response_format.json_schema.name).toBe("rehearse");
    },
  );

  it("asks for the target word in context with inflections allowed, and can report a missing word", async () => {
    const target = { kind: "word", en: "order", zh: "点餐" } as const;
    const success = { ok: true, tip: "过去式用得自然。", natural: "I ordered soup." };
    const retry = { ...success, ok: false, tip: "试试用 order 描述点餐。" };
    http.mockResolvedValueOnce(pack(success)).mockResolvedValueOnce(pack(retry));
    expect(await ai.rehearse(lesson, { ...target, answer: "I ordered soup." })).toEqual(success);
    expect(body().messages[0].content).toContain("词形变化");
    expect(JSON.parse(body().messages[1].content)).not.toHaveProperty("context");
    expect(await ai.rehearse(lesson, { ...target, answer: "I had soup." })).toEqual(retry);
  });

  it("bounds requests before evaluation and rejects malformed model feedback", async () => {
    expect(rehearsalInput.parse({ ...phrase, answer: "a".repeat(500) }).answer).toHaveLength(500);
    for (const invalid of [
      { kind: "invalid" },
      { en: "" },
      { zh: 1 },
      { context: [] },
      { context: "a".repeat(1001) },
      { answer: "  " },
      { answer: "a".repeat(501) },
      { answer: false },
    ]) {
      expect(rehearsalInput.safeParse({ ...phrase, ...invalid }).success).toBe(false);
    }
    for (const invalid of [{ ok: "yes" }, { tip: "Good!" }, { natural: "" }]) {
      http.mockResolvedValueOnce(pack({ ...pass, ...invalid }));
      await expect(ai.rehearse(lesson, phrase)).rejects.toThrow(AIError);
    }
  });
});

describe("audio", () => {
  it("sends a WAV directly for listening feedback and limits suggestions to the reference", async () => {
    vi.stubEnv("SAYLO_AUDIO_MODEL", "test/listener");
    http.mockResolvedValueOnce(
      pack({ impact: "meaning", words: ["soup", "pizza"], tip: "注意别把汤读成肥皂。" }),
    );
    const result = await ai.feedback(wav, "Tomato soup.");
    expect(result.words).toEqual(["soup"]);
    expect(result.recommend).toBe(true);
    expect(body().model).toBe("test/listener");
    expect(body().messages[1].content[1]).toEqual({
      type: "input_audio",
      input_audio: { format: "wav", data: wav.toString("base64") },
    });
    http.mockResolvedValueOnce(
      pack({ impact: "meaning", words: ["one", "two", "three"], tip: "再试试。" }),
    );
    await expect(ai.feedback(wav, "One two three.")).rejects.toThrow(AIError);
  });

  it.each([
    ["clear", "soup"],
    ["uncertain", "soup"],
    ["meaning", "pizza"],
    ["meaning", "please"],
  ])("does not recommend or highlight unverified words for %s / %s", async (impact, word) => {
    http.mockResolvedValueOnce(pack({ impact, words: [word], tip: "听一遍原音。" }));
    expect(await ai.feedback(wav, "Tomato soup, please.")).toEqual({
      words: [],
      tip: "听一遍原音。",
      recommend: false,
    });
  });

  it("uses the transcription endpoint and makes empty audio recoverable", async () => {
    http
      .mockResolvedValueOnce(Response.json({ text: "  Soup, please! " }))
      .mockResolvedValueOnce(Response.json({ text: "" }));
    expect(await ai.transcribe(wav)).toBe("Soup, please!");
    expect(http.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(body()).toEqual({
      language: "en",
      model: "openai/gpt-4o-transcribe",
      input_audio: { format: "wav", data: wav.toString("base64") },
    });
    await expect(ai.transcribe(wav)).rejects.toThrow("没听清");
  });

  it("uses separate US voices and rejects malformed audio before caching", async () => {
    const mp3 = Buffer.from("ID3 example");
    for (const role of [0, 1] as const) {
      http.mockResolvedValueOnce(new Response(mp3, { headers: { "Content-Type": "audio/mpeg" } }));
      expect(await ai.speak("Hello", role)).toEqual(mp3);
      expect(http.mock.calls[role][0]).toBe("https://openrouter.ai/api/v1/audio/speech");
      expect(body(role)).toEqual({
        model: "microsoft/mai-voice-2.1",
        input: "Hello",
        response_format: "mp3",
        voice: role ? "en-US-Grant:MAI-Voice-2.1" : "en-US-Harper:MAI-Voice-2.1",
      });
    }
    http.mockResolvedValueOnce(new Response("not audio"));
    await expect(ai.speak("Hello", 0)).rejects.toThrow("朗读音频");
  });
});
