import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("两个浏览器的进度、收藏和复习互相隔离，分享码仅能领取一次", async ({ page, browser, baseURL }) => {
  const other = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 } });
  const receiver = await other.newPage();
  const uploads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") uploads.push(new URL(request.url()).pathname);
  });
  try {
    await page.goto("/#lesson/food-1");
    await button(page, "收藏表达").click();
    await expect(button(page, "取消收藏")).toBeVisible();
    await page.locator(".current").getByRole("button", { name: "Hi", exact: true }).click();
    await button(page, "收藏单词").click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "取消收藏" })).toBeVisible();
    await button(page, "关闭").click();
    await page.locator(".steps button").nth(2).click();
    await expect(button(page, "查看参考答案")).toBeVisible();
    await button(page, "退出练习").click();
    await expect(page.locator(".study-row")).toContainText("2 项待复习");
    expect(uploads).toEqual([]);
    await receiver.goto("/#me");
    const stats = receiver.locator(".stats b");
    await expect(stats).toHaveText(["0", "0", "0"]);
    await expect(receiver.locator(".history")).toHaveCount(0);
    const catalog = await (await receiver.request.get("/api/library")).json();
    for (const field of ["progress", "saved", "days", "study"])
      expect(catalog).not.toHaveProperty(field);
    await button(page, "设置").click();
    await button(page, "导出数据").click();
    const output = page.locator("output");
    await expect(output).toHaveText(/^\d{6}$/);
    const code = await output.innerText();
    expect(uploads).toEqual(["/api/export"]);
    await button(receiver, "设置").click();
    await button(receiver, "导入数据").click();
    await receiver.getByLabel("分享码", { exact: true }).fill(code);
    await button(receiver, "确认导入").click();
    await expect(stats).toHaveText(["1", "0", "2"]);
    await expect(receiver.locator(".history")).toContainText("句型替换");
    const second = await receiver.request.post("/api/import", { data: { code } });
    expect(second.status()).toBe(400);
    await receiver.reload();
    await expect(stats).toHaveText(["1", "0", "2"]);
    await receiver.locator(".study-row").click();
    await expect(receiver.locator(".study-prompt")).toContainText("你好");
    await button(receiver, "查看表达").click();
    await expect(receiver.locator(".study-answer")).toContainText("Hi!");
    await button(receiver, "记住了").click();
    await expect(receiver.locator(".study-prompt")).toContainText("Hi");
    await button(receiver, "查看释义").click();
    await expect(receiver.locator(".study-answer")).toContainText("你好");
    await button(receiver, "记住了").click();
    await expect(receiver.getByText("本轮复习完成", { exact: true })).toBeVisible();
    await button(receiver, "知道了").click();
    await receiver.reload();
    await expect(receiver.locator(".study-row")).toContainText("本轮已完成");
    await receiver.locator(".history").click();
    await expect(button(receiver, "查看参考答案")).toBeVisible();
    await button(page, "关闭").click();
    await expect(page.locator(".study-row")).toContainText("2 项待复习");
    await page.locator(".study-row").click();
    await button(page, "查看表达").click();
    await button(page, "还不熟").click();
    await button(page, "查看释义").click();
    await button(page, "记住了").click();
    await expect(page.getByText(/10 分钟后再出现/)).toBeVisible();
  } finally {
    await other.close();
  }
});

test("密码保护拦截数据及付费接口，验证后返回原课，退出访问时重新锁定", async ({ page, request }) => {
  const base = "http://127.0.0.1:3299";
  for (const path of [
    "speech",
    "define",
    "generate",
    "transcribe",
    "export",
    "import",
    "reply/food-1",
    "rehearse/food-1",
  ]) {
    const result = await request.post(base + "/api/" + path, { data: {} });
    expect(result.status()).toBe(401);
    expect(await result.json()).toMatchObject({ locked: true });
  }
  await page.goto(base + "/#lesson/food-1");
  const input = page.getByLabel("访问密码", { exact: true });
  await input.fill("wrong");
  await button(page, "进入 Saylo").click();
  await expect(page.locator("main").getByRole("alert")).toContainText("不正确");
  await input.fill("saylo-test-only");
  await button(page, "进入 Saylo").click();
  await expect(page.locator(".practice")).toBeVisible();
  await button(page, "退出练习").click();
  await button(page, "设置").click();
  await button(page, "退出访问").click();
  await expect(input).toBeVisible();
  expect((await page.request.get(base + "/api/library")).status()).toBe(401);
});
