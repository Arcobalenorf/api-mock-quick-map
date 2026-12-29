import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const temp = await mkdtemp(join(tmpdir(), "mock-coverage-"));
const extension = join(temp, "extension");
const shots = resolve("artifacts/coverage");
let cacheReads = 0;
const server = createServer((req, res) => {
  const send = (type, data) => {
    res.setHeader("Content-Type", type);
    res.end(data);
  };
  if (req.url === "/")
    return send("text/html", "<title>Orders</title><body>Orders<script>fetch('/bootstrap')</script></body>");
  if (req.url === "/http-cache") {
    res.setHeader("Cache-Control", "private, max-age=3600");
    return send("application/json", JSON.stringify({ rev: ++cacheReads }));
  }
  if (req.url === "/sw.js")
    return send(
      "application/javascript",
      `
    self.addEventListener("activate", e => e.waitUntil(clients.claim()));
    self.addEventListener("fetch", e => {
      if (new URL(e.request.url).pathname === "/cached") e.respondWith(Response.json({from: "sw"}));
    });`,
    );
  if (req.url === "/frame")
    return send(
      "text/html",
      `<script>fetch('/frame-orders').then(r=>r.json()).then(data=>parent.postMessage(data,'*'))</script>`,
    );
  if (req.url === "/nested")
    return send(
      "text/html",
      `<script>const worker = new Worker('/job.js'); worker.onmessage = e => parent.postMessage(e.data,'*')</script>`,
    );
  if (req.url === "/job.js")
    return send(
      "application/javascript",
      "fetch('/worker-orders').then(r=>r.json()).then(data=>postMessage(data))",
    );
  if (req.url === "/redirect") {
    res.writeHead(302, { Location: "/orders" });
    return res.end();
  }
  if (req.url === "/missing") res.statusCode = 404;
  send("application/json", JSON.stringify({ from: "server", path: req.url, total: 42 }));
});
let ctx;
try {
  await mkdir(shots, { recursive: true });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  await cp(resolve("dist"), extension, { recursive: true });
  // Isolated test copy only. The production manifest still requires a user action.
  const manifestPath = join(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(manifest.host_permissions, undefined);
  await writeFile(manifestPath, JSON.stringify({ ...manifest, host_permissions: ["http://127.0.0.1/*"] }));
  ctx = await chromium.launchPersistentContext(join(temp, "profile"), {
    locale: "zh-CN",
    channel: "chromium",
    headless: true,
    viewport: { width: 390, height: 800 },
    args: ["--site-per-process", "--disable-extensions-except=" + extension, "--load-extension=" + extension],
  });
  const bg = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  bg.on("console", (msg) => {
    if (!msg.text().includes("browser is shutting down")) console.log("service worker", msg.text());
  });
  if (process.env.TRACE_CAPTURE)
    await bg.evaluate(() =>
      chrome.debugger.onEvent.addListener((source, method, p) => {
        if (
          method.startsWith("Fetch.") ||
          [
            "Network.requestWillBeSent",
            "Network.loadingFailed",
            "Network.responseReceived",
            "Network.loadingFinished",
          ].includes(method)
        )
          console.log(
            JSON.stringify([
              source.sessionId,
              method,
              p.requestId,
              p.networkId,
              p.request?.url,
              p.errorText,
              p.response?.status,
            ]),
          );
      }),
    );
  const app = ctx.pages()[0];
  await app.goto(origin);
  const tabId = await bg.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.storage.session.set({
      sidePanelTargetsV1: { [tab.windowId]: { tabId: tab.id, capturedAt: Date.now() } },
    });
    return tab.id;
  });
  const panel = await ctx.newPage();
  const errors = [];
  panel.on("pageerror", (e) => errors.push(e.message));
  panel.setDefaultTimeout(7000);
  await panel.goto(new URL("sidepanel.html", bg.url()).href);
  const messages = (type, data = {}) =>
    panel.evaluate((msg) => chrome.runtime.sendMessage(msg), { type, tabId, ...data });
  const shot = (name) => panel.screenshot({ path: join(shots, name + ".png") });
  await panel.getByText("接口记录已关闭", { exact: true }).waitFor();
  await shot("start");
  await panel.getByText("开启记录并刷新页面", { exact: true }).click();
  await panel.getByText("/bootstrap", { exact: true }).waitFor();
  await panel.getByText("记录中", { exact: true }).waitFor();
  const readCached = () => app.evaluate(async () => (await (await fetch("/http-cache")).json()).rev);
  assert.equal(await readCached(), 1);
  assert.equal(await readCached(), 1);
  await panel
    .locator(".request-row")
    .filter({ hasText: "/http-cache" })
    .getByText("缓存", { exact: true })
    .waitFor();
  await panel.getByLabel("搜索请求和规则").fill("bootstrap");
  await panel.getByRole("tab").nth(2).click();
  await panel
    .locator(".capture-check")
    .getByText(/当前筛选隐藏了 1 条/)
    .waitFor();
  await panel.setViewportSize({ width: 320, height: 720 });
  await shot("capture-check");
  await panel.locator(".capture-metrics button").filter({ hasText: "HTTP 缓存" }).click();
  assert.equal(await panel.getByLabel("筛选来源").inputValue(), "cache");
  assert.equal(await panel.getByLabel("搜索请求和规则").inputValue(), "");
  assert.equal(await panel.locator(".request-row").count(), 1);
  await panel.getByText("重置", { exact: true }).click();
  await panel.locator(".capture-options summary").click();
  const noCache = panel.getByLabel("记录期间禁用 HTTP 缓存");
  await noCache.click();
  await panel.locator(".capture-options input:checked:enabled").first().waitFor();
  await shot("capture-options");
  assert.equal(await readCached(), 2);
  assert.equal(await readCached(), 3);
  await panel.getByLabel("停止记录当前标签页").click();
  await panel.getByLabel("开始记录当前标签页").waitFor();
  const restored = await readCached();
  assert.equal(await readCached(), restored);
  await panel.getByLabel("开始记录当前标签页").click();
  await panel.getByText("记录中", { exact: true }).waitFor();
  assert.equal((await messages("GET_CAPTURE_STATE")).state.options.disableCache, false);
  await panel.setViewportSize({ width: 390, height: 800 });
  console.log("HTTP cache detection, filtered diagnostics, bypass and automatic cache restoration passed");
  const children = () =>
    app.evaluate(async () => {
      const worker = new Worker("/job.js");
      const child = document.createElement("iframe");
      const result = Promise.all([
        new Promise((resolve) => (worker.onmessage = (e) => resolve(e.data))),
        new Promise((resolve) => window.addEventListener("message", (e) => resolve(e.data), { once: true })),
      ]);
      child.src = location.origin.replace("127.0.0.1", "localhost") + "/frame";
      document.body.append(child);
      return Promise.race([result, new Promise((resolve) => setTimeout(() => resolve("timeout"), 5000))]);
    });
  console.log("child results", await children());
  await app.evaluate(async () => {
    navigator.sendBeacon("/beacon", "ready");
    await Promise.all([
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "/xhr");
        xhr.onload = resolve;
        xhr.onerror = reject;
        xhr.send();
      }),
      fetch("/redirect"),
      fetch("/session.js"),
      fetch("/missing"),
      fetch("/ping", { method: "HEAD" }),
      fetch("/options", { method: "OPTIONS" }),
      ...["GetOrder", "ListUsers"].map((operationName) =>
        fetch("/graphql", { method: "POST", body: JSON.stringify({ operationName }) }),
      ),
    ]);
  });
  await panel.waitForFunction(() => document.querySelectorAll(".request-row").length >= 14);
  const requests = (await messages("GET_DISCOVERED_REQUESTS")).requests;
  console.log(
    requests.map((r) => [
      r.displayUrl,
      r.operationName,
      r.context,
      r.transport,
      r.statusCode,
      r.responseBody.available,
    ]),
  );
  console.log((await messages("GET_RUNTIME_DIAGNOSTICS")).diagnostics);
  await shot("requests");
  assert.equal(
    requests.some((r) => r.displayUrl === "/favicon.ico"),
    false,
  );
  await panel.setViewportSize({ width: 320, height: 620 });
  await shot("narrow");
  const checkWidth = async () =>
    assert.ok(
      await panel.evaluate(() =>
        [
          ...document.querySelectorAll(
            "main,.app-header,.workspace-toolbar,.editor-header,.editor-content,.request-row,.rule-row,.scenario-manager",
          ),
        ].every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
      "Unexpected horizontal overflow",
    );
  await checkWidth();
  const search = panel.getByLabel("搜索请求和规则");
  await search.fill("GetOrder");
  assert.equal(await panel.locator(".request-row").count(), 1);
  await search.fill("server");
  assert.ok((await panel.locator(".request-row").count()) >= 5);
  await search.fill("no-matches");
  await panel.getByText("清除全部筛选").click();
  if (!(await panel.getByLabel("筛选来源").isVisible())) await panel.getByLabel("筛选请求").click();
  await panel.getByLabel("筛选来源").selectOption("worker");
  assert.equal(await panel.locator(".request-row").count(), 1);
  await panel.getByText("重置", { exact: true }).click();
  await panel.setViewportSize({ width: 390, height: 800 });
  assert.equal(requests.find((r) => r.displayUrl === "/worker-orders")?.context, "worker");
  assert.equal(requests.find((r) => r.displayUrl === "/frame-orders")?.context, "iframe");
  assert.equal(requests.find((r) => r.displayUrl === "/redirect")?.statusCode, 302);
  assert.equal(requests.find((r) => r.displayUrl === "/beacon")?.method, "POST");
  assert.equal(requests.find((r) => r.displayUrl === "/ping")?.method, "HEAD");
  assert.equal(requests.find((r) => r.displayUrl === "/ping")?.error, null);
  assert.equal(requests.find((r) => r.displayUrl === "/xhr")?.transport, "XHR");
  assert.equal(requests.find((r) => r.displayUrl === "/options")?.method, "OPTIONS");
  assert.equal(requests.find((r) => r.displayUrl === "/session.js")?.responseBody.available, true);
  assert.equal(requests.filter((r) => r.displayUrl === "/graphql").length, 2);
  const row = (path) => panel.locator(".request-row").filter({ hasText: path });
  for (const path of ["/worker-orders", "/frame-orders"]) {
    await row(path).locator(".primary-button").click();
    await panel.locator(".cm-content").waitFor();
    await panel.locator(".status-field input").fill("201");
    await panel.locator(".cm-content").click();
    await panel.keyboard.press("ControlOrMeta+a");
    await panel.keyboard.insertText('{"from":"mock"}');
    await shot("editor");
    await panel.getByText("应用到当前 Tab", { exact: true }).click();
    await panel.getByText("已应用到当前 Tab，等待请求命中").waitFor();
    await panel.getByLabel("返回", { exact: true }).click();
  }
  assert.deepEqual(await children(), [{ from: "mock" }, { from: "mock" }]);
  await row("/frame-orders").getByText("MOCK", { exact: true }).waitFor();
  console.log(
    (await messages("GET_DISCOVERED_REQUESTS")).requests
      .filter((r) => r.displayUrl.includes("-orders"))
      .map((r) => [r.displayUrl, r.statusCode, r.responseSource, r.occurrenceCount, r.error]),
  );
  console.log((await messages("GET_RUNTIME_DIAGNOSTICS")).diagnostics);
  await row("/worker-orders").getByText("MOCK", { exact: true }).waitFor();
  await shot("mock");
  await row("/worker-orders").locator(".request-address-button").click();
  await shot("details");
  await panel.getByLabel("返回请求列表").click();
  // Temporary response edits must reach the real frame/worker server once,
  // then the original fixed rules must resume without a manual restart.
  for (const saved of (await messages("GET_RULES")).ruleState.rules) {
    const tempRule = {
      ...saved,
      response: { ...saved.response, edits: [{ op: "replace", path: "/from", value: '"edited"' }] },
    };
    const armed = await messages("APPLY_TEMPORARY", {
      rule: tempRule,
      expectedOrigin: origin,
      duration: "once",
    });
    assert.equal(armed.ok, true, JSON.stringify(armed));
  }
  const edits = await children();
  assert.deepEqual(
    edits.map((item) => [item.from, item.total]),
    [
      ["edited", 42],
      ["edited", 42],
    ],
  );
  for (const key of ["/worker-orders", "/frame-orders"])
    await row(key).getByText("PATCH", { exact: true }).waitFor();
  const patches = (await messages("GET_REQUEST_HISTORY")).requests.filter((item) => item.patched);
  assert.equal(patches.length, 2);
  for (const item of patches) {
    assert.equal(JSON.parse(item.lastLiveResponse.responseBody.value).from, "server");
    assert.equal(JSON.parse(item.responseBody.value).from, "edited");
    assert.equal(item.appliedRule.temporary, true);
  }
  assert.deepEqual(await children(), [{ from: "mock" }, { from: "mock" }]);
  // A worker created inside a cross-site frame uses the frame's Fetch session.
  const nestedUrl = origin.replace("127.0.0.1", "localhost") + "/worker-orders";
  const base = (await messages("GET_RULES")).ruleState;
  const original = base.rules.find((rule) => rule.match.url.endsWith("/worker-orders"));
  const nestedRule = { ...original, id: "nested", match: { ...original.match, url: nestedUrl } };
  const nestedApplied = await messages("APPLY_RULE", {
    rule: nestedRule,
    expectedRevision: base.revision,
    expectedOrigin: origin,
  });
  assert.equal(nestedApplied.applied, true, JSON.stringify(nestedApplied));
  const nestedResult = await app.evaluate(
    () =>
      new Promise((resolve) => {
        window.addEventListener("message", (e) => resolve(e.data), { once: true });
        const frame = document.createElement("iframe");
        frame.src = location.origin.replace("127.0.0.1", "localhost") + "/nested";
        document.body.append(frame);
        setTimeout(() => resolve("timeout"), 5000);
      }),
  );
  assert.deepEqual(nestedResult, { from: "mock" });
  await row("/worker-orders").filter({ hasText: "localhost" }).getByText("MOCK", { exact: true }).waitFor();
  await row("GetOrder").locator(".primary-button").click();
  await panel.getByText("GraphQL · GetOrder · 仅匹配此操作").waitFor();
  await panel.locator(".status-field input").fill("209");
  await panel.getByLabel("专注编辑正文").click();
  await panel.locator(".cm-content").click();
  await panel.keyboard.press("Control+Enter");
  await panel.getByText("已应用到当前 Tab，等待请求命中").waitFor();
  const graph = () =>
    app.evaluate(() =>
      Promise.all(
        ["GetOrder", "ListUsers"].map(
          async (operationName) =>
            (await fetch("/graphql", { method: "POST", body: JSON.stringify({ operationName }) })).status,
        ),
      ),
    );
  assert.deepEqual(await graph(), [209, 200]);
  await panel.getByText(/已命中 v/).waitFor();
  await panel.getByLabel("返回", { exact: true }).click();
  await panel.getByText("记录选项", { exact: true }).click();
  await panel.getByLabel("同源刷新时保留记录").click();
  await panel.locator(".capture-options input:checked:enabled").first().waitFor();
  await app.reload();
  await panel.waitForFunction(() => document.querySelector(".request-row")?.innerText.includes("/bootstrap"));
  await row("ListUsers").waitFor();
  await app.evaluate(async () => {
    const ready = new Promise((resolve) =>
      navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }),
    );
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await ready;
  });
  const cached = () => app.evaluate(async () => (await (await fetch("/cached")).json()).from);
  assert.equal(await cached(), "sw");
  await row("/cached").getByText("SW", { exact: true }).waitFor();
  if (!(await panel.getByLabel("筛选来源").isVisible())) await panel.getByLabel("筛选请求").click();
  await panel.getByLabel("筛选来源").selectOption("service-worker");
  assert.equal(await panel.locator(".request-row").count(), 1);
  await panel.getByText("重置", { exact: true }).click();
  await panel.getByLabel("绕过 Service Worker").click();
  await panel.locator(".capture-options input:checked:enabled").nth(1).waitFor();
  assert.equal(await cached(), "server");
  await panel.getByLabel("停止记录当前标签页").click();
  await panel.getByLabel("开始记录当前标签页").waitFor();
  assert.equal(await cached(), "sw");
  assert.deepEqual(await graph(), [209, 200]);
  await panel.getByLabel("开始记录当前标签页").click();
  await panel.getByText("记录中", { exact: true }).waitFor();
  await app.reload();
  await panel.waitForFunction(() => document.querySelectorAll(".request-row").length === 1);
  await row("/bootstrap").waitFor();
  await panel.setViewportSize({ width: 320, height: 620 });
  await panel.getByRole("tab").nth(1).click();
  await checkWidth();
  await shot("rules");
  await panel.locator(".rule-row").filter({ hasText: "GetOrder" }).getByLabel("禁用规则").click();
  await panel.getByText("应用 3 条", { exact: true }).waitFor();
  assert.deepEqual(await graph(), [209, 200]);
  await panel.getByText("应用 3 条", { exact: true }).click();
  await panel.getByText("已在当前 Tab 加载 3 条规则").waitFor();
  assert.deepEqual(await graph(), [200, 200]);
  await panel.getByText("新建规则", { exact: true }).click();
  await panel.locator(".cm-content").waitFor();
  await checkWidth();
  await shot("manual");
  await panel.locator(".url-field input").fill(origin + "/manual");
  await panel.locator(".status-field input").fill("207");
  await panel.getByText("应用到当前 Tab", { exact: true }).click();
  await panel.getByText("已应用到当前 Tab，等待请求命中").waitFor();
  assert.equal(await app.evaluate(async () => (await fetch("/manual")).status), 207);
  await panel.getByLabel("返回", { exact: true }).click();
  await panel.getByRole("tab").nth(3).click();
  await checkWidth();
  assert.deepEqual((await messages("GET_RUNTIME_DIAGNOSTICS")).diagnostics, []);
  await panel.getByRole("tab").first().click();
  await app.evaluate(async () => {
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => fetch("/burst/" + i).then((response) => response.json())),
    );
  });
  await panel.waitForFunction(
    () =>
      [...document.querySelectorAll(".request-address strong")].filter((el) =>
        el.textContent.startsWith("/burst/"),
      ).length === 100,
    null,
    { timeout: 15000 },
  );
  const burst = (await messages("GET_DISCOVERED_REQUESTS")).requests.filter((r) =>
    r.displayUrl.startsWith("/burst/"),
  );
  assert.equal(new Set(burst.map((r) => r.url)).size, 100);
  assert.ok(burst.every((r) => r.responseBody.available));
  await panel.locator(".workspace-content").evaluate((el) => {
    el.scrollTop = 850;
  });
  await panel.waitForFunction(() => document.querySelector(".workspace-content").scrollTop > 0);
  await panel.locator(".request-address-button").nth(11).click();
  await panel.getByLabel("返回请求列表").click();
  assert.ok(await panel.locator(".workspace-content").evaluate((el) => el.scrollTop > 0));
  await panel.getByLabel("清空当前文档请求").click();
  await panel.getByText("正在等待请求").waitFor();
  await app.evaluate(() => fetch("/before-navigation"));
  await row("/before-navigation").waitFor();
  await panel.locator(".capture-options summary").click();
  await panel.getByLabel("同源刷新时保留记录").click();
  await panel.locator(".capture-options input:checked:enabled").first().waitFor();
  await app.goto(origin.replace("127.0.0.1", "localhost"));
  await panel.getByLabel("开始记录当前标签页").waitFor();
  await panel.waitForFunction(() => !document.querySelector(".request-row"));
  assert.equal((await messages("GET_DISCOVERED_REQUESTS")).requests.length, 0);
  assert.deepEqual(errors, []);
  console.log("Network coverage passed");
} finally {
  await ctx?.close();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
