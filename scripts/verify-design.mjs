import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import axe from "axe-core";

// Local, disposable extension profile. No browsing data or production API is involved.
const tmp = await mkdtemp(join(tmpdir(), "api-mock-design-"));
const build = join(tmp, "unpacked");
const folder = resolve("artifacts/design");
const errors = [];
const issues = [];
const audits = [];
const orderPath = "/api/orders/1048";
const order =
  '{"id":9223372036854775807,"status":"paid","currency":"CNY","total":368,"shipping":{"city":"杭州","express":true,"tracking":null},"items":[{"sku":"KB-87","name":"机械键盘","price":299,"quantity":1},{"sku":"PAD-02","name":"桌垫","price":69,"quantity":1}],"canRefund":true}';
const server = createServer((req, res) => {
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    return res.end("<title>Orders</title><body>Local design fixture</body>");
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (req.url === "/api/coupons/check") res.statusCode = 404;
  if (req.url === "/api/cart/lines") res.statusCode = 201;
  if (req.url === "/api/shipping/quote") res.statusCode = 503;
  // Exercise both millisecond and multi-second duration labels on the actual network path.
  const delays = {
    "/api/shipping/quote": 1080,
    "/api/checkout": 121,
    "/api/cart/lines": 67,
    [orderPath]: 48,
  };
  setTimeout(
    () =>
      res.end(
        req.url === orderPath
          ? order
          : JSON.stringify({ path: req.url, count: 4, note: "Local fixture", items: [1, 2, 3] }),
      ),
    delays[req.url] ?? req.url.length * 2,
  );
});

const fits = async (page, name) => {
  const overflow = await page.evaluate(() => {
    const selectors = [
      "html",
      "body",
      "#root",
      ".switch-target",
      ".app-shell",
      ".workspace-frame",
      ".app-header",
      ".dashboard-tabs",
      ".workspace-toolbar",
      ".work-primary",
      ".work-detail",
      ".workspace-content",
      ".details-header",
      ".details-scroll",
      ".request-row",
      ".row-main",
      ".row-footer",
      ".quick-mock",
      ".appearance-menu",
      ".tree-line",
      ".editor-header",
      ".editor-content",
      ".editor-target",
      ".editor-bottom",
      ".edit-mode",
      ".temporary-bar",
      ".rule-row",
      ".scenario-manager",
      ".scenario-actions",
      ".scenario-card",
      ".scenario-editor",
      ".diagnostics-workspace",
      ".capture-options",
      ".history-actions",
      ".json-tree",
    ].join(",");
    return [...document.querySelectorAll(selectors)]
      .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.className || el.nodeName, el.scrollWidth, el.clientWidth]);
  });
  if (overflow.length) issues.push([name, "overflow", overflow.slice(0, 6)]);
};
const check = async (page, name, audit = false) => {
  await page.bringToFront();
  await page.mouse.move(2, 2);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  await fits(page, name);
  await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
  if (!audit) return;
  const result = await page.evaluate(async () => {
    const report = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return report.violations.map((item) => ({
      id: item.id,
      impact: item.impact,
      count: item.nodes.length,
      examples: item.nodes.slice(0, 4).map((node) => [node.target.join(" "), node.failureSummary]),
    }));
  });
  audits.push({ name, violations: result });
  for (const item of result) issues.push([name, item.id, item.examples]);
};
const openTheme = (page) => page.getByRole("button", { name: "外观设置", exact: true }).click();
const select = (page, name) => page.getByRole("button", { name, exact: true }).click();
const view = (page, name) => page.getByRole("tab", { name: new RegExp(name) }).click();
const row = (page) => page.locator(".request-row").filter({ hasText: orderPath }).first();
const resize = (page, width, height = 820) => page.setViewportSize({ width, height });
const expectColor = (page, color) =>
  page.waitForFunction((mode) => document.documentElement.dataset.theme === mode, color);
let browser;
try {
  await mkdir(folder, { recursive: true });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = "http://shop.localhost:" + server.address().port;
  await cp(resolve("dist"), build, { recursive: true });
  const manifestFile = join(build, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  assert.equal(manifest.host_permissions, undefined);
  await writeFile(
    manifestFile,
    JSON.stringify({ ...manifest, host_permissions: ["http://shop.localhost/*"] }),
  );
  browser = await chromium.launchPersistentContext(join(tmp, "profile"), {
    channel: "chromium",
    headless: true,
    viewport: { width: 390, height: 820 },
    locale: "zh-CN",
    colorScheme: "light",
    reducedMotion: "reduce",
    args: ["--disable-extensions-except=" + build, "--load-extension=" + build],
  });
  browser.setDefaultTimeout(7500);
  await browser.addInitScript({ content: axe.source });
  browser.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
  });
  const bg = browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
  const storefront = browser.pages()[0];
  await storefront.goto(origin);
  const tabId = await bg.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.storage.session.set({
      sidePanelTargetsV1: { [tab.windowId]: { tabId: tab.id, capturedAt: Date.now() } },
    });
    return tab.id;
  });
  const panel = await browser.newPage();
  await panel.goto(new URL("sidepanel.html", bg.url()).href);
  await panel.getByText("捕获第一条请求").waitFor();
  assert.equal(await panel.getByRole("searchbox").count(), 0);
  await check(panel, "empty", true);
  assert.equal(await panel.locator(".switch-target").count(), 0);
  await resize(panel, 320, 620);
  await panel.emulateMedia({ colorScheme: "dark" });
  assert.equal(await panel.evaluate(() => document.documentElement.dataset.theme), "system");
  const dark = await panel.locator(".app-header").evaluate((el) => getComputedStyle(el).backgroundColor);
  await check(panel, "empty-dark-320", true);
  await openTheme(panel);
  await select(panel, "浅色");
  await expectColor(panel, "light");
  assert.notEqual(
    await panel.locator(".app-header").evaluate((el) => getComputedStyle(el).backgroundColor),
    dark,
  );
  await check(panel, "appearance", true);
  await panel.keyboard.press("Escape");
  await resize(panel, 390);
  await select(panel, "仅开启记录");
  await panel.getByText("正在等待请求").waitFor();
  const send = async (entries) =>
    storefront.evaluate(async (data) => {
      for (const [method, path] of data) {
        const body = method === "POST" ? '{"sku":"KB-87","count":2}' : undefined;
        await (await fetch(path, { method, body })).text();
      }
    }, entries);
  await send([
    ["GET", "/api/session"],
    ["GET", "/api/profile"],
    ["PUT", "/api/preferences"],
    ["GET", "/api/products?limit=20&sort=new"],
    ["DELETE", "/api/cart/lines/5"],
    ["POST", "/api/cart/lines"],
    ["GET", "/api/shipping/quote"],
    ["GET", "/api/stores?city=hangzhou"],
    ["PATCH", "/api/cart/lines/3"],
    ["POST", "/api/coupons/check"],
    ["GET", "/api/orders?page=1"],
    ["POST", "/api/checkout"],
    ["GET", orderPath],
  ]);
  await panel.locator(".request-row").nth(12).waitFor();
  assert.ok((await panel.locator(".duration.seconds").first().innerText()).endsWith(" s"));
  await row(panel).getByLabel("收藏并置顶").click();
  await row(panel).getByLabel("取消收藏").waitFor();
  await check(panel, "panel", true);
  const lastRow = panel.locator(".request-row").last();
  await lastRow.getByLabel("快速模拟和接口别名").click();
  const quickBox = await lastRow.locator(".quick-mock").boundingBox();
  assert.ok(quickBox.y + quickBox.height <= panel.viewportSize().height + 1);
  await lastRow.getByLabel("接口别名", { exact: true }).press("Escape");
  assert.ok(await lastRow.locator(".quick-toggle").evaluate((el) => document.activeElement === el));
  await panel.locator(".workspace-content").evaluate((element) => {
    element.scrollTop = 0;
  });
  await panel.keyboard.press("/");
  assert.ok(await panel.getByRole("searchbox").evaluate((input) => input === document.activeElement));
  await panel.keyboard.type("1048");
  assert.equal(await panel.locator(".request-row").count(), 1);
  await select(panel, "清空搜索");
  await select(panel, "筛选请求");
  await panel.getByLabel("筛选状态").selectOption("failed");
  await panel.waitForFunction(() => document.querySelectorAll(".request-row").length === 2);
  await check(panel, "errors");
  for (const width of [320, 350, 375, 385, 390, 412, 515, 600]) {
    await resize(panel, width, 655);
    await fits(panel, "filters-" + width);
  }
  await resize(panel, 390);
  await select(panel, "重置");
  await select(panel, "筛选请求");
  const fullHeight = await row(panel).evaluate((el) => el.offsetHeight);
  await openTheme(panel);
  await select(panel, "深色");
  await select(panel, "紧凑");
  await panel.keyboard.press("Escape");
  await panel.reload();
  await row(panel).waitFor();
  await expectColor(panel, "dark");
  assert.ok((await row(panel).evaluate((el) => el.offsetHeight)) < fullHeight);
  // Reapply the viewport after reload. Headless Chromium on macOS can otherwise capture
  // stale tiles below the native window's height when device emulation is active.
  await resize(panel, 390, 810);
  assert.equal(await panel.locator(".app-header").count(), 1);
  assert.ok(
    await panel.evaluate(() => !!document.elementFromPoint(75, innerHeight - 20)?.closest(".request-row")),
  );
  await row(panel).locator(".request-address").press("End");
  await panel.waitForFunction(() => document.querySelector(".workspace-content").scrollTop > 0);
  await panel.locator(".request-address").last().press("Home");
  await panel.waitForFunction(() => document.querySelector(".workspace-content").scrollTop < 1);
  await panel.locator(".brand-mark").click();
  await check(panel, "compact-dark", true);
  await resize(panel, 320, 700);
  await row(panel).getByLabel("快速模拟和接口别名").click();
  await check(panel, "quick-dark-320", true);
  await select(panel, "关闭快速模拟");
  await resize(panel, 390);
  await row(panel).locator(".request-address").click();
  await check(panel, "details-dark", true);
  const preview = panel.locator(".syntax-code").first();
  assert.ok((await preview.textContent()).includes("9223372036854775807"));
  assert.equal(JSON.parse(await preview.textContent()).items[1].price, 69);
  await select(panel, "请求信息");
  await panel.getByText("调用次数").waitFor();
  await check(panel, "metadata");
  await select(panel, "匹配检查");
  await panel.getByLabel("运行诊断 URL").waitFor();
  await select(panel, "响应");
  await select(panel, "返回请求列表");
  assert.ok(
    await row(panel)
      .locator(".request-address")
      .evaluate((el) => el === document.activeElement),
  );
  await panel.keyboard.press("Enter");
  await panel.getByLabel("返回请求列表").waitFor();
  await panel.keyboard.press("Escape");
  await row(panel).waitFor();

  const opened = browser.waitForEvent("page");
  await panel.getByLabel("打开独立工作台").click();
  const work = await opened;
  await work.waitForURL("**/sidepanel.html?tabId=" + tabId);
  await resize(work, 1376, 900);
  await expectColor(work, "dark");
  await work.locator(".work-detail .syntax-code").waitFor();
  await openTheme(work);
  await select(work, "舒适");
  await work.keyboard.press("Escape");
  await work.locator(".brand-mark").click();
  await check(work, "workbench-dark", true);
  await openTheme(work);
  await select(work, "浅色");
  await work.keyboard.press("Escape");
  await expectColor(panel, "light");
  assert.equal(await panel.evaluate(() => document.documentElement.dataset.density), "comfortable");
  await work.locator(".brand-mark").click();
  await check(work, "workbench", true);
  for (const code of ["en", "zh-TW", "ja", "ko", "es", "fr", "de", "pt-BR", "ru", "auto"]) {
    const expected = code === "auto" ? "zh-CN" : code;
    await work.locator(".appearance-trigger").click();
    await work.locator(".language-picker select").selectOption(code);
    for (const surface of [work, panel]) {
      await surface.waitForFunction((language) => document.documentElement.lang === language, expected);
    }
    await work.keyboard.press("Escape");
    await work.locator(".brand-mark").click();
    if (code !== "auto") {
      await check(work, "workbench-" + code, true);
      await resize(work, 900, 720);
      await fits(work, "min-workbench-" + code);
      await resize(work, 1376, 900);
    }
  }
  const separator = work.getByRole("separator", { name: "调整请求列表宽度" });
  const listWidth = () => work.locator(".work-primary").evaluate((el) => el.offsetWidth);
  const initial = await listWidth();
  await separator.press("ArrowRight");
  assert.equal(await listWidth(), initial + 16);
  const handle = await separator.boundingBox();
  const x = handle.x + handle.width / 2;
  await work.mouse.move(x, 430);
  await work.mouse.down();
  await work.mouse.move(x + 98, 430, { steps: 5 });
  await work.mouse.up();
  assert.equal(await listWidth(), initial + 114);
  await separator.press("Home");
  await fits(work, "min-list");
  await separator.press("End");
  await fits(work, "max-list");
  await separator.dblclick();
  assert.equal(await listWidth(), initial);
  await row(work).locator(".request-address").click();
  await work.keyboard.press("ArrowDown");
  assert.notEqual(await work.locator(".details-title strong").innerText(), orderPath);
  await work.keyboard.press("ArrowUp");
  await send([["GET", "/api/updates"]]);
  await work.locator(".request-row").nth(13).waitFor();
  assert.equal(await work.locator(".details-title strong").innerText(), orderPath);
  for (const width of [1024, 900, 899, 640, 390, 320]) {
    await resize(work, width, 715);
    await work.locator(".work-detail").waitFor({ state: width < 900 ? "detached" : "visible" });
    await work.locator(".details-view").waitFor();
    await fits(work, "details-" + width);
    assert.equal(await work.locator(".work-detail").count(), width < 900 ? 0 : 1);
  }
  await resize(work, 1376, 900);
  await work.locator(".work-detail").waitFor();
  await row(work).locator(".primary-button").click();
  await work.locator(".cm-content").waitFor();
  await check(work, "editor", true);
  await openTheme(work);
  await select(work, "深色");
  await work.keyboard.press("Escape");
  await work.locator(".cm-content").click();
  await check(work, "editor-dark", true);
  await select(work, "添加变体");
  await work.getByRole("dialog").waitFor();
  await check(work, "new-variant", true);
  assert.equal(
    await work.evaluate(() => document.activeElement === document.querySelector("dialog input")),
    true,
  );
  await work.getByLabel("变体名称").fill(" ");
  assert.ok(await work.getByRole("button", { name: "创建变体" }).isDisabled());
  await work.keyboard.press("Escape");
  assert.ok(
    await work
      .getByRole("button", { name: "添加变体" })
      .evaluate((button) => button === document.activeElement),
  );
  await select(work, "树形");
  await work.getByLabel("修改 /status", { exact: true }).click();
  await work.getByLabel("字段值").fill("refunded");
  await check(work, "field", true);
  await select(work, "取消字段修改");
  await select(work, "局部修改");
  await check(work, "tree", true);
  await select(work, "专注编辑正文");
  await work.keyboard.press("Escape");
  await work.getByLabel("专注编辑正文").waitFor();
  await select(work, "代码");
  await select(work, "保存");
  await work.waitForFunction(() => !document.querySelector(".editor-actions button[disabled]"));
  await select(work, "返回");
  await expectColor(panel, "dark");
  await resize(panel, 320, 700);
  await view(panel, "规则");
  await panel.locator(".rule-row").waitFor();
  await check(panel, "rules-dark-320", true);
  await panel.getByRole("tab", { name: /规则/ }).focus();
  await panel.keyboard.press("ArrowRight");
  await panel.locator(".capture-check").waitFor();
  await check(panel, "diagnostics-dark-320", true);
  await panel.keyboard.press("End");
  await panel.locator(".scenario-manager").waitFor();
  await select(panel, "新建场景");
  await panel.getByLabel("场景名称").fill("订单支付成功");
  await panel.locator(".scenario-rule input").first().check();
  await check(panel, "scene-edit-dark-320", true);
  await select(panel, "保存场景");
  await panel.locator(".scenario-card").waitFor();
  await check(panel, "scenes-dark-320", true);
  await select(panel, "删除场景");
  await panel.getByRole("dialog").waitFor();
  await check(panel, "dialog-320", true);
  await panel.keyboard.press("Escape");
  assert.equal(await panel.locator(".scenario-card").count(), 1);
  await view(work, "规则");
  await work.locator(".rule-row").waitFor();
  await work.getByRole("tab", { name: /规则/ }).focus();
  await work.keyboard.press("ArrowDown");
  await work.locator(".capture-check").waitFor();
  await check(work, "diagnostics", true);
  await openTheme(work);
  await select(work, "跟随系统");
  await work.keyboard.press("Escape");
  await expectColor(panel, "system");
  assert.equal(
    await panel.locator(".app-header").evaluate((el) => getComputedStyle(el).backgroundColor),
    dark,
  );
  await panel.emulateMedia({ forcedColors: "active", colorScheme: "light" });
  await view(panel, "请求");
  await panel.getByRole("tab", { name: /请求/ }).focus();
  await check(panel, "forced-colors");
  assert.deepEqual(errors, []);
  assert.deepEqual(issues, []);
  console.log(
    "Verified local light/dark/system colors, density, JSON fidelity, keyboard, synchronized preferences, 320–1376 px layout, and " +
      audits.length +
      " accessibility scans.",
  );
} finally {
  await writeFile(join(folder, "checks.json"), JSON.stringify({ audits, errors, issues }, null, 2));
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
