import { test, expect, type Page } from "@playwright/test";
import { monoWav } from "../src/ui/audio";
import type { Catalog, Message } from "../src/lib/model";
import type { Profile } from "../src/lib/device";

test.use({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

// Wait for the device write to commit before reloading the page.
async function profile(page: Page) {
  return page.evaluate(
    () =>
      new Promise<Profile | undefined>((resolve, reject) => {
        const open = indexedDB.open("saylo-device");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("records", "readonly");
          const get = tx.objectStore("records").get("profile");
          tx.oncomplete = () => resolve(get.result);
          tx.onabort = () => reject(tx.error);
          db.close();
        };
      }),
  );
}

async function progress(page: Page) {
  return (await profile(page))?.progress.find((p) => p.id === "food-1");
}

async function practice(page: Page, connected = true) {
  const audio = Buffer.from(await monoWav([new Float32Array(12000)]).arrayBuffer());
  const lib: Catalog = await (await page.request.get("/api/library")).json();
  await page.route("**/api/**", async (route) => {
    const { pathname: path, searchParams } = new URL(route.request().url());
    const json = (result: unknown) => route.fulfill({ json: result });
    if (path === "/api/library") return json({ lessons: lib.lessons, connected, fromEnv: false });
    if (path === "/api/lesson/food-1") return route.continue();
    if (path === "/api/speech") return route.fulfill({ contentType: "audio/wav", body: audio });
    if (path === "/api/feedback/food-1")
      return json(
        searchParams.get("line") === "1"
          ? { words: ["iced"], tip: "漏了 iced，店员可能以为你要热拿铁。", recommend: true }
          : { words: ["get"], tip: "尾音听得不太清楚，可以再试一次。", recommend: false },
      );
    if (path === "/api/check/food-1") {
      const { answer } = route.request().postDataJSON();
      if (answer === "Um...")
        return json({
          ok: false,
          recommend: false,
          tip: "还没听清你想点什么，再试一次吧。",
          natural: "Could I get a hot chocolate, please?",
        });
      if (answer === "A cocoa, please.")
        return json({
          ok: false,
          tip: "说清楚要热饮就更明确了。",
          natural: "A cup of hot chocolate, please.",
        });
      if (answer === "I want soup.")
        return json({
          ok: false,
          recommend: true,
          tip: "你点成了汤，热巧克力是 hot chocolate。",
          natural: "Can I get a hot chocolate?",
        });
      return json({
        ok: true,
        recommend: false,
        tip: "点单很清楚。",
        natural: "A hot chocolate, please.",
      });
    }
    if (path === "/api/reply/food-1") {
      const answer: string = route.request().postDataJSON().messages.at(-1).en;
      if (answer === "I want a latte.")
        return json({
          en: "What size would you like?",
          zh: "要多大杯？",
          achieved: [],
          hint: "说明杯型",
        });
      const full = answer.toLowerCase().includes("to go");
      return json({
        en: full ? "Here you go!" : "For here or to go?",
        zh: full ? "给您！" : "堂食还是外带？",
        achieved: full ? [0, 1, 2] : answer.includes("oat milk") ? [0, 1] : [0],
        hint: "说明是否外带",
      });
    }
    if (path === "/api/review/food-1") {
      const { messages }: { messages: Message[] } = route.request().postDataJSON();
      if (messages[1].en === "I want a latte." && messages[3])
        return json({
          summary: "饮品和杯型都说清楚了，可以再明确一下要换哪种奶。",
          suggestions: [
            { original: messages[1].en, natural: "I'd like a latte, please.", reason: "点单时更礼貌。" },
            {
              original: messages[3].en,
              natural: "A medium with oat milk instead of regular milk, please.",
              reason: "直接说明用燕麦奶替换普通牛奶，避免被理解为完全不加奶。",
            },
          ],
          recommendation: 1,
          recovered: [],
        });
      return json({ summary: "点单顺利完成。", suggestions: [], recommendation: null, recovered: [] });
    }
    return route.fulfill({ status: 500, json: { error: "Unexpected endpoint: " + path } });
  });
  await page.goto("/#lesson/food-1");
  await expect(page.locator(".practice")).toBeVisible();
}

test.describe("模拟 AI 响应", () => {
  test.use({ serviceWorkers: "block" });
  test("听、跟读、替换、实战、复盘，再次打开能恢复", async ({ page }) => {
    await practice(page);
    expect(await progress(page)).toBeUndefined();
    expect((await profile(page))?.dates ?? []).toEqual([]);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("中文翻译").click();
    await expect(page.locator(".current")).toContainText("你好");
    await button("语速").click();
    await expect(button("语速")).toHaveText("1.25×");
    await button("播放对话").click();
    await button("暂停").click();
    await expect.poll(async () => (await profile(page))?.dates).toHaveLength(1);
    await button("单句循环").click();
    await expect(button("单句循环")).toHaveAttribute("aria-pressed", "true");
    await button("下一句").click();
    await expect(page.locator(".current")).toContainText("iced latte");
    await button("收藏表达").click();
    await expect(button("取消收藏")).toBeVisible();
    await button("逐句跟读").click();
    await expect(button("开始录音")).toBeInViewport();
    await button("跳过").click();
    await expect(page.locator(".phrase")).toContainText("iced latte");
    await expect.poll(() => progress(page)).toMatchObject({ done: false, run: { stage: 1, line: 1 } });
    await expect
      .poll(async () => (await profile(page))?.study)
      .toMatchObject([
        {
          kind: "phrase",
          bookmarked: true,
          en: "Could I get an iced latte, please?",
          context: "Hi! What can I get for you?",
          speaker: "咖啡师",
        },
      ]);
    await page.reload();
    await expect(page.locator(".phrase")).toContainText("iced latte");
    await expect(button("取消收藏")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("footer.desk").getByRole("button", { name: /句型替换/ })).toHaveCount(0);
    await page
      .locator(".steps")
      .getByRole("button", { name: /句型替换/ })
      .click();
    await button("查看参考答案").click();
    await expect(page.locator(".example")).toContainText("hot chocolate");
    await page.locator(".example").getByRole("button", { name: "收藏表达" }).click();
    await expect(page.locator(".example").getByRole("button", { name: "取消收藏" })).toBeVisible();
    const input = page.getByLabel("英文回答");
    await input.fill("A hot chocolate, please.");
    await button("发送").click();
    await expect(page.locator(".feedback")).toContainText("表达正确");
    await button("下一题").click();
    await button("跳过此题").click();
    await button("进入实战").click();
    await button("怎么回答？").click();
    await expect(page.locator(".help")).toBeVisible();
    await input.fill("I'd like a medium iced latte with oat milk to go.");
    await button("发送").click();
    await expect(page.locator(".goals .achieved")).toHaveCount(3);
    await expect
      .poll(() => progress(page))
      .toMatchObject({ done: false, run: { stage: 3, achieved: [0, 1, 2] } });
    await button("完成并复盘").click();
    await expect(page.locator(".summary")).toContainText("点单顺利完成");
    await expect(page.locator(".steps button:disabled")).toHaveCount(4);
    await expect.poll(() => progress(page)).toMatchObject({ done: true, run: { stage: 4 } });
    const completed = await progress(page);
    await page.reload();
    await expect(page.locator(".summary")).toContainText("3 / 3");
    await expect(page.locator(".steps button:disabled")).toHaveCount(4);
    expect(await progress(page)).toEqual(completed);
    await button("重新挑战").click();
    await expect(page.locator(".bubble.user")).toHaveCount(0);
    await expect(input).toBeEditable();
    await expect(page.locator(".steps button:enabled")).toHaveCount(4);
    await expect
      .poll(() => progress(page))
      .toMatchObject({ done: false, run: { stage: 3, review: null, achieved: [] } });
    await page.reload();
    await expect(input).toBeEditable();
    await expect(page.locator(".bubble.user")).toHaveCount(0);
  });
  test("分轮点单累计目标，回复漏报、重复或刷新不灭灯，重新挑战才清空", async ({ page }) => {
    await practice(page);
    await page.locator(".steps button").nth(3).click();
    const input = page.getByLabel("英文回答");
    const goals = ["点一杯饮料并说明杯型", "选择奶的种类", "说明堂食还是外带"];
    const turns = [
      ["Could I get a hot chocolate?", "What size?", "要多大杯？", [], []],
      ["A medium, please.", "What kind of milk?", "要哪种奶？", [0], [0]],
      ["Oat milk, please.", "Would you like whipped cream?", "要加奶油吗？", [1], [0, 1]],
      ["No, thanks.", "For here or to go?", "堂食还是外带？", [], [0, 1]],
      ["To go, please.", "Here you go!", "给您！", [1, 2], [0, 1, 2]],
    ] as const;
    async function expectGoals(indices: readonly number[]) {
      await expect(page.locator(".goalbox > button")).toContainText(`${indices.length} / 3`);
      const lit = page.locator(".goals .achieved");
      if (indices.length) await expect(lit).toHaveText(indices.map((i) => goals[i]));
      else await expect(lit).toHaveCount(0);
      await expect
        .poll(() => progress(page))
        .toMatchObject({
          done: false,
          run: { stage: 3, achieved: indices },
        });
    }
    for (const [answer, en, zh, achieved, expected] of turns) {
      await page.route(
        "**/api/reply/food-1",
        (route) => route.fulfill({ json: { en, zh, achieved, hint: "继续点单" } }),
        { times: 1 },
      );
      await input.fill(answer);
      await page.getByLabel("发送").click();
      await expect(page.locator(".bubble.assistant").last()).toContainText(en);
      await expectGoals(expected);
      if (answer === "Oat milk, please.") {
        await page.reload();
        await expect(page.locator(".bubble.user")).toHaveCount(3);
        await expectGoals(expected);
      }
    }
    await page.getByRole("button", { name: "完成并复盘" }).click();
    await expect(page.locator(".summary .goals .achieved")).toHaveText(goals);
    await expect
      .poll(() => progress(page))
      .toMatchObject({
        done: true,
        run: { stage: 4, achieved: [0, 1, 2] },
      });
    await page.getByRole("button", { name: "重新挑战" }).click();
    await expectGoals([]);
    await expect(page.locator(".bubble.user")).toHaveCount(0);
  });
  test("结束对话时一次复盘补识别跨轮目标，刷新后保留达标结果", async ({ page }) => {
    await practice(page);
    const reviews: { method: string; body: unknown }[] = [];
    const summary = "你分两次说清了饮品和杯型，顺利完成点单。";
    await page.route("**/api/review/food-1", (route) => {
      const request = route.request();
      reviews.push({ method: request.method(), body: request.postDataJSON() });
      return route.fulfill({ json: { summary, suggestions: [], recommendation: null, recovered: [0] } });
    });
    await page.locator(".steps button").nth(3).click();
    const messages: Message[] = [
      { role: "assistant", en: "Hi! What can I get for you?", zh: "你好！想喝点什么？" },
    ];
    const turns = [
      ["Could I get a hot chocolate?", "What size?", "要多大杯？", []],
      ["A medium, please.", "What kind of milk?", "要哪种奶？", []],
      ["Oat milk, please.", "For here or to go?", "堂食还是外带？", [1]],
      ["To go, please.", "Here you go!", "给您！", [1, 2]],
    ] as const;
    for (const [answer, en, zh, achieved] of turns) {
      await page.route(
        "**/api/reply/food-1",
        (route) => route.fulfill({ json: { en, zh, achieved, hint: "继续点单" } }),
        { times: 1 },
      );
      await page.getByLabel("英文回答").fill(answer);
      await page.getByLabel("发送").click();
      await expect(page.locator(".bubble.assistant").last()).toContainText(en);
      messages.push({ role: "user", en: answer, zh: "" }, { role: "assistant", en, zh });
    }
    await expect(page.locator(".goals .achieved")).toHaveText(["选择奶的种类", "说明堂食还是外带"]);
    expect(reviews).toHaveLength(0);
    await page.getByRole("button", { name: "结束对话" }).click();
    async function expectCompleted() {
      await expect(page.getByRole("heading", { name: "练习完成" })).toBeVisible();
      await expect(page.locator(".summary")).toContainText(summary);
      await expect(page.locator(".summary")).toContainText("3 / 3");
      await expect(page.locator(".summary .goals .achieved")).toHaveCount(3);
      await expect(page.locator(".steps button:disabled")).toHaveCount(4);
      expect(reviews).toEqual([{ method: "POST", body: { messages, achieved: [1, 2] } }]);
    }
    await expectCompleted();
    await expect
      .poll(() => progress(page))
      .toMatchObject({
        done: true,
        run: { stage: 4, achieved: [0, 1, 2], messages, review: { summary } },
      });
    await page.reload();
    await expectCompleted();
  });
  test("提前复盘不标为完成，只推荐指定错句，礼貌润色可自行收藏", async ({ page }) => {
    await practice(page);
    await page.locator(".steps button").nth(3).click();
    const input = page.getByLabel("英文回答");
    const order = "I want a latte.";
    const preference = "A medium, please. No milk with oat milk.";
    await input.fill(order);
    await page.getByLabel("发送").click();
    const reply = page.locator(".bubble.assistant").last();
    await expect(reply).toContainText("What size would you like?");
    await input.fill(preference);
    await page.getByLabel("发送").click();
    await expect(reply).toContainText("For here or to go?");
    await reply.getByRole("button", { name: "收藏表达" }).click();
    await expect
      .poll(async () => (await profile(page))?.study)
      .toContainEqual(
        expect.objectContaining({
          kind: "phrase",
          en: "For here or to go?",
          context: preference,
          speaker: "顾客",
          bookmarked: true,
        }),
      );
    await page.getByRole("button", { name: "结束对话" }).click();
    await expect(page.getByRole("heading", { name: "本次未达标" })).toBeVisible();
    await expect(page.locator(".steps button:enabled")).toHaveCount(4);
    await expect
      .poll(() => progress(page))
      .toMatchObject({ done: false, run: { stage: 4, achieved: [0, 1] } });
    const polite = "I'd like a latte, please.";
    const corrected = "A medium with oat milk instead of regular milk, please.";
    const suggestions = page.locator(".suggestion");
    await expect(suggestions.locator("strong")).toHaveText([polite, corrected]);
    await expect
      .poll(async () => (await profile(page))?.study.filter((item) => item.recommended))
      .toMatchObject([
        {
          kind: "expression",
          en: corrected,
          context: "What size would you like?",
          speaker: "咖啡师",
          bookmarked: false,
        },
      ]);
    const entries = async (en: string) => (await profile(page))?.study.filter((item) => item.en === en);
    expect(await entries(polite)).toEqual([]);
    await suggestions.first().getByRole("button", { name: "收藏表达" }).click();
    await expect
      .poll(() => entries(polite))
      .toMatchObject([{ kind: "phrase", bookmarked: true, recommended: false }]);
    const suggestion = suggestions.last();
    await suggestion.getByRole("button", { name: "收藏表达" }).click();
    await expect.poll(() => entries(corrected)).toMatchObject([{ bookmarked: true, recommended: true }]);
    await suggestion.getByRole("button", { name: "取消收藏" }).click();
    await expect
      .poll(() => entries(corrected))
      .toMatchObject([{ bookmarked: false, recommended: true }]);
    await page.reload();
    await page.getByRole("button", { name: "继续对话" }).click();
    await expect(page.locator(".bubble.user")).toHaveText([order, preference]);
    await input.fill("To go, please.");
    await page.getByLabel("发送").click();
    await page.getByRole("button", { name: "完成并复盘" }).click();
    await expect(page.locator(".steps button:disabled")).toHaveCount(4);
    await expect.poll(() => progress(page)).toMatchObject({ done: true, run: { stage: 4 } });
    expect(await entries(polite)).toMatchObject([{ bookmarked: true, recommended: false }]);
  });
  for (const recommendation of [null, undefined]) {
    test(`复盘推荐索引为 ${recommendation} 时只展示建议，不自动收录`, async ({ page }) => {
      await practice(page);
      const original = "I want a latte.";
      const natural = "Could I get a latte, please?";
      await page.route("**/api/review/food-1", (route) =>
        route.fulfill({
          json: {
            summary: "已经说清楚想喝什么了。",
            suggestions: [{ original, natural, reason: "加上 please 会更礼貌。" }],
            recommendation,
            recovered: [],
          },
        }),
      );
      await page.locator(".steps button").nth(3).click();
      await page.getByLabel("英文回答").fill(original);
      await page.getByLabel("发送").click();
      await expect(page.locator(".bubble.assistant").last()).toContainText("What size would you like?");
      await page.getByRole("button", { name: "结束对话" }).click();
      await expect(page.locator(".suggestion")).toContainText(natural);
      await expect.poll(() => progress(page)).toMatchObject({ run: { stage: 4 } });
      expect((await profile(page))?.study).toEqual([]);
    });
  }
  test("未连接的台词演练可复盘，不能算作达标", async ({ page }) => {
    await practice(page, false);
    await page.locator(".steps button").nth(3).click();
    await page.getByLabel("英文回答").fill("I want coffee.");
    await page.getByLabel("发送").click();
    await page.getByRole("button", { name: "结束对话" }).click();
    await expect(page.getByRole("heading", { name: "台词演练" })).toBeVisible();
    await expect(page.locator(".steps button:enabled")).toHaveCount(4);
    await expect
      .poll(() => progress(page))
      .toMatchObject({ done: false, run: { stage: 4, guided: true } });
    await page.getByRole("button", { name: "继续对话" }).click();
    await expect(page.locator(".bubble.user")).toHaveText("I want coffee.");
  });
  test("录音中禁止切换，跟读和替换只收录 AI 明确推荐的错误", async ({ page }) => {
    await page.addInitScript(() => {
      // WebKit can replace the navigator.mediaDevices wrapper during startup.
      // Patch its prototype so the real recorder always receives a synthetic track.
      Object.defineProperty(MediaDevices.prototype, "getUserMedia", {
        value: async () => {
          const audio = new AudioContext();
          await audio.resume();
          const source = audio.createOscillator();
          const destination = audio.createMediaStreamDestination();
          source.connect(destination);
          source.start();
          return destination.stream;
        },
      });
    });
    await practice(page);
    await page.locator(".steps button").nth(1).click();
    await page.getByLabel("开始录音").click();
    await expect(page.locator(".caption")).toContainText(/录音中 [1-9]/);
    await page.getByLabel("结束录音").click();
    await expect(page.locator(".phrase .highlight")).toHaveText("get");
    await expect(page.locator(".feedback")).toContainText("尾音听得不太清楚");
    await page.getByRole("button", { name: "下一句", exact: true }).click();
    await page.getByLabel("开始录音").click();
    await expect(page.locator(".steps button:disabled")).toHaveCount(4);
    await expect(page.locator("footer.desk button:disabled")).toHaveCount(2);
    await expect(page.getByLabel("退出练习")).toBeDisabled();
    await expect(page.locator(".caption")).toContainText(/录音中 [1-9]/);
    await page.getByLabel("结束录音").click();
    await expect(page.locator(".phrase .highlight")).toHaveText("iced");
    await expect
      .poll(async () => (await profile(page))?.study)
      .toMatchObject([
        {
          kind: "shadow",
          en: expect.stringContaining("iced latte"),
          context: "Hi! What can I get for you?",
          speaker: "咖啡师",
          recommended: true,
        },
      ]);
    await page.locator(".steps button").nth(2).click();
    for (const answer of ["Um...", "A cocoa, please.", "I want soup."]) {
      await page.getByLabel("英文回答").fill(answer);
      await page.getByLabel("发送").click();
      await expect(page.locator(".feedback strong")).toContainText("参考表达 · " + answer);
    }
    await expect
      .poll(async () => (await profile(page))?.study.filter((item) => item.kind === "drill"))
      .toMatchObject([
        {
          en: "Can I get a hot chocolate?",
          cue: expect.stringContaining("I want soup."),
          recommended: true,
        },
      ]);
  });
  test("跟读到最后一句后可从底部进入句型替换", async ({ page }) => {
    await practice(page);
    await page
      .locator(".steps")
      .getByRole("button", { name: /逐句跟读/ })
      .click();
    const footer = page.locator("footer.desk");
    const counter = page.locator(".track span").last();
    await expect(counter).toHaveText(/^1 \/ \d+$/);
    const total = Number((await counter.innerText()).split("/")[1]);
    for (let i = 1; i < total; i++) {
      await footer.getByRole("button", { name: "跳过", exact: true }).click();
    }
    await expect(counter).toHaveText(`${total} / ${total}`);
    await expect(footer.getByRole("button", { name: "跳到句型替换" })).toHaveCount(0);
    await footer.getByRole("button", { name: "句型替换", exact: true }).click();
    await expect(page.getByRole("button", { name: "查看参考答案" })).toBeVisible();
  });
  test("拒绝麦克风权限后仍能用文字", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(MediaDevices.prototype, "getUserMedia", {
        value: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      });
    });
    await practice(page);
    await page.locator(".steps button").nth(3).click();
    await page.getByLabel("开始录音").click();
    await expect(page.getByRole("status")).toContainText("打字");
    await page.getByLabel("英文回答").fill("Can I get an iced coffee?");
    await page.getByLabel("发送").click();
    await expect(page.locator(".bubble.user")).toHaveText("Can I get an iced coffee?");
  });
});
test("装载正式应用后断网仍可进入已访问的课程", async ({ page, context }) => {
  await page.goto("/#lesson/social-7");
  await expect(page.locator(".practice")).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((r) =>
        navigator.serviceWorker.addEventListener("controllerchange", () => r(), { once: true }),
      );
  });
  await page.reload();
  await expect(page.locator(".practice")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const hits = await Promise.all(
          ["/", "/api/library", "/api/lesson/social-7"].map((path) => caches.match(path)),
        );
        return hits.every(Boolean);
      }),
    )
    .toBeTruthy();
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".practice")).toBeVisible();
  await expect(page.locator(".offline")).toContainText("离线浏览");
  await expect(page.locator(".steps button").last()).toBeDisabled();
  await page.getByRole("button", { name: "收藏表达", exact: true }).click();
  await expect(page.getByRole("button", { name: "取消收藏", exact: true })).toBeVisible();
  await expect
    .poll(async () => (await profile(page))?.study)
    .toMatchObject([{ kind: "phrase", bookmarked: true }]);
});
