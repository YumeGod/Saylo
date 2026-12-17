import { createStore, get, update } from "idb-keyval";
import { z } from "zod";
import {
  dayKey,
  isComplete,
  isMastered,
  studyId,
  type Card,
  type Progress,
  type Run,
  type StudyInput,
  type StudyItem,
} from "./model";

export type Profile = {
  version: 2;
  progress: Progress[];
  dates: string[];
  study: StudyItem[];
};
export function emptyProfile(): Profile {
  return { version: 2, progress: [], dates: [], study: [] };
}

type Legacy = Omit<z.infer<typeof legacyBackup>, "progress"> & { progress: Progress[] };
let records: ReturnType<typeof createStore> | undefined;
const store = () => (records ??= createStore("saylo-device", "records"));
export async function readProfile(): Promise<Profile> {
  const data = await get<Profile | Legacy>("profile", store());
  if (!data) return emptyProfile();
  // Re-read inside the write transaction. A second tab may already have migrated it.
  if (data.version === 1) return writeProfile((p) => p);
  if (data.version !== 2) throw new Error("本机学习数据版本不兼容。");
  return data;
}
export async function writeProfile(change: (profile: Profile) => Profile) {
  let result: Profile;
  await update<Profile | Legacy>(
    "profile",
    (prev) => {
      const current = prev?.version === 1 ? migrate(prev) : (prev ?? emptyProfile());
      if (current.version !== 2) throw new Error("本机学习数据版本不兼容。");
      return (result = change(current));
    },
    store(),
  );
  return result!;
}

function activity(profile: Profile, now: number) {
  const today = dayKey(new Date(now));
  return profile.dates.includes(today) ? profile.dates : [...profile.dates, today];
}
export function record(
  profile: Profile,
  id: string,
  run: Run,
  goalCount: number,
  reset = false,
  now = Date.now(),
): Profile {
  // A stale tab cannot silently replace a finished summary.
  if (!reset && profile.progress.some((p) => p.id === id && p.done)) return profile;
  const progress = [
    { id, run, updated: now, done: isComplete(run, goalCount) },
    ...profile.progress.filter((p) => p.id !== id),
  ];
  return { ...profile, progress, dates: activity(profile, now) };
}

const intervals = [1, 3, 7, 14, 30];
const retry = 10 * 60 * 1000;
const perDay = 6;
const manual = (input: StudyInput) => input.kind === "word" || input.kind === "phrase";
const latest = (a: { updated: number }, b: { updated: number }) => b.updated - a.updated;

function entry(input: StudyInput, now: number): StudyItem {
  const bookmarked = manual(input);
  return {
    ...input,
    id: studyId(input),
    due: now,
    updated: now,
    level: 0,
    bookmarked,
    recommended: !bookmarked,
    paused: false,
    misses: bookmarked ? 0 : 1,
  };
}

function replace(profile: Profile, item: StudyItem) {
  return { ...profile, study: [item, ...profile.study.filter((v) => v.id !== item.id)] };
}

// Prefer the exercise's coaching cue when a manually saved line is also a
// recommendation. Keep its original dialogue context for listening practice.
function combine(a: StudyItem, b: StudyItem): StudyItem {
  const [newer, older] = a.updated >= b.updated ? [a, b] : [b, a];
  const source = newer.recommended || !older.recommended ? newer : older;
  const reviewed = (older.lastReviewed ?? -1) > (newer.lastReviewed ?? -1) ? older : newer;
  return {
    ...source,
    context: source.context || newer.context || older.context,
    speaker: source.speaker || newer.speaker || older.speaker,
    bookmarked: a.bookmarked || b.bookmarked,
    recommended: a.recommended || b.recommended,
    paused: newer.bookmarked ? newer.paused : older.paused,
    level: reviewed.level,
    due: reviewed.due,
    lastReviewed: reviewed.lastReviewed,
    misses: Math.max(a.misses, b.misses),
    updated: newer.updated,
  };
}

export function collectItem(profile: Profile, input: StudyInput, now = Date.now()): Profile {
  const item = entry(input, now);
  const old = profile.study.find((v) => v.id === item.id);
  if (!old) return replace(profile, item);
  if (item.bookmarked && old.bookmarked) return profile;
  // The same result may arrive twice. Count distinct mistakes without resetting
  // a learner's intervals or overriding their choice of bookmark-only mode.
  if (
    item.recommended &&
    old.recommended &&
    old.level === 0 &&
    old.updated === now &&
    old.kind === input.kind &&
    old.cue === input.cue
  )
    return profile;
  const merged = combine(item, old);
  const relearn = item.recommended && !old.paused && isMastered(old);
  return replace(profile, {
    ...merged,
    level: relearn ? 0 : old.level,
    due: relearn ? now : old.due,
    lastReviewed: old.lastReviewed,
    misses: old.misses + Number(item.recommended),
  });
}

export function toggleBookmark(profile: Profile, input: StudyInput, now = Date.now()): Profile {
  const id = studyId(input);
  const old = profile.study.find((v) => v.id === id);
  if (!old) return replace(profile, { ...entry(input, now), bookmarked: true });
  if (old.bookmarked && !old.recommended) return editItem(profile, id, "remove", now);
  return replace(profile, {
    ...old,
    bookmarked: !old.bookmarked,
    paused: false,
    updated: now,
    context: old.context || input.context,
    speaker: old.speaker || input.speaker,
  });
}

export function editItem(
  profile: Profile,
  id: string,
  action: "pause" | "resume" | "remove",
  now = Date.now(),
): Profile {
  const old = profile.study.find((v) => v.id === id);
  if (!old) return profile;
  if (action === "remove") return { ...profile, study: profile.study.filter((v) => v.id !== id) };
  return replace(profile, {
    ...old,
    paused: action === "pause",
    bookmarked: action === "pause" || old.bookmarked,
    updated: now,
  });
}

export function grade(profile: Profile, id: string, known: boolean, now = Date.now()): Profile {
  const item = profile.study.find((v) => v.id === id);
  if (!item || item.paused) return profile;
  const next = new Date(now);
  next.setDate(next.getDate() + intervals[item.level]);
  next.setHours(0, 0, 0, 0);
  const graded = replace(profile, {
    ...item,
    level: known ? Math.min(item.level + 1, intervals.length - 1) : 0,
    due: known ? next.getTime() : now + retry,
    misses: item.misses + Number(!known),
    updated: now,
    lastReviewed: now,
  });
  return { ...graded, dates: activity(profile, now) };
}

export function reviewPlan(items: StudyItem[], now = Date.now()): { queue: StudyItem[]; next?: number } {
  const today = new Date(now).setHours(0, 0, 0, 0);
  const tomorrow = new Date(now).setHours(24, 0, 0, 0);
  const seenToday = (item: StudyItem) =>
    item.lastReviewed !== undefined && item.lastReviewed >= today && item.lastReviewed < tomorrow;
  const slots = Math.max(0, perDay - items.filter(seenToday).length);
  const due: StudyItem[] = [];
  let next = Infinity;
  for (const item of items) {
    if (item.paused) continue;
    // Retrying a miss uses the same daily slot, even after all six are used.
    const eligible = slots || seenToday(item) ? item.due : Math.max(tomorrow, item.due);
    if (eligible > now) next = Math.min(next, eligible);
    else due.push(item);
  }
  due.sort((a, b) => b.misses - a.misses || a.due - b.due);
  let fresh = 0;
  const queue = due.filter((item) => seenToday(item) || ++fresh <= slots).slice(0, perDay);
  if (queue.length < due.length) next = Math.min(next, tomorrow);
  return Number.isFinite(next) ? { queue, next } : { queue };
}

const text = z.string().max(8000);
const lessonId = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);
const timestamp = z.int().nonnegative().max(8640000000000000);
const runSchema = z.object({
  stage: z.int().min(0).max(4),
  line: z.int().min(0).max(11),
  drill: z.int().min(0).max(2),
  messages: z.array(z.object({ role: z.enum(["assistant", "user"]), en: text, zh: text })).max(100),
  achieved: z.array(z.int().min(0).max(2)).max(3),
  hint: text,
  guided: z.boolean(),
  review: z
    .object({
      summary: text,
      suggestions: z.array(z.object({ original: text, natural: text, reason: text })).max(10),
    })
    .nullable(),
});
const fields = {
  progress: z.array(z.object({ id: lessonId, updated: timestamp, run: runSchema })),
  dates: z.array(z.iso.date()),
};
const saved = z.object({ lessonId, en: text, zh: text });
const legacyItem = saved.extend({
  kind: z.enum(["word", "shadow", "drill", "expression"]),
  cue: text,
  updated: timestamp,
  due: timestamp,
  level: z
    .int()
    .min(0)
    .max(intervals.length - 1),
});
const legacyBackup = z.object({
  ...fields,
  version: z.literal(1),
  saved: z.array(saved),
  study: z.array(legacyItem),
});
const backup = z.discriminatedUnion("version", [
  legacyBackup,
  z.object({
    ...fields,
    version: z.literal(2),
    study: z.array(
      legacyItem.extend({
        kind: legacyItem.shape.kind.or(z.literal("phrase")),
        context: text.optional(),
        speaker: text.optional(),
        bookmarked: z.boolean(),
        recommended: z.boolean(),
        paused: z.boolean(),
        misses: z.int().nonnegative(),
        lastReviewed: timestamp.optional(),
      }),
    ),
  }),
]);

function dedupe(study: StudyItem[]) {
  const items = new Map<string, StudyItem>();
  for (const item of study) {
    const other = items.get(item.id);
    items.set(item.id, other ? combine(other, item) : item);
  }
  return [...items.values()].sort(latest);
}

function migrate(old: Legacy): Profile {
  // v1 did not timestamp bookmarks. Use a stable baseline so re-importing a
  // legacy packet cannot move a newer review schedule back to the start.
  const bookmarks = old.saved.map((s) => entry({ ...s, kind: "phrase", cue: "" }, 0));
  const study = old.study.map((item) => {
    const missed = item.level === 0 && item.due === item.updated + retry;
    return {
      ...entry(item, item.updated),
      level: item.level,
      due: item.due,
      misses: Number(!manual(item)) + Number(missed),
      lastReviewed: item.level > 0 || missed ? item.updated : undefined,
    };
  });
  return {
    version: 2,
    progress: old.progress,
    dates: old.dates,
    study: dedupe([...study, ...bookmarks]),
  };
}

// Only accept learner data. Recompute derived keys and completion flags locally.
export function unpack(raw: unknown, cards: Card[]): Profile {
  const parsed = backup.safeParse(raw);
  if (!parsed.success) throw new Error("分享数据不完整或版本不兼容，请在原设备重新导出。");
  const data = parsed.data;
  const catalog = new Map(cards.map((c) => [c.id, c.goalCount]));
  const progress = data.progress.map((p) => {
    const count = catalog.get(p.id);
    if (!count) throw new Error("场景库缺少相关课程，请刷新页面后重新导出。");
    const run = p.run;
    run.achieved = [...new Set(run.achieved.filter((i) => i < count))];
    if (run.stage === 4 && !run.review) run.stage = 3;
    return { ...p, run, done: isComplete(run, count) };
  });
  if (data.version === 1) return migrate({ ...data, progress });
  return {
    ...data,
    progress,
    study: dedupe(data.study.map((item) => ({ ...item, id: studyId(item) }))),
  };
}

export function merge(current: Profile, incoming: Profile): Profile {
  const progress = new Map<string, Progress>();
  for (const item of [...current.progress, ...incoming.progress]) {
    const old = progress.get(item.id);
    if (!old || item.updated > old.updated) progress.set(item.id, item);
  }
  return {
    version: 2,
    progress: [...progress.values()].sort(latest),
    study: dedupe([...current.study, ...incoming.study]),
    dates: [...new Set([...current.dates, ...incoming.dates])].sort(),
  };
}
