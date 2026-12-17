import { test, expect, type Page } from "@playwright/test";
import { monoWav } from "../src/ui/audio";
import type { Profile } from "../src/lib/device";
import { initial } from "../src/lib/model";

test.use({ serviceWorkers: "block", viewport: { width: 360, height: 780 }, reducedMotion: "reduce" });
const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });

async function profile(p: Page, data?: unknown) {
  return p.evaluate(
    (value) =>
      new Promise<Profile>((resolve, reject) => {
        const open = indexedDB.open("saylo-device");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("records", value ? "readwrite" : "readonly");
          const records = tx.objectStore("records");
          if (value) records.put(value, "profile");
          const get = records.get("profile");
          tx.oncomplete = () => resolve(get.result);
          tx.onabort = () => reject(tx.error);
          db.close();
        };
      }),
    data,
  );
}

test("旧版收藏与错题合并，按来源筛选，暂停、恢复和删除不会丢失其他进度", async ({ page }) => {
  await page.goto("/#me");
  await expect(page.locator(".stats b")).toHaveText(["0", "0", "0"]);
  const now = Date.now();
  const first = { lessonId: "food-1", en: "To go, please.", zh: "带走，谢谢。" };
  const second = { lessonId: "food-1", en: "A medium, please.", zh: "中杯，谢谢。" };
  const progress = [
    { id: "food-1", run: { ...initial(), stage: 1, line: 7 }, done: false, updated: now },
  ];
  await profile(page, {
    version: 1,
    dates: ["2026-03-15"],
    progress,
    saved: [first, second],
    study: [
      { ...first, id: "oldFirst", kind: "shadow", cue: "重音", level: 0, due: now, updated: now },
      {
        ...first,
        id: "oldWord",
        kind: "word",
        en: "latte",
        zh: "拿铁",
        cue: "An iced latte.",
        level: 3,
        due: now + 86400000,
        updated: now,
      },
      {
        ...first,
        id: "oldError",
        kind: "drill",
        en: "A small, please.",
        zh: "改成小杯",
        cue: "注意冠词。",
        level: 0,
        due: now,
        updated: now,
      },
    ],
  });
  await page.reload();
  await expect(page.locator(".stats b")).toHaveText(["1", "0", "4"]);
  expect(await profile(page)).toMatchObject({ version: 2, progress });
  await button(page, "表达本").click();
  const entries = page.locator(".book-entry");
  await expect(entries).toHaveCount(4);
  await button(page, "我的收藏").click();
  await expect(entries).toHaveCount(3);
  await button(page, "已掌握").click();
  await expect(entries).toHaveCount(1);
  await expect(entries).toContainText("latte");
  await button(page, "AI 推荐").click();
  await expect(entries).toHaveCount(2);
  await entries.filter({ hasText: first.en }).getByRole("button", { name: "管理表达" }).click();
  await button(page, "仅收藏，不复习").click();
  await expect(page.locator(".study-row")).toContainText("2 项待复习");
  await expect(entries.filter({ hasText: first.en })).toContainText("仅收藏");
  await entries.filter({ hasText: "A small" }).getByRole("button", { name: "管理表达" }).click();
  await button(page, "从表达本移除").click();
  await expect(entries).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".stats b")).toHaveText(["1", "0", "3"]);
  await expect(page.locator(".study-row")).toContainText("1 项待复习");
  await button(page, "表达本").click();
  await entries.filter({ hasText: first.en }).getByRole("button", { name: "管理表达" }).click();
  await button(page, "恢复复习").click();
  await expect(page.locator(".study-row")).toContainText("2 项待复习");
  expect((await profile(page)).progress).toEqual(progress);
  expect(await page.evaluate(() => document.body.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("从对话收藏到场景复习，转写可修改，接受意思相同的回答", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(MediaDevices.prototype, "getUserMedia", {
      value: async () => {
        const audio = new AudioContext();
        await audio.resume();
        const source = audio.createOscillator();
        const output = audio.createMediaStreamDestination();
        source.connect(output);
        source.start();
        return output.stream;
      },
    });
  });
  const spoken: string[] = [];
  const answers: unknown[] = [];
  const wav = Buffer.from(await monoWav([new Float32Array(4096)]).arrayBuffer());
  await page.route("**/api/library", async (route) => {
    const response = await route.fetch();
    return route.fulfill({ json: { ...(await response.json()), connected: true } });
  });
  await page.route("**/api/speech", (route) => {
    spoken.push(route.request().postDataJSON().text);
    return route.fulfill({ contentType: "audio/wav", body: wav });
  });
  await page.route("**/api/transcribe", (route) => route.fulfill({ json: { text: "I'll take it" } }));
  await page.route("**/api/rehearse/food-1", (route) => {
    answers.push(route.request().postDataJSON());
    return route.fulfill({
      json: { ok: true, tip: "自然地表达了外带。", natural: "I'll take it to go, please." },
    });
  });
  await page.goto("/#me");
  await expect(page.locator(".stats")).toBeVisible();
  await page.goto("/#lesson/food-1");
  await button(page, "To go, please.").click();
  await button(page, "收藏表达").click();
  await expect(button(page, "取消收藏")).toBeVisible();
  await button(page, "退出练习").click();
  await page.locator(".study-row").click();
  const question = "Sounds good. Is that for here or to go?";
  await expect(page.locator(".study-context")).toContainText(question);
  await expect(page.locator(".study-context")).toContainText("咖啡师");
  await button(page, "播放对方的话").click();
  await expect.poll(() => spoken.includes(question)).toBe(true);
  await button(page, "开始录音").click();
  await expect(page.locator(".capturing")).toContainText(/[1-9]s/);
  await expect(button(page, "查看表达")).toBeDisabled();
  await button(page, "结束录音").click();
  const input = page.getByLabel("英文回答");
  await expect(input).toHaveValue("I'll take it");
  expect(answers).toHaveLength(0);
  const answer = "I'll take it with me, thanks.";
  await input.fill(answer);
  await button(page, "发送").click();
  await expect(page.locator(".study-feedback")).toContainText("表达自然");
  expect(answers).toEqual([
    { kind: "phrase", en: "To go, please.", zh: "带走，谢谢。", context: question, answer },
  ]);
  await button(page, "完成复习").click();
  await button(page, "知道了").click();
  await expect(page.locator(".study-row")).toContainText("本轮已完成");
  const item = (await profile(page)).study[0];
  expect(item).toMatchObject({ level: 1, bookmarked: true, misses: 0 });
  expect(JSON.stringify(item)).not.toContain(answer);
});

test("复习失败保留回答，答错后重试成功，收录的短语不重复", async ({ page }) => {
  await page.route("**/api/library", async (route) => {
    const response = await route.fetch();
    return route.fulfill({ json: { ...(await response.json()), connected: true } });
  });
  const submissions: string[] = [];
  await page.route("**/api/rehearse/food-1", (route) => {
    const { kind, en, answer } = route.request().postDataJSON();
    expect(kind).toBe("word");
    expect(en).toBe("oat milk");
    submissions.push(answer);
    if (submissions.length === 1) return route.fulfill({ status: 502, json: { error: "暂时无法连接" } });
    return route.fulfill({
      json: {
        ok: answer.includes("oat milk"),
        tip: "试着说出牛奶的种类。",
        natural: "Can I get oat milk?",
      },
    });
  });
  await page.goto("/#me");
  await expect(page.locator(".stats")).toBeVisible();
  await profile(page, {
    version: 1,
    dates: [],
    saved: [],
    progress: [],
    study: [
      {
        id: "old",
        kind: "word",
        lessonId: "food-1",
        en: "oat milk",
        zh: "燕麦奶",
        due: 0,
        updated: 1,
        level: 0,
        cue: "I'll go with oat milk.",
      },
    ],
  });
  await page.reload();
  await page.locator(".study-row").click();
  await expect(page.locator(".study-prompt")).toContainText("用这个短语说一句话");
  const input = page.getByLabel("英文回答");
  await input.fill("A latte, please.");
  await button(page, "发送").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("暂时无法连接");
  await expect(input).toHaveValue("A latte, please.");
  expect((await profile(page)).study[0]).not.toHaveProperty("lastReviewed", expect.any(Number));
  await button(page, "发送").click();
  await expect(page.locator(".study-feedback")).toContainText("再练一练");
  const failed = (await profile(page)).study[0];
  expect(failed.due - failed.lastReviewed!).toBe(600_000);
  await button(page, "再试一次").click();
  await input.fill("Could I get oat milk with that?");
  await button(page, "发送").click();
  await expect(page.locator(".study-feedback")).toContainText("表达自然");
  await button(page, "完成复习").click();
  await button(page, "知道了").click();
  await expect(page.locator(".stats b")).toHaveText(["1", "0", "1"]);
  expect((await profile(page)).study).toMatchObject([{ level: 1, misses: 1, bookmarked: true }]);
  expect(submissions).toHaveLength(3);
});
