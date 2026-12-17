import { expect, test, type Page } from "@playwright/test";
import { monoWav } from "../src/ui/audio";
import type { StudyItem } from "../src/lib/model";

test.use({
  viewport: { width: 375, height: 812 },
  isMobile: true,
  hasTouch: true,
  reducedMotion: "reduce",
  serviceWorkers: "block",
});

const first = "Hi! What can I get for you?";
const second = "Could I get an iced latte, please?";
const definition = {
  meaning: "给某人拿来",
  ipa: "ɡɛt",
  example: "What can I get for your friend?",
  translation: "我能给你朋友拿点什么？",
};

async function lesson(page: Page, connected = true) {
  const requests: { word: string; sentence: string }[] = [];
  const spoken: string[] = [];
  const audio = Buffer.from(await monoWav([new Float32Array(3200)]).arrayBuffer());
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path === "/api/library") {
      const { lessons } = await (await route.fetch()).json();
      return route.fulfill({
        json: { lessons, connected, fromEnv: false },
      });
    }
    if (request.method() === "GET" && path === "/api/lesson/food-1") return route.continue();
    if (path === "/api/define") {
      const query = request.postDataJSON();
      requests.push(query);
      if (query.word === "iced latte")
        return route.fulfill({
          json: {
            meaning: "冰拿铁",
            ipa: "aɪst ˈlɑːteɪ",
            example: "An iced latte, please.",
            translation: "请来一杯冰拿铁。",
          },
        });
      return route.fulfill({
        json:
          query.sentence === first
            ? definition
            : {
                meaning: "点一份饮品或食物",
                ipa: "/ɡɛt/",
                example: "Can I get a sandwich?",
                translation: "能来一份三明治吗？",
              },
      });
    }
    if (path === "/api/speech") {
      spoken.push(request.postDataJSON().text);
      return route.fulfill({ contentType: "audio/wav", body: audio });
    }
    return route.fulfill({ status: 404, json: { error: "未模拟的请求" } });
  });
  await page.goto("/#lesson/food-1");
  return { requests, spoken };
}

async function readStudy(page: Page) {
  return page.evaluate(
    () =>
      new Promise<StudyItem[]>((resolve, reject) => {
        const open = indexedDB.open("saylo-device");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction("records").objectStore("records").get("profile");
          db.close();
          req.onerror = () => reject(req.error);
          req.onsuccess = () => resolve(req.result?.study ?? []);
        };
      }),
  );
}

test("手机点查、朗读、收藏和取消单词，刷新后复用同句释义且区分不同语境", async ({ page }) => {
  const { requests, spoken } = await lesson(page);
  const word = (i: number) =>
    page.locator(".lyric").nth(i).getByRole("button", { name: "get", exact: true });
  const card = page.getByRole("dialog", { name: "get" });
  await word(0).tap();
  await expect(card).toContainText(definition.meaning);
  await expect(card).toContainText("/ɡɛt/");
  await expect(card).toContainText(definition.example);
  await expect(card).toContainText(definition.translation);
  const bookmark = card.getByRole("button", { name: "收藏单词" });
  await expect(bookmark).toBeInViewport();
  expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(requests).toEqual([{ word: "get", sentence: first }]);
  await card.getByRole("button", { name: "朗读单词" }).tap();
  await expect.poll(() => spoken).toContain("get");
  await card.getByRole("button", { name: "朗读例句" }).tap();
  await expect.poll(() => spoken).toContain(definition.example);
  await bookmark.tap();
  const remove = card.getByRole("button", { name: "取消收藏" });
  await expect(remove).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => readStudy(page))
    .toContainEqual(
      expect.objectContaining({
        kind: "word",
        bookmarked: true,
        lessonId: "food-1",
        en: "get",
        zh: definition.meaning,
        cue: first,
      }),
    );
  await page.reload();
  await word(0).tap();
  await expect(card).toContainText(definition.meaning);
  await expect(remove).toBeVisible();
  expect(requests).toHaveLength(1);
  await card.getByRole("button", { name: "关闭" }).tap();
  await word(1).tap();
  await expect(card).toContainText("点一份饮品或食物");
  await expect(bookmark).toHaveAttribute("aria-pressed", "false");
  expect(requests).toEqual([
    { word: "get", sentence: first },
    { word: "get", sentence: second },
  ]);
  await card.getByRole("button", { name: "关闭" }).tap();
  await word(0).tap();
  await remove.tap();
  await expect(bookmark).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => readStudy(page)).toEqual([]);
});

test("从原句选择连续短语，整段释义、朗读和收藏", async ({ page }) => {
  const { requests, spoken } = await lesson(page);
  await page.locator(".lyric").nth(1).getByRole("button", { name: "latte", exact: true }).tap();
  const card = page.getByRole("dialog");
  const pick = card.getByRole("button", { name: "选短语" });
  await expect(pick).toHaveAttribute("aria-expanded", "false");
  await expect(card.getByRole("button", { name: "收藏单词" })).toBeVisible();
  await pick.tap();
  await expect(card.getByRole("button", { name: /查询 .*please/ })).toHaveCount(0);
  await card.getByRole("button", { name: "查询 iced latte", exact: true }).tap();
  await expect(card).toContainText("冰拿铁");
  await expect(card.getByRole("heading")).toHaveText("iced latte");
  expect(requests).toEqual([
    { word: "latte", sentence: second },
    { word: "iced latte", sentence: second },
  ]);
  await card.getByRole("button", { name: "朗读短语" }).tap();
  await expect.poll(() => spoken).toContain("iced latte");
  await card.getByRole("button", { name: "收藏短语" }).tap();
  await expect
    .poll(() => readStudy(page))
    .toMatchObject([{ kind: "word", en: "iced latte", zh: "冰拿铁", cue: second, bookmarked: true }]);
  await card.getByRole("button", { name: "返回单词" }).tap();
  await expect(card.getByRole("button", { name: "收藏单词" })).toBeVisible();
  expect(requests).toHaveLength(2);
});

test("查词错误可重试，失败不会写入缓存", async ({ page }) => {
  const { requests } = await lesson(page);
  await page.route(
    "**/api/define",
    (route) =>
      route.fulfill({
        status: 502,
        json: { error: "暂时查不到这个单词。" },
      }),
    { times: 1 },
  );
  await page.locator(".current").getByRole("button", { name: "get", exact: true }).tap();
  const card = page.getByRole("dialog", { name: "get" });
  await expect(card).toContainText("暂时查不到这个单词");
  await card.getByRole("button", { name: "重试" }).tap();
  await expect(card).toContainText(definition.meaning);
  expect(requests).toHaveLength(1);
});

test("没有密钥时保留本地常用词释义和朗读", async ({ page }) => {
  const { requests, spoken } = await lesson(page, false);
  await page.locator(".current").getByRole("button", { name: "Hi", exact: true }).tap();
  const card = page.getByRole("dialog", { name: "Hi" });
  await expect(card).toContainText("常用义");
  await expect(card).toContainText("你好");
  await card.getByRole("button", { name: "朗读单词" }).tap();
  await expect.poll(() => spoken).toContain("Hi");
  expect(requests).toHaveLength(0);
});
