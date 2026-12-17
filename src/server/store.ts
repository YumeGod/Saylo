import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  categories,
  norm,
  dayKey,
  type Card,
  type Category,
  type Course,
  type Idea,
  type Lesson,
  type Catalog,
} from "../lib/model";

export const directory = () => process.env.SAYLO_DATA_DIR || join(process.cwd(), ".saylo");
const keyFile = () => join(directory(), "openrouter.key");
export const envKey = () => process.env.OPENROUTER_API_KEY?.trim();
export function getKey() {
  return envKey() || (existsSync(keyFile()) ? readFileSync(keyFile(), "utf8").trim() : "");
}
const promptKey = (key: string) => createHash("sha256").update(key).digest("hex");

type Source = [string, string, string, string, string[], [string, string, string][], string[]];
export function builtins() {
  return (Object.keys(categories) as Category[]).flatMap((category) => {
    const rows: Source[] = JSON.parse(
      readFileSync(join(process.cwd(), "data", category + ".json"), "utf8"),
    );
    return rows.map(([title, en, partner, learner, lines, drills, goals], i): Lesson => ({
      id: category + "-" + (i + 1),
      title,
      en,
      category,
      partner,
      learner,
      added: 0,
      goals,
      lines: lines.map((line) => {
        const [en, zh] = line.split("|");
        return { en, zh };
      }),
      drills: drills.map(([pattern, task, example]) => ({ pattern, task, example })),
    }));
  });
}

export class Store {
  db: DatabaseSync;
  constructor(dir = directory()) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, "saylo.db"));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=4000;
      CREATE TABLE IF NOT EXISTS lessons(id TEXT PRIMARY KEY, title TEXT, en TEXT, category TEXT, added INTEGER, content TEXT);
      CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY, picks TEXT);
      CREATE TABLE IF NOT EXISTS prompts(key TEXT PRIMARY KEY,id TEXT);
    `);
    const version = this.db.prepare("PRAGMA user_version").get()!.user_version;
    if (Number(version) < 2) {
      const lessons = builtins();
      if (lessons.length !== 100) throw new Error("Expected 100 bundled lessons");
      this.transaction(() => {
        lessons.forEach((l) => this.put(l));
        this.db.exec("PRAGMA user_version=2");
      });
    }
  }
  private transaction(fn: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private put(l: Lesson) {
    this.db
      .prepare("INSERT OR REPLACE INTO lessons VALUES (?,?,?,?,?,?)")
      .run(l.id, l.title, l.en, l.category, l.added, JSON.stringify(l));
  }
  cards(): Card[] {
    return this.db
      .prepare(
        "SELECT id,title,en,category,added,json_array_length(content, '$.goals') AS goalCount FROM lessons ORDER BY added DESC,rowid ASC",
      )
      .all() as Card[];
  }
  lesson(id: string): Lesson | undefined {
    const row = this.db.prepare("SELECT content FROM lessons WHERE id=?").get(id);
    if (row) return JSON.parse(row.content as string);
  }
  existing(prompt: string) {
    const key = norm(prompt);
    const row = this.db.prepare("SELECT id FROM prompts WHERE key=?").get(promptKey(key));
    if (row) return this.lesson(row.id as string);
    const found = this.cards().find((c) => [c.title, c.en].some((n) => norm(n) === key));
    return found ? this.lesson(found.id) : undefined;
  }
  add(prompt: string, course: Course) {
    const existing = this.existing(prompt) || this.existing(course.title) || this.existing(course.en);
    const lesson: Lesson = existing ?? { ...course, id: randomUUID(), added: Date.now() };
    this.transaction(() => {
      if (!existing) this.put(lesson);
      this.db
        .prepare("INSERT OR REPLACE INTO prompts VALUES (?,?)")
        .run(promptKey(norm(prompt)), lesson.id);
    });
    return { lesson, duplicate: !!existing };
  }
  isDemo(text: string) {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM lessons, json_each(lessons.content, '$.lines') AS line WHERE json_extract(line.value, '$.en')=? LIMIT 1",
        )
        .get(text),
    );
  }
  today(day = dayKey()): Idea[] | undefined {
    const row = this.db.prepare("SELECT picks FROM daily WHERE day=?").get(day);
    if (row) return JSON.parse(row.picks as string);
  }
  savePicks(day: string, picks: Idea[]) {
    this.db.prepare("INSERT OR IGNORE INTO daily VALUES(?,?)").run(day, JSON.stringify(picks));
    return this.today(day)!;
  }
  pastPicks() {
    return this.db
      .prepare("SELECT picks FROM daily ORDER BY day DESC LIMIT 28")
      .all()
      .flatMap((x) => (JSON.parse(x.picks as string) as Idea[]).map((p) => p.title));
  }
  library(): Catalog {
    return {
      lessons: this.cards(),
      protected: Boolean(process.env.SAYLO_ACCESS_PASSWORD),
      connected: !!getKey(),
      fromEnv: !!envKey(),
    };
  }
}
let singleton: Store | undefined;
export function store() {
  return (singleton ??= new Store());
}
