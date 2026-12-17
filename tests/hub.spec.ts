import { Buffer } from "node:buffer";
import { expect, test, type Page } from "@playwright/test";
import type { Idea, Catalog } from "../src/lib/model";
import { monoWav } from "../src/ui/audio";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

const ideas: Idea[] = [
  { title: "电话确认看房时间", en: "Confirming a tour by phone", category: "home" },
  { title: "向室友借野餐垫", en: "Borrowing a picnic blanket", category: "social" },
  { title: "补办社团会员证", en: "Replacing a club membership card", category: "campus" },
  { title: "预约搬运钢琴", en: "Moving a piano", category: "errands" },
  { title: "邀请同事参加读书会", en: "Inviting a coworker to a book club", category: "work" },
];

// Read the real bundled catalog, but isolate state from other Playwright workers.
// Every costly endpoint, including preview audio, is stubbed.
async function intercept(page: Page, connected = false) {
  const prompts: string[] = [];
  const previews: number[] = [];
  const audio = Buffer.from(await monoWav([new Float32Array(3200)]).arrayBuffer());
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "GET" && path === "/api/library") {
      const response = await route.fetch();
      const lib: Catalog = await response.json();
      return route.fulfill({
        json: {
          lessons: lib.lessons.filter((l) => !l.added),
          connected,
          fromEnv: false,
        },
      });
    }
    if (req.method() === "GET" && path.startsWith("/api/lesson/")) return route.continue();
    if (path === "/api/daily") {
      return route.fulfill({ json: { day: "2026-05-09", ideas, refreshAfterMs: 3600000 } });
    }
    if (path === "/api/generate") {
      prompts.push(req.postDataJSON().prompt);
      if (prompts.length === 1) {
        return route.fulfill({ status: 502, json: { error: "生成失败，请重试。" } });
      }
      // The retry finds an existing, semantically equivalent course.
      return route.fulfill({ json: { lesson: { id: "home-1" }, duplicate: true } });
    }
    if (path === "/api/speech") {
      previews.push(req.postDataJSON().voice);
      return route.fulfill({ contentType: "audio/wav", body: audio });
    }
    return route.fulfill({ status: 404, json: { error: "未模拟的测试请求" } });
  });
  return { prompts, previews };
}

test.describe("推荐换日", () => {
  test.use({ timezoneId: "Asia/Tokyo" });
  test("设备先过零点，直到服务器换日才更新推荐", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-05-09T14:59:10Z") });
    await intercept(page, true);
    let requests = 0;
    const next = ideas.slice().reverse();
    await page.route("**/api/daily", (route) => {
      requests++;
      return route.fulfill({
        json:
          requests === 1
            ? { day: "2026-05-09", ideas, refreshAfterMs: 135000 }
            : { day: "2026-05-10", ideas: next, refreshAfterMs: 86400000 },
      });
    });
    await page.goto("/");
    const tiles = page.locator(".daily .tile strong");
    await expect(tiles).toHaveText(ideas.map((i) => i.title));
    await page.clock.fastForward(65000);
    await expect(tiles).toHaveText(ideas.map((i) => i.title));
    expect(requests).toBe(1);
    await page.clock.fastForward(75000);
    await expect(tiles).toHaveText(next.map((i) => i.title));
    expect(requests).toBe(2);
  });
});

async function fits(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

for (const width of [1280, 375, 390, 430]) {
  test(`对话首页、场景库、学习记录和设置布局 · ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await intercept(page);
    await page.goto("/");
    const nav = page.getByRole("navigation");
    await expect(nav.getByRole("link")).toHaveCount(3);
    await expect(page.getByRole("heading", { name: "Ordering coffee" })).toBeVisible();
    await expect(page.getByRole("button", { name: "开始练习" })).toBeInViewport();
    await expect(page.getByRole("heading", { name: "精选场景" })).toBeVisible();
    await expect(page.locator(".daily .tile")).toHaveCount(5);
    if (width < 680) await expect(nav).toHaveCSS("position", "fixed");
    await fits(page);

    await page.getByRole("button", { name: "设置" }).click();
    const settings = page.getByRole("dialog", { name: "设置" });
    await expect(settings.getByRole("heading", { name: "添加到主屏幕" })).toBeVisible();
    await expect(settings.getByRole("button", { name: "导出数据" })).toBeEnabled();
    expect(await settings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await settings.getByRole("button", { name: "关闭" }).click();

    await nav.getByRole("link", { name: "场景库" }).click();
    const tiles = page.locator(".tiles .tile");
    await expect(tiles).toHaveCount(100);
    await fits(page);
    await page.getByRole("button", { name: "餐饮" }).click();
    await expect(tiles).toHaveCount(10);
    const search = page.getByPlaceholder("搜索中文或英文场景");
    await search.fill("ORDERING coffee");
    await expect(tiles).toHaveCount(1);
    await expect(tiles.first()).toContainText("在咖啡店点单");
    await search.fill("咖啡店点单");
    await expect(tiles).toHaveCount(1);
    const filter = page.getByRole("combobox", { name: "学习状态" });
    await filter.selectOption({ label: "已完成" });
    await expect(page.getByText("没有匹配的场景", { exact: false })).toBeVisible();
    await filter.selectOption({ label: "未开始" });
    await expect(tiles).toHaveCount(1);
    await page.getByRole("button", { name: "清空搜索" }).click();
    await expect(tiles).toHaveCount(10);
    await nav.getByRole("link", { name: "我的" }).click();
    await expect(page.getByRole("heading", { name: "我的学习" })).toBeVisible();
    await page.getByRole("button", { name: "表达本" }).click();
    await expect(page.getByText("在练习中点收藏", { exact: false })).toBeVisible();
    await fits(page);
  });
}

test("未连接时说明服务端配置且不暴露密钥输入框", async ({ page }) => {
  await intercept(page);
  await page.goto("/");
  await page.getByLabel("自定义场景").fill("借用露营车");
  await page.getByRole("button", { name: "生成场景" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toContainText("生成新课程需要连接 OpenRouter");
  await expect(dialog.getByPlaceholder("输入 OpenRouter API Key")).toHaveCount(0);
  await expect(dialog).toContainText("请在服务端配置");
});

test("选择推荐才生成，失败后保留输入并可重试", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { prompts } = await intercept(page, true);
  await page.goto("/");
  const pick = page.getByRole("button", { name: new RegExp(ideas[0].title) });
  await expect(pick).toBeVisible();
  expect(prompts).toHaveLength(0);
  await pick.click();
  const dialog = page.getByRole("dialog", { name: "自定义场景" });
  await expect(dialog).toContainText("生成失败，请重试。");
  await expect(dialog.getByRole("textbox")).toHaveValue(ideas[0].title);
  await fits(page);
  await dialog.getByRole("button", { name: "生成场景" }).click();
  await expect(page).toHaveURL(/#lesson\/home-1$/);
  await expect(page.locator(".practice")).toBeVisible();
  expect(prompts).toEqual([ideas[0].title, ideas[0].title]);
});

test("试听使用两个音色，重复场景直接进入已有课程", async ({ page }) => {
  const { prompts, previews } = await intercept(page, true);
  await page.goto("/");
  await page.getByRole("button", { name: "试听对话" }).click();
  await expect.poll(() => previews).toEqual([0, 1]);
  await expect(page.getByRole("button", { name: "试听对话" })).toBeEnabled();
  await page.getByLabel("自定义场景").fill("  ORDERING COFFEE!  ");
  await page.getByRole("button", { name: "生成场景" }).click();
  await expect(page).toHaveURL(/#lesson\/food-1$/);
  await expect(page.locator(".practice")).toBeVisible();
  expect(prompts).toHaveLength(0);
});
