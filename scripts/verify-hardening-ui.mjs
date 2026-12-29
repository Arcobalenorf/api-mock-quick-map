import { createServer } from "vite";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ locale: "zh-CN" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0] + "scripts/fixtures/review-fixes.html");
  const editor = page.locator("#editor");
  await page.evaluate(() => {
    window.saveGate = new Promise((resolve) => {
      window.releaseSave = resolve;
    });
  });
  await editor.locator(".status-field input").fill("202");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => window.saveStarted === true);
  await editor.locator(".status-field input").fill("203");
  await page.evaluate(() => window.releaseSave());
  await editor.getByRole("button", { name: "保存", exact: true }).waitFor();
  await page.waitForFunction(() => window.savedRule?.response.statusCode === 202);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await editor.locator(".status-field input").inputValue(),
    "203",
    "Late save discarded newer edits",
  );
  await page.waitForFunction(async () => {
    const value = (await chrome.storage.session.get("mockEditorDraftV1:7"))["mockEditorDraftV1:7"];
    return (
      value?.draft.response.statusCode === 203 &&
      value.baseline.response.statusCode === 202 &&
      value.revision === 1
    );
  });
  await page.evaluate(() => {
    window.saveGate = undefined;
  });
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => window.savedRule?.response.statusCode === 203);

  // A page switch can unmount an editor before the save resolves or the
  // debounce timer fires. The text entered after clicking Save must survive.
  await page.evaluate(() => {
    window.saveStarted = false;
    window.saveGate = new Promise((resolve) => {
      window.releaseSave = resolve;
    });
  });
  await editor.locator(".status-field input").fill("204");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => window.saveStarted);
  await editor.locator(".status-field input").fill("205");
  await page.evaluate(() => window.unmountEditor());
  const pending = await page.evaluate(
    async () => (await chrome.storage.session.get("mockEditorDraftV1:7"))["mockEditorDraftV1:7"],
  );
  assert.equal(pending?.draft.response.statusCode, 205, "A pending save lost later edits on unmount");
  await page.evaluate(() => window.releaseSave());
  await page.waitForFunction(() => window.savedRule?.response.statusCode === 204);
  await page.waitForFunction(async () => {
    const saved = (await chrome.storage.session.get("mockEditorDraftV1:7"))["mockEditorDraftV1:7"];
    return (
      saved?.draft.response.statusCode === 205 &&
      saved.baseline.response.statusCode === 204 &&
      saved.revision === 3
    );
  });
  await page.evaluate(() => window.restoreEditor());
  assert.equal(await editor.locator(".status-field input").inputValue(), "205");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => window.savedRule?.response.statusCode === 205);
  assert.equal(await page.evaluate(() => window.saveRevision), 3);
  await page.waitForFunction(
    async () => !(await chrome.storage.session.get("mockEditorDraftV1:7"))["mockEditorDraftV1:7"],
  );

  await page.goto(server.resolvedUrls.local[0] + "scripts/fixtures/workspace-races.html");
  await page.getByLabel("开始记录当前标签页").click();
  await page.waitForFunction(() => typeof window.releaseCapture === "function");
  await page.evaluate(() => window.changeTarget(2));
  await page.waitForFunction(() => document.querySelector(".brand-copy")?.textContent.includes("b.test"));
  await page.evaluate(() => window.releaseCapture());
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await page.getByLabel("开始记录当前标签页").count(),
    1,
    "Old Tab response changed the new Tab controls",
  );

  await page.reload();
  await page.getByLabel("开始记录当前标签页").click();
  await page.waitForFunction(() => typeof window.releaseCapture === "function");
  await page.evaluate(() => {
    window.emitRuntime({
      type: "CAPTURE_STATE_CHANGED",
      tabId: 1,
      state: {
        enabled: false,
        connected: false,
        phase: "failed",
        responseBodyCapture: "unavailable",
        targetOrigin: "https://a.test",
        notice: "newer notice",
      },
    });
    window.releaseCapture();
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await page.getByLabel("开始记录当前标签页").count(),
    1,
    "A late reply replaced a newer capture state",
  );
  assert.equal(await page.locator(".runtime-band").innerText(), "newer notice");

  await page.getByLabel("运行当前标签页 Mock").click();
  await page.waitForFunction(() => typeof window.releaseMock === "function");
  await page.evaluate(() => {
    window.emitRuntime({
      type: "MOCK_STATE_CHANGED",
      tabId: 1,
      state: {
        enabled: false,
        connected: false,
        phase: "failed",
        adapter: "unavailable",
        targetOrigin: "https://a.test",
        notice: "newer mock notice",
      },
    });
    window.releaseMock();
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await page.getByLabel("运行当前标签页 Mock").count(),
    1,
    "A late reply replaced a newer Mock state",
  );
  assert.equal(await page.locator(".runtime-band").innerText(), "newer mock notice");
  assert.equal(await page.locator(".toast").count(), 0, "A stale success toast appeared after a failure");

  await page.reload();
  await page.locator('[role="tab"]').nth(1).click();
  await page.getByLabel("编辑规则").click();
  await page.locator(".status-field input").fill("202");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => typeof window.releaseRule === "function");
  await page.evaluate(() => window.changeTarget(1, "https://b.test/page"));
  await page.waitForFunction(() => document.querySelector(".brand-copy")?.textContent.includes("b.test"));
  await page.evaluate(() => window.releaseRule());
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await page.locator(".editor-shell").count(),
    0,
    "Old save reopened the editor after same-Tab navigation",
  );
  await page.evaluate(() => window.changeTarget(3));
  await page.locator(".toast-error").waitFor();
  assert.equal(
    await page.getByLabel("开始记录当前标签页").isDisabled(),
    true,
    "Failed binding left controls targeting the previous Tab",
  );
  await page.reload();
  await page.getByLabel("刷新请求").waitFor();
  await page.evaluate(() => {
    window.delayRequestReads = true;
  });
  await page.getByLabel("刷新请求").click();
  await page.getByLabel("刷新请求").click();
  await page.waitForFunction(() => window.requestResolvers?.length === 2);
  await page.evaluate(() => window.requestResolvers[1]("new"));
  await page.getByText("/new", { exact: true }).waitFor();
  await page.evaluate(() => window.requestResolvers[0]("old"));
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await page.getByText("/new", { exact: true }).count(),
    1,
    "An older request read replaced the newer list",
  );

  await page.reload();
  await page.getByLabel("开始记录当前标签页").waitFor();
  await page.evaluate(() => {
    window.delayCaptureRead = true;
    window.changeTarget(2);
  });
  await page.waitForFunction(() => typeof window.releaseCaptureRead === "function");
  await page.evaluate(() =>
    window.emitRuntime({
      type: "CAPTURE_STATE_CHANGED",
      tabId: 2,
      state: {
        phase: "running",
        enabled: true,
        connected: true,
        responseBodyCapture: "debugger",
        targetOrigin: "https://b.test",
        notice: null,
      },
    }),
  );
  await page.evaluate(() => window.releaseCaptureRead());
  await page.waitForFunction(() => document.querySelector(".brand-copy")?.textContent.includes("b.test"));
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await page.getByLabel("停止记录当前标签页").count(),
    1,
    "Hydration overwrote a newer runtime event",
  );
  await page.reload();
  await page.getByLabel("开始记录当前标签页").waitFor();
  await page.evaluate(() => {
    window.delayCaptureRead = true;
    window.changeTarget(1);
  });
  await page.waitForFunction(() => typeof window.releaseCaptureRead === "function");
  await page.evaluate(() => window.navigateWithoutRebind(1, "https://b.test/page"));
  await page.waitForFunction(() => document.querySelector(".brand-copy")?.textContent.includes("b.test"));
  await page.evaluate(() => window.releaseCaptureRead());
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.ok(
    (await page.locator(".brand-copy").innerText()).includes("b.test"),
    "Hydration restored stale page metadata after navigation",
  );
  assert.deepEqual(errors, []);
  console.log(
    "Late-save edits, draft recovery, stale Tab and runtime replies, same-Tab navigation, failed binding and out-of-order reads passed.",
  );
} finally {
  await browser?.close();
  await server.close();
}
