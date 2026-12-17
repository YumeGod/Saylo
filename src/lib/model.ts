export const categories = {
  food: "餐饮",
  shopping: "购物",
  transit: "交通",
  home: "居住",
  social: "社交",
  campus: "校园",
  work: "职场",
  travel: "旅行",
  health: "健康",
  errands: "日常事务",
};
export type Category = keyof typeof categories;
export type Idea = { title: string; en: string; category: Category };
export type Line = { en: string; zh: string };
export type Drill = { pattern: string; task: string; example: string };
export type Course = Idea & {
  partner: string;
  learner: string;
  lines: Line[];
  drills: Drill[];
  goals: string[];
};
export type Lesson = Course & { id: string; added: number };
export type Card = Idea & { id: string; added: number; goalCount?: number };
export type Message = Line & { role: "user" | "assistant" };
export type Feedback = { words: string[]; tip: string; recommend: boolean };
export type Check = { ok: boolean; tip: string; natural: string };
export type DrillCheck = Check & { recommend: boolean };
export type Reply = Line & { achieved: number[]; hint: string };
export type Review = {
  summary: string;
  suggestions: { original: string; natural: string; reason: string }[];
};
export type ReviewResult = Review & { recovered: number[]; recommendation: number | null };
export type Run = {
  stage: number;
  line: number;
  drill: number;
  messages: Message[];
  achieved: number[];
  hint: string;
  review: Review | null;
  guided: boolean;
};
export function initial(): Run {
  return {
    stage: 0,
    line: 0,
    drill: 0,
    messages: [],
    achieved: [],
    hint: "",
    review: null,
    guided: false,
  };
}
export type Progress = { id: string; updated: number; done: boolean; run: Run };
export type StudyInput = {
  lessonId: string;
  kind: "word" | "phrase" | "shadow" | "drill" | "expression";
  en: string;
  zh: string;
  cue: string;
  context?: string;
  speaker?: string;
};
export type StudyItem = StudyInput & {
  id: string;
  due: number;
  updated: number;
  level: number;
  bookmarked: boolean;
  recommended: boolean;
  paused: boolean;
  misses: number;
  lastReviewed?: number;
};
export function studyId(item: StudyInput) {
  return item.kind === "word"
    ? "word:" + norm(item.en) + ":" + norm(item.zh)
    : "phrase:" + norm(item.en);
}
export function isMastered(item: StudyItem) {
  return item.level >= 3;
}
export type Definition = { meaning: string; ipa: string; example: string; translation: string };
export function isComplete(run: Run, goalCount: number): boolean {
  return (
    run.stage === 4 &&
    Boolean(run.review) &&
    !run.guided &&
    run.messages.some((m) => m.role === "user" && m.en.trim()) &&
    goalCount > 0 &&
    Array.from({ length: goalCount }, (_, i) => i).every((i) => run.achieved.includes(i))
  );
}
export type Library = Catalog & {
  progress: Progress[];
  study: StudyItem[];
  days: number;
};
export type Catalog = {
  lessons: Card[];
  protected?: boolean;
  offline?: boolean;
  connected: boolean;
  fromEnv: boolean;
};
export const steps = ["听对话", "逐句跟读", "句型替换", "场景实战", "复盘"];
export function dayKey(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
export function norm(s: string) {
  return s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]/gu, "");
}
