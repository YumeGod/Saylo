import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectItem,
  editItem,
  emptyProfile,
  grade,
  merge,
  readProfile,
  record,
  reviewPlan,
  toggleBookmark,
  unpack,
  writeProfile,
} from "../src/lib/device";
import {
  categories,
  dayKey,
  initial,
  isComplete,
  isMastered,
  studyId,
  norm,
  type Card,
  type Course,
  type Idea,
  type Run,
  type StudyInput,
} from "../src/lib/model";
import { builtins, Store } from "../src/server/store";

// Simulate a second tab committing data between the initial read and the
// read-modify-write transaction without touching a browser database.
const db = vi.hoisted(() => ({ value: undefined as unknown, read: vi.fn() }));
vi.mock("idb-keyval", () => ({
  createStore: () => ({}),
  get: db.read,
  update: async (_key: string, change: (p: unknown) => unknown) => {
    db.value = change(db.value);
  },
}));

const lessons = builtins();
const han = /\p{Script=Han}/u;
const latin = /[A-Za-z]/;

describe("bundled curriculum", () => {
  it("has 100 distinct lessons with unique search keys", () => {
    expect(lessons).toHaveLength(100);
    for (const field of ["id", "title", "en"] as const) {
      expect(new Set(lessons.map((lesson) => norm(lesson[field]))).size, field).toBe(100);
    }
  });

  it.each(Object.keys(categories))("contains ten complete %s lessons", (category) => {
    const group = lessons.filter((lesson) => lesson.category === category);
    const source = JSON.parse(readFileSync(join(process.cwd(), "data", category + ".json"), "utf8"));
    expect(group).toHaveLength(10);
    group.forEach(({ id, title, en, partner, learner, lines, drills, goals }, index) => {
      expect(id).toBe(category + "-" + (index + 1));
      for (const label of [title, partner, learner]) expect(label, id).toMatch(han);
      expect(en, id).toMatch(latin);
      expect([8, 10, 12], id).toContain(lines.length);
      for (const line of lines) {
        expect(line.en, id).toMatch(latin);
        expect(line.zh, id).toMatch(han);
      }
      // Catch extra delimiters that the loader's split("|") might silently discard.
      expect(
        lines.map((line) => line.en + "|" + line.zh),
        id,
      ).toEqual(source[index][4]);
      expect(drills, id).toHaveLength(3);
      expect(new Set(drills.map((d) => d.task)).size, id).toBe(3);
      for (const { pattern, task, example } of drills) {
        expect(pattern, id).toMatch(/^[^_]*___[^_]*$/);
        expect(pattern, id).toMatch(latin);
        expect(task, id).toMatch(han);
        expect(example, id).toMatch(latin);
        expect(example, id).not.toContain("_");
        const [before, after] = pattern.split("___");
        expect(example.startsWith(before) && example.endsWith(after), id).toBe(true);
        expect(example.length, id).toBeGreaterThan(before.length + after.length);
        expect(
          lines.map((line) => line.en.toLowerCase()),
          id,
        ).not.toContain(example.toLowerCase());
      }
      expect([2, 3], id).toContain(goals.length);
      expect(new Set(goals).size, id).toBe(goals.length);
      for (const goal of goals) expect(goal, id).toMatch(han);
    });
  });
});

describe("local SQLite library", () => {
  let dir: string;
  let store: Store;
  const course: Course = { ...lessons[0], title: "选择咖啡豆烘焙程度", en: "Choosing a roast" };
  const picks: Idea[] = Array.from({ length: 5 }, (_, i) => ({
    title: "新场景" + i,
    en: "New idea " + i,
    category: "social",
  }));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "saylo-test-"));
    vi.stubEnv("SAYLO_DATA_DIR", dir);
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", "");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 4, 9, 23, 58));
    store = new Store(dir);
  });

  function restart() {
    store.db.close();
    store = new Store(dir);
  }

  afterEach(() => {
    store.db.close();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("seeds once, persists a newly selected lesson and deduplicates normalized prompts and titles", () => {
    expect(store.cards()).toHaveLength(100);
    expect(store.lesson("food-1")).toEqual(lessons[0]);
    expect(store.existing(" ORDERING  Coffee! ")).toEqual(lessons[0]);
    const original = store.add("我想挑选咖啡豆。", course);
    expect(original.duplicate).toBe(false);
    expect(original.lesson.added).toBe(Date.now());
    expect(store.cards()[0].id).toBe(original.lesson.id);
    restart();
    expect(store.lesson(original.lesson.id)).toEqual(original.lesson);
    expect(store.add(" 我想挑选咖啡豆 ", lessons[1])).toEqual({
      lesson: original.lesson,
      duplicate: true,
    });
    expect(store.add("怎么挑豆子", { ...course, title: "挑豆子" }).duplicate).toBe(true);
    expect(store.add("选烘焙程度", { ...course, en: "Roast levels" }).duplicate).toBe(true);
    restart();
    expect(store.existing("怎么挑豆子")).toEqual(original.lesson);
    expect(store.cards()).toHaveLength(101);
  });

  it("keeps personal activity out of new databases and exposes only the shared catalog", () => {
    const tables = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((t) => t.name);
    for (const privateTable of ["progress", "saved", "days", "study"]) {
      expect(tables).not.toContain(privateTable);
    }
    expect(store.library()).toEqual({
      lessons: store.cards(),
      connected: false,
      fromEnv: false,
      protected: false,
    });
    vi.stubEnv("OPENROUTER_API_KEY", "synthetic-key-for-test");
    vi.stubEnv("SAYLO_ACCESS_PASSWORD", "synthetic-password-for-test");
    const catalog = store.library();
    expect(catalog).toEqual({
      lessons: store.cards(),
      connected: true,
      fromEnv: true,
      protected: true,
    });
    expect(JSON.stringify(catalog)).not.toContain("synthetic-");
    expect(catalog.lessons[0]).toEqual({
      id: lessons[0].id,
      title: lessons[0].title,
      en: lessons[0].en,
      category: lessons[0].category,
      added: 0,
      goalCount: lessons[0].goals.length,
    });
  });

  it("hashes prompt lookups and only recognizes shared lesson lines as demo speech", () => {
    const prompt = "周三去找咖啡师 Alex 请教";
    const { lesson } = store.add(prompt, course);
    const row = store.db.prepare("SELECT key FROM prompts WHERE id = ?").get(lesson.id);
    expect(row?.key).toMatch(/^[a-f0-9]{64}$/);
    restart();
    expect(store.existing(prompt.toUpperCase())?.id).toBe(lesson.id);
    expect(JSON.stringify(store.library())).not.toContain(prompt);
    expect(store.isDemo(lesson.lines[0].en)).toBe(true);
    expect(store.isDemo("My private response to the barista.")).toBe(false);
  });

  it("pins the first five recommendations per day and adds only a selected course to the library", () => {
    expect(dayKey()).toBe("2026-05-09");
    expect(store.today()).toBeUndefined();
    const tomorrow = picks.map((p) => ({ ...p, title: "明天的" + p.title, en: "Tomorrow " + p.en }));
    expect(store.savePicks(dayKey(), picks)).toEqual(picks);
    expect(store.savePicks(dayKey(), tomorrow)).toEqual(picks);
    restart();
    expect(store.today()).toEqual(picks);
    expect(store.cards()).toHaveLength(100);
    store.add(picks[2].title, { ...course, ...picks[2] });
    expect(store.today()).toEqual(picks);
    expect(store.cards()).toHaveLength(101);
    vi.setSystemTime(new Date(2026, 4, 10, 0, 1));
    expect(store.today()).toBeUndefined();
    store.savePicks(dayKey(), tomorrow);
    restart();
    expect(store.today()).toEqual(tomorrow);
    expect(store.today("2026-05-09")).toEqual(picks);
    expect(store.pastPicks()).toEqual([...tomorrow, ...picks].map((p) => p.title));
    expect(store.cards()).toHaveLength(101);
  });
});

describe("on-device learning records", () => {
  const morning = new Date(2026, 2, 7, 9, 0).getTime();
  const tomorrow = new Date(2026, 2, 8, 9, 0).getTime();
  const id = lessons[0].id;
  const count = lessons[0].goals.length;
  const cards: Card[] = lessons.map(({ id, title, en, category, added, goals }) => ({
    id,
    title,
    en,
    category,
    added,
    goalCount: goals.length,
  }));
  const complete: Run = {
    ...initial(),
    stage: 4,
    achieved: lessons[0].goals.map((_, i) => i),
    review: { summary: "已完成点单。", suggestions: [] },
    messages: [{ role: "user", ...lessons[0].lines[1] }],
  };
  const saved = { lessonId: id, ...lessons[0].lines[1] };
  const phrase: StudyInput = {
    ...saved,
    kind: "phrase",
    cue: "",
    context: "What can I get for you?",
    speaker: "咖啡师",
  };
  const auto: StudyInput = { ...saved, kind: "shadow", cue: "注意 latte 的重音。" };
  const word: StudyInput = { lessonId: id, kind: "word", en: "Latte", zh: "拿铁", cue: "点一杯拿铁" };

  it("requires a real roleplay review with every distinct goal achieved", () => {
    expect(isComplete(complete, count)).toBe(true);
    expect(isComplete({ ...complete, stage: 3 }, count)).toBe(false);
    expect(isComplete({ ...complete, guided: true }, count)).toBe(false);
    expect(isComplete({ ...complete, review: null }, count)).toBe(false);
    expect(isComplete({ ...complete, achieved: Array(count).fill(0) }, count)).toBe(false);
    expect(isComplete(complete, 0)).toBe(false);
    expect(isComplete({ ...complete, messages: [] }, count)).toBe(false);
  });

  it("records local days, protects a completed session from stale writes, and allows explicit replay", () => {
    const active = record(
      emptyProfile(),
      id,
      { ...initial(), stage: 2, drill: 1 },
      count,
      false,
      morning,
    );
    expect(active.progress[0].done).toBe(false);
    const finished = record(active, id, complete, count, false, morning + 1000);
    expect(finished.dates).toEqual(["2026-03-07"]);
    expect(finished.progress).toEqual([{ id, run: complete, updated: morning + 1000, done: true }]);
    expect(record(finished, id, initial(), count, false, tomorrow)).toEqual(finished);
    const replay = record(finished, id, initial(), count, true, tomorrow);
    expect(replay.dates).toEqual(["2026-03-07", "2026-03-08"]);
    expect(replay.progress[0]).toMatchObject({ id, done: false, run: initial() });
  });

  it("coalesces a manual phrase across lessons and removes only a purely manual bookmark", () => {
    const other = { ...phrase, lessonId: lessons[1].id, en: phrase.en.toUpperCase() };
    const first = toggleBookmark(emptyProfile(), phrase, morning);
    expect(first.study).toMatchObject([
      { bookmarked: true, recommended: false, paused: false, due: morning },
    ]);
    expect(collectItem(first, other, tomorrow)).toEqual(first);
    expect(toggleBookmark(first, other, tomorrow).study).toEqual([]);
    const both = collectItem(first, auto, morning + 1);
    expect(both.study).toMatchObject([
      {
        bookmarked: true,
        recommended: true,
        kind: "shadow",
        context: phrase.context,
        speaker: phrase.speaker,
        cue: auto.cue,
      },
    ]);
    const unmarked = toggleBookmark(both, other, morning + 2);
    expect(unmarked.study).toMatchObject([{ bookmarked: false, recommended: true, kind: "shadow" }]);
    expect(toggleBookmark(unmarked, other, morning + 3).study[0].bookmarked).toBe(true);
  });

  it("preserves intervals, active learner choices and context across repeat mistakes", () => {
    const key = studyId(auto);
    const first = collectItem(emptyProfile(), auto, morning);
    expect(collectItem(first, auto, morning)).toEqual(first);
    const learned = grade(first, key, true, morning + 1);
    const paused = editItem(learned, key, "pause", morning + 2);
    expect(paused.study[0]).toMatchObject({ bookmarked: true, paused: true, level: 1 });
    const another = collectItem(
      paused,
      { ...auto, lessonId: lessons[1].id, kind: "drill", context: phrase.context },
      morning + 3,
    );
    expect(another.study).toMatchObject([
      {
        misses: 2,
        due: learned.study[0].due,
        level: 1,
        paused: true,
        bookmarked: true,
        recommended: true,
        context: phrase.context,
      },
    ]);
    expect(reviewPlan(another.study, tomorrow)).toEqual({ queue: [] });
    expect(grade(another, key, false, tomorrow)).toEqual(another);
    const restored = editItem(another, key, "resume", tomorrow);
    expect(reviewPlan(restored.study, tomorrow).queue).toHaveLength(1);
    expect(editItem(restored, key, "remove", tomorrow).study).toEqual([]);
  });

  it("reopens mastered items on a new mistake without using another slot or undoing a pause", () => {
    const key = studyId(phrase);
    let learned = collectItem(emptyProfile(), phrase, morning);
    for (let n = 0; n < 3; n++) learned = grade(learned, key, true, learned.study[0].due);
    expect(isMastered(learned.study[0])).toBe(true);
    const lastReviewed = learned.study[0].lastReviewed!;
    const now = lastReviewed + 5_000;
    const reopened = collectItem(learned, auto, now);
    expect(reviewPlan(reopened.study, now).queue).toMatchObject([
      { id: key, lastReviewed, level: 0, due: now, recommended: true, bookmarked: true },
    ]);
    const retry = grade(reopened, key, false, now);
    expect(collectItem(retry, auto, now + 1).study[0].due).toBe(now + 600_000);
    const paused = editItem(learned, key, "pause", now);
    const preserved = collectItem(paused, auto, now + 1);
    expect(preserved.study[0]).toMatchObject({ paused: true, level: 3, due: learned.study[0].due });
    expect(reviewPlan(preserved.study, now + 1).queue).toEqual([]);
  });

  it("schedules known expressions at local midnight in 1/3/7/14/30 days, resetting misses to ten minutes", () => {
    const item: StudyInput = { ...saved, kind: "expression", cue: "换一种说法" };
    let profile = collectItem(emptyProfile(), item, morning);
    const key = profile.study[0].id;
    expect(profile.study[0]).toMatchObject({ level: 0, due: morning });
    let now = morning;
    for (const [index, days] of [1, 3, 7, 14, 30, 30].entries()) {
      profile = grade(profile, key, true, now);
      const expected = new Date(now);
      expected.setDate(expected.getDate() + days);
      expected.setHours(0, 0, 0, 0);
      expect(profile.study[0]).toMatchObject({
        level: Math.min(index + 1, 4),
        due: expected.getTime(),
        updated: now,
      });
      expect(isMastered(profile.study[0])).toBe(index >= 2);
      now = expected.getTime();
    }
    profile = grade(profile, key, false, now);
    expect(profile.study[0]).toMatchObject({ level: 0, due: now + 600000 });
    expect(profile.dates).toHaveLength(7);
  });

  it("deduplicates a word without resetting its schedule and preserves another meaning", () => {
    const first = collectItem(emptyProfile(), word, morning);
    const learned = grade(first, first.study[0].id, true, morning);
    expect(learned.study[0]).toMatchObject({ bookmarked: true, recommended: false });
    expect(collectItem(learned, { ...word, en: "latte!" }, tomorrow)).toEqual(learned);
    expect(collectItem(learned, { ...word, zh: "牛奶咖啡" }, tomorrow).study).toHaveLength(2);
  });

  it("checks imported profiles before merging and recomputes status and IDs", () => {
    const profile = collectItem(
      record(emptyProfile(), id, complete, count, false, morning),
      word,
      morning,
    );
    const untrusted = {
      ...profile,
      connected: true,
      protected: true,
      key: "do-not-import",
      progress: [{ ...profile.progress[0], done: true, run: { ...complete, achieved: [0, 0] } }],
      study: [{ ...profile.study[0], id: "forged" }],
    };
    const parsed = unpack(untrusted, cards);
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(emptyProfile()).sort());
    expect(parsed.progress[0]).toMatchObject({ done: false, run: { achieved: [0] } });
    expect(parsed.study).toEqual(profile.study);
    const missingReview = {
      ...profile,
      progress: [{ ...profile.progress[0], run: { ...complete, review: null } }],
    };
    expect(unpack(missingReview, cards).progress[0]).toMatchObject({ done: false, run: { stage: 3 } });
    expect(() => unpack(profile, [])).toThrow();
    expect(() => unpack({ ...profile, version: 3 }, cards)).toThrow();
    expect(() => unpack({ ...profile, study: [{ ...profile.study[0], level: 99 }] }, cards)).toThrow();
  });

  it("prioritizes repeat errors, allows retries after ten minutes, and releases fresh slots at local midnight", () => {
    let p = emptyProfile();
    for (let n = 0; n < 7; n++) p = collectItem(p, { ...word, en: "Word " + n }, morning);
    p = collectItem(p, auto, morning + 1);
    p = collectItem(p, auto, morning + 2);
    const now = morning + 5;
    const first = reviewPlan(p.study, now);
    expect(first.queue).toHaveLength(6);
    expect(first.queue[0].id).toBe(studyId(auto));
    const picked = new Set(first.queue.map((item) => item.id));
    for (const item of first.queue) p = grade(p, item.id, item.id !== studyId(auto), now);
    const retry = now + 600_000;
    expect(reviewPlan(p.study, retry - 1)).toEqual({ queue: [], next: retry });
    const next = reviewPlan(p.study, retry);
    expect(next.queue.map((i) => i.id)).toEqual([studyId(auto)]);
    expect(next.queue[0].misses).toBe(3);
    p = grade(p, studyId(auto), true, retry);
    const midnight = new Date(2026, 2, 8).getTime();
    expect(reviewPlan(p.study, retry)).toEqual({ queue: [], next: midnight });
    expect(reviewPlan(p.study, midnight).queue.some((i) => !picked.has(i.id))).toBe(true);
    expect(reviewPlan([], now)).toEqual({ queue: [] });
  });

  function legacy() {
    return {
      version: 1,
      dates: ["2026-03-07"],
      progress: [{ id, updated: morning, done: true, run: complete }],
      saved: [saved, { ...saved, lessonId: lessons[1].id }, { ...saved, en: "Thanks!", zh: "谢谢！" }],
      study: [
        { ...auto, id: "legacy-shadow", level: 2, due: tomorrow, updated: morning },
        { ...word, id: "legacy-word", level: 0, due: morning, updated: morning },
      ],
    };
  }

  it("upgrades v1 shares to one book without losing progress, word meanings, cues or intervals", () => {
    const packet = legacy();
    const p = unpack(packet, cards);
    expect(p.version).toBe(2);
    expect(p).not.toHaveProperty("saved");
    expect(p.progress).toEqual(packet.progress);
    expect(p.dates).toEqual(packet.dates);
    expect(p.study).toHaveLength(3);
    expect(p.study.find((i) => i.id === studyId(phrase))).toMatchObject({
      level: 2,
      due: tomorrow,
      lastReviewed: morning,
      bookmarked: true,
      recommended: true,
      kind: "shadow",
      cue: auto.cue,
    });
    expect(p.study.find((i) => i.kind === "word")).toMatchObject({
      bookmarked: true,
      recommended: false,
    });
    expect(p.study.find((i) => i.en === "Thanks!")).toMatchObject({
      kind: "phrase",
      bookmarked: true,
      recommended: false,
    });
    expect(unpack(JSON.parse(JSON.stringify(p)), cards)).toEqual(p);
    expect(merge(p, unpack(packet, cards))).toEqual(p);
  });

  it("migrates existing local data on read or first write, preserving newer changes from another tab", async () => {
    const v1 = legacy();
    db.value = v1;
    db.read.mockResolvedValueOnce(v1);
    const upgraded = await readProfile();
    expect(db.value).toEqual(upgraded);
    expect(upgraded).toEqual(unpack(v1, cards));
    db.value = v1;
    const changed = await writeProfile((p) => editItem(p, studyId(phrase), "pause", tomorrow));
    expect(changed.version).toBe(2);
    expect(changed.progress).toEqual(v1.progress);
    expect(changed.study[0].paused).toBe(true);
    // Initial read sees v1, but update() sees the newer, already migrated profile.
    db.read.mockResolvedValueOnce(v1);
    expect(await readProfile()).toEqual(changed);
    expect(db.value).toEqual(changed);
  });

  it("merges the newest progress and schedule and deduplicates shared items across sources", () => {
    const local = collectItem(
      collectItem(record(emptyProfile(), id, complete, count, false, tomorrow), phrase, tomorrow),
      word,
      morning,
    );
    const incoming = collectItem(
      record(emptyProfile(), id, initial(), count, false, morning),
      auto,
      morning,
    );
    let reviewed = grade(collectItem(incoming, word, morning), studyId(word), true, tomorrow);
    reviewed = grade(reviewed, studyId(auto), true, morning);
    const result = merge(local, unpack(reviewed, cards));
    expect(result.progress).toEqual(local.progress);
    expect(result.study).toHaveLength(2);
    expect(result.study.find((i) => i.id === studyId(word))).toMatchObject({
      level: 1,
      lastReviewed: tomorrow,
    });
    expect(result.study.find((i) => i.id === studyId(phrase))).toMatchObject({
      bookmarked: true,
      recommended: true,
      level: 1,
      lastReviewed: morning,
      context: phrase.context,
      cue: auto.cue,
    });
    expect(result.dates).toEqual(["2026-03-07", "2026-03-08"]);
    expect(merge(result, reviewed)).toEqual(result);
  });
});
