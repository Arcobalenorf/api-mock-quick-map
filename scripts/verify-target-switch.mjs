import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { ActionPopupController } from "./cdp-popup.mjs";

// Keep the shipping manifest untouched. The launcher supplies the gesture to
// open Chrome's native side panel, without a toolbar or host permission grant.
const dir = await mkdtemp(join(tmpdir(), "api-mock-switch-"));
const build = join(dir, "extension");
const artifacts = resolve("artifacts/targets");
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url.startsWith("/api/")) {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ path: req.url, source: "live" }));
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<body><input value="draft"><script>window.boot = fetch("/api/first").then(async r => { await r.text(); return r.status; })</script></body>',
  );
});
let browser;
let panel;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const origin = (site) => "http://" + site + ".localhost:" + port;
  await mkdir(artifacts, { recursive: true });
  await cp(resolve("dist"), build, { recursive: true });
  const manifest = JSON.parse(await readFile(join(build, "manifest.json"), "utf8"));
  assert.equal(manifest.host_permissions, undefined);
  assert.ok(!manifest.permissions.includes("tabs"));
  await writeFile(join(build, "launcher.html"), '<button>Open</button><script src="launcher.js"></script>');
  await writeFile(
    join(build, "launcher.js"),
    `
    document.querySelector("button").onclick = async () => {
      await chrome.sidePanel.open({windowId: Number(location.search.slice(1))});
      document.body.dataset.opened = "true";
    };`,
  );
  browser = await chromium.launchPersistentContext(join(dir, "profile"), {
    headless: false,
    locale: "zh-CN",
    viewport: { width: 1050, height: 800 },
    args: ["--disable-extensions-except=" + build, "--load-extension=" + build],
  });
  browser.setDefaultTimeout(7000);
  const bg = browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
  const active = () =>
    bg.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]);
  const a = browser.pages()[0];
  await a.goto(origin("shop"));
  const first = await active();
  assert.equal(first.url, undefined);
  const launcher = await browser.newPage();
  await launcher.goto(new URL("launcher.html?" + first.windowId, bg.url()).href);
  const controller = new ActionPopupController(
    await browser.browser().newBrowserCDPSession(),
    bg.url().split("/background.js")[0],
  );
  panel = await controller.open(async () => {
    await launcher.locator("button").click();
    await launcher.waitForFunction(() => !!document.body.dataset.opened);
    await a.bringToFront();
  });
  const site = (name) =>
    panel.waitFor(
      `document.querySelector('.target-site')?.textContent === ${JSON.stringify(name + ".localhost:" + port)}`,
    );
  const ready = () => panel.waitFor('document.querySelector(".target-refresh:enabled") !== null');
  const screenshot = async (name) => {
    await panel.waitFor('!document.querySelector(".toast")', 8000);
    // Capture the final switch colors after the CSS transition.
    await panel.waitFor("!document.querySelector('.app-header').getAnimations({ subtree: true }).length");
    await writeFile(join(artifacts, name + ".png"), await panel.screenshotBase64(), "base64");
  };
  const load = (page, path) =>
    page.evaluate(async (p) => {
      const result = await fetch(p);
      await result.text();
      return result.status;
    }, path);
  const state = async (tabId, type = "GET_CAPTURE_STATE") =>
    panel.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type, tabId })})`);
  const binding = () =>
    bg.evaluate(
      async (id) => (await chrome.storage.session.get("sidePanelTargetsV1")).sidePanelTargetsV1?.[id]?.tabId,
      first.windowId,
    );
  await panel.waitForText("仅连接当前网页");
  await launcher.close();
  await ready();
  await panel.clickButtonByText("连接并记录");
  await site("shop");
  await panel.waitForText("记录中");
  assert.equal(await binding(), first.id);
  assert.equal(await load(a, "/api/orders"), 200);
  await panel.waitForText("/api/orders");
  console.log("Native panel attached without a toolbar grant or host permissions");
  const b = await browser.newPage();
  await b.goto(origin("pay"));
  await b.locator("input").fill("keep this draft");
  const second = await active();
  assert.equal(second.url, undefined);
  assert.notEqual(second.id, first.id);
  await panel.waitForText("切换并记录");
  assert.equal(await panel.evaluate("document.visibilityState"), "visible");
  assert.equal((await state(second.id)).state.enabled, false);
  assert.equal(await binding(), first.id);
  await screenshot("switch");
  await panel.clickButtonByText("切换并记录");
  await site("pay");
  await panel.waitForText("记录中");
  assert.equal(await b.locator("input").inputValue(), "keep this draft");
  assert.equal(await binding(), second.id);
  assert.equal((await state(first.id)).state.enabled, true);
  assert.equal((await state(second.id, "GET_MOCK_STATE")).mockState.enabled, false);
  await load(b, "/api/payments");
  await panel.waitForText("/api/payments");
  assert.ok(!(await panel.evaluate("document.body.innerText")).includes("/api/orders"));
  console.log("Switched and recorded in one click without reloading the tab or copying sessions");

  await panel.click('[aria-label="刷新目标页面并记录"]');
  await panel.waitForText("/api/first");
  await site("pay");
  assert.equal((await state(second.id)).state.connected, true);
  await panel.clickInRow(".request-row", "/api/first", ".quick-toggle");
  await panel.waitForText("503 不可用");
  await panel.clickButtonByText("503 不可用");
  await panel.waitForText("临时替换");
  await b.reload();
  assert.equal(await b.evaluate(() => window.boot), 503);
  assert.equal((await state(second.id)).state.connected, true);
  console.log("Same-origin reload retained capture and mocked the first request");

  await panel.click('[aria-label="运行当前标签页 Mock"]');
  await panel.waitForText("Mock 空闲");
  await b.goto(origin("news"));
  await panel.waitForText("记录和 Mock 已自动停止");
  await site("news");
  await ready();
  assert.equal((await state(second.id)).state.enabled, false);
  assert.equal((await state(second.id, "GET_MOCK_STATE")).mockState.enabled, false);
  await panel.waitForText("开启记录并刷新页面");
  assert.equal(await panel.evaluate("document.querySelectorAll('.request-row').length"), 0);
  await panel.waitFor("document.querySelectorAll('[role=switch][aria-checked=false]').length === 2");
  await screenshot("navigation");
  await panel.clickButtonByText("开启记录并刷新页面");
  await panel.waitForText("/api/first");
  assert.equal(await b.evaluate(() => window.boot), 200);
  assert.equal((await state(second.id)).state.targetOrigin, origin("news"));
  console.log("Cross-site navigation stopped the old modes and restarted capture in place");

  await a.bringToFront();
  await panel.waitForText("切换并记录");
  await panel.clickButtonByText("仅切换");
  await site("shop");
  await panel.waitForText("/api/orders");
  await b.bringToFront();
  await panel.waitForText("切换并记录");
  await panel.click(".target-refresh");
  await site("news");
  await panel.waitForText("/api/first");
  await panel.reload();
  await site("news");
  await b.close();
  assert.equal((await active()).id, first.id);
  await panel.waitForText("连接并记录");
  await screenshot("closed");
  await panel.clickButtonByText("仅连接当前网页");
  await site("shop");
  await panel.waitForText("/api/orders");
  await panel.click('[aria-label="停止记录当前标签页"]');
  await ready();
  const restricted = await browser.newPage();
  await restricted.goto("chrome://settings/");
  await panel.waitForText("切换并记录");
  await panel.clickButtonByText("切换并记录");
  await panel.waitFor('!!document.querySelector(".toast-error")');
  assert.equal(await binding(), first.id);
  assert.equal((await state((await active()).id)).state.enabled, false);
  await restricted.close();
  await panel.waitFor("!document.querySelector('.switch-target')");
  console.log("A restricted tab was rejected without replacing the previous binding");
  const extra = await browser.newPage();
  await extra.goto(origin("shop") + "/another");
  const third = await active();
  await panel.waitForText("切换并记录");
  await panel.clickButtonByText("仅切换");
  await panel.waitForText("捕获第一条请求");
  assert.equal(await binding(), third.id);
  assert.equal((await state(third.id)).state.enabled, false);
  assert.equal(await panel.evaluate("document.querySelectorAll('.request-row').length"), 0);
  await a.bringToFront();
  await extra.bringToFront();
  await a.bringToFront();
  await panel.waitForText("切换并记录");
  await panel.click(".target-refresh");
  await panel.waitForText("/api/orders");
  assert.equal(await binding(), first.id);
  const opened = browser.waitForEvent("page");
  await panel.click('[aria-label="打开独立工作台"]');
  const workbench = await opened;
  await workbench.waitForURL("**/sidepanel.html?tabId=" + first.id);
  await workbench.locator(".app-header").waitFor();
  await panel.waitFor("!document.querySelector('.switch-target')");
  assert.equal(await workbench.locator(".target-refresh").count(), 0);
  await extra.bringToFront();
  await panel.waitForText("切换并记录");
  await panel.clickButtonByText("仅切换");
  await panel.waitForText("捕获第一条请求");
  assert.equal(await binding(), third.id);
  assert.equal(await workbench.locator(".request-row").count(), 1);
  assert.equal(
    await workbench.locator(".request-address").first().getAttribute("title"),
    "查看 " + origin("shop") + "/api/orders",
  );
  console.log(
    "Same-host tab isolation, fast activation, no passive recording and independent workbench passed",
  );
  console.log("Manual refresh, persisted binding, closing the target and reconnecting passed");
} catch (error) {
  if (panel) console.log(await panel.evaluate("document.body.innerText").catch(() => "No active panel"));
  throw error;
} finally {
  await browser?.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
