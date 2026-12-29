import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const temp = await mkdtemp(join(tmpdir(), "mock-studio-"));
const extension = join(temp, "extension");
const shots = resolve("artifacts/studio");
const crossOriginCalls = [];
const other = createServer((req, res) => {
  crossOriginCalls.push(req.method);
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
  res.setHeader("Access-Control-Max-Age", "0");
  res.setHeader("Access-Control-Allow-Methods", "POST");
  res.setHeader("Access-Control-Allow-Headers", "X-Region, Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "X-Server");
  res.setHeader("X-Server", "live");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  if (req.method === "OPTIONS") res.statusCode = 204;
  res.end('{"account":"live","a":13}');
});
let sent = 0;
let releaseSlow;
const server = createServer((req, res) => {
  const send = (type, data) => {
    res.setHeader("Content-Type", type);
    res.end(data);
  };
  if (req.url === "/")
    return send("text/html", "<title>Orders</title><body>Orders<script>fetch('/bootstrap')</script></body>");
  if (req.url.startsWith("/stream")) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    res.write("data: privatePayload\n\n");
    return;
  }
  if (req.url === "/slow") {
    releaseSlow = () => send("application/json", '{"done":true}');
    return;
  }
  if (req.url.startsWith("/orders")) {
    const call = ++sent;
    const body =
      '{"id":9223372036854775807,"order":{"status":"paid","total":' +
      call +
      '},"items":[{"price":42},{"price":88}],"active":true}';
    res.writeHead(201, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Encoding": "gzip",
      ETag: '"old"',
      "X-Sequence": String(call),
      "Set-Cookie": ["hello=a", "other=b"],
      "Cache-Control": "no-store",
    });
    return res.end(gzipSync(body));
  }
  send("application/json", JSON.stringify({ from: "server", path: req.url, total: 42 }));
});
server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  const result = createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
      result +
      "\r\n\r\n",
  );
  socket.write(Buffer.from([0x81, 2, 111, 107]));
  socket.on("data", (data) => {
    if ((data[0] & 15) === 8) socket.end(Buffer.from([0x88, 0]));
  });
  socket.on("error", () => socket.destroy());
});
let ctx;
try {
  await mkdir(shots, { recursive: true });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  await new Promise((done) => other.listen(0, "127.0.0.1", done));
  const crossUrl = "http://127.0.0.1:" + other.address().port + "/cors";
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
          method.includes("Socket") ||
          method.includes("eventSource") ||
          p.request?.url?.includes("/stream")
        )
          console.log(JSON.stringify([method, p.type, p.requestId, p.url]));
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
  const path = "/orders?page=1&ts=123";
  const post = () =>
    app.evaluate(async (url) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "X-Region": "north" },
        body: JSON.stringify({ user: { id: 77 }, role: "admin" }),
      });
      return { status: res.status, body: await res.text(), headers: Object.fromEntries(res.headers) };
    }, path);
  const get = () => app.evaluate(async (url) => (await fetch(url)).text(), path);
  const waitFor = async (fn) => {
    for (let index = 0; index < 100; index++) {
      if (await fn()) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error("condition timeout: " + fn);
  };
  const history = async () =>
    (await messages("GET_REQUEST_HISTORY")).requests.filter((item) => item.url.endsWith(path));
  const state = async () => (await messages("GET_MOCK_STATE")).mockState;
  const idle = () => waitFor(async () => !(await state()).enabled);
  const rule = {
    id: "fixture",
    name: "订单",
    pageOrigin: origin,
    enabled: true,
    match: { method: "POST", url: origin + path, type: "exact", originMode: "exact", queryMode: "exact" },
    source: { requestId: null, requestUrl: null },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    response: {
      statusCode: 207,
      headers: { "Content-Type": "application/json" },
      body: "{}",
      bodyType: "json",
      bodySource: "manual",
    },
  };
  const temporary = async (response, duration = "once") => {
    const result = await messages("APPLY_TEMPORARY", {
      expectedOrigin: origin,
      rule: { ...rule, response: { ...rule.response, ...response } },
      duration,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.mockState;
  };
  await post();
  await temporary({
    edits: [
      { op: "replace", path: "/order/status", value: '"已退款"' },
      { op: "replace", path: "/items/*/price", value: "0", all: true },
    ],
  });
  const result = await post();
  assert.equal(result.status, 201);
  assert.equal(result.headers["x-sequence"], "2");
  assert.equal(result.headers.etag, undefined);
  assert.equal(result.headers["content-encoding"], undefined);
  assert.equal(
    result.body,
    '{"id":9223372036854775807,"order":{"status":"已退款","total":2},"items":[{"price":0},{"price":0}],"active":true}',
  );
  await idle();
  await waitFor(async () => (await history()).length === 2);
  const first = (await history())[0];
  assert.equal(first.patched, true);
  assert.equal(first.responseSource, "mock");
  assert.ok(first.lastLiveResponse.responseBody.value.includes('"paid","total":2'));
  assert.deepEqual(first.lastMockResponse.responseBody.value, result.body);
  assert.ok(!JSON.stringify(first).includes("hello=a"));
  assert.ok((await post()).body.includes('"paid"'));
  await temporary({ edits: [{ op: "remove", path: "/missing" }] });
  assert.ok((await post()).body.includes('"paid"'));
  assert.equal(sent, 4, "invalid patch must never replay a POST");
  await idle();
  assert.match((await messages("GET_RUNTIME_DIAGNOSTICS")).diagnostics[0].message, /局部修改失败/);
  await messages("CLEAR_RUNTIME_DIAGNOSTICS");
  await temporary({ body: '{"test":true}', delayMs: 50 }, "five");
  const batch = await Promise.all(Array.from({ length: 9 }, () => post()));
  assert.equal(batch.filter((item) => item.status === 207).length, 5);
  assert.equal(sent, 8);
  await idle();
  assert.equal((await messages("GET_RULES")).ruleState.rules.length, 0);
  await waitFor(async () => (await history()).length === 13);
  assert.equal(new Set((await history()).map((row) => row.id)).size, 13);
  await get();
  console.log(
    "Live edits, grouped data, independent calls, single POST fallback and concurrent limits passed",
  );
  // UI checks
  const row = panel
    .locator(".request-row")
    .filter({ hasText: "POST" })
    .filter({ hasText: "/orders" })
    .first();
  await row.locator(".primary-button").click();
  await panel.getByText(/动态字段 · 时间/).click();
  const setDynamic = async (path, source, key) => {
    await panel.getByLabel("动态响应字段").selectOption(path);
    await panel.getByLabel("动态值来源").selectOption(source);
    if (key) await panel.getByLabel("动态参数").fill(key);
    await panel.getByRole("button", { name: "设为动态值" }).click();
  };
  await setDynamic("/order/total", "count");
  await setDynamic("/id", "body", "/user/id");
  await setDynamic("/order/status", "query", "page");
  await panel.getByText("预览第一次响应").click();
  await panel.locator(".dynamic-fields pre").waitFor();
  await shot("dynamic");
  await panel.getByLabel("临时生效范围").selectOption("session");
  await panel.getByRole("button", { name: "临时应用" }).click();
  await panel.locator(".temporary-live").waitFor();
  const actual = JSON.parse((await post()).body);
  assert.equal(actual.id, 77);
  assert.deepEqual(actual.order, { total: 1, status: "1" });
  assert.equal(JSON.parse((await post()).body).order.total, 2);
  await panel.getByRole("button", { name: "撤销", exact: true }).click();
  await idle();
  await row.locator(".primary-button").click();
  await panel.getByText("勾选请求条件", { exact: false }).click();
  await panel.getByRole("button", { name: "忽略时间戳等" }).click();
  assert.equal(await panel.getByLabel("Query ts", { exact: true }).isChecked(), false);
  await panel.getByLabel("Body /user/id", { exact: true }).check();
  await panel.getByLabel("Header X-Region", { exact: true }).check();
  await panel.getByText("勾选请求条件", { exact: false }).click();
  await panel.getByRole("button", { name: "局部修改", exact: true }).click();
  await panel.getByLabel("修改 /order/status", { exact: true }).click();
  await panel.getByLabel("字段值").fill("refunded");
  await panel.getByRole("button", { name: "确认修改" }).click();
  await shot("editor-patch");
  await panel.getByText("与创建时的真实响应对比", { exact: true }).click();
  await panel.locator(".response-diff").getByText("/body/order/status", { exact: true }).waitFor();
  assert.equal(await panel.locator(".response-diff .diff-change").count(), 1);
  await panel.getByText("与创建时的真实响应对比", { exact: true }).click();
  await panel.getByLabel("临时生效范围").selectOption("five");
  await panel.getByRole("button", { name: "临时应用" }).click();
  await panel.getByText("剩 5 次", { exact: true }).waitFor();
  assert.ok((await post()).body.includes("refunded"));
  await panel.getByText("剩 4 次", { exact: true }).waitFor();
  await row.getByText("PATCH", { exact: true }).waitFor();
  await shot("temporary");
  await panel.getByRole("button", { name: "撤销", exact: true }).click();
  await idle();
  assert.ok((await post()).body.includes("paid"));
  await waitFor(async () => (await history()).length === 18);
  await panel.getByRole("button", { name: "继续编辑", exact: true }).click();
  await panel.getByText("已修改 1 项", { exact: true }).waitFor();
  await panel.getByText('"refunded"', { exact: true }).last().waitFor();
  await panel.getByText("勾选请求条件", { exact: false }).click();
  assert.equal(await panel.getByLabel("Body /user/id", { exact: true }).isChecked(), true);
  assert.equal(await panel.getByLabel("Header X-Region", { exact: true }).isChecked(), true);
  assert.equal((await messages("GET_RULES")).ruleState.rules.length, 0);
  await panel.getByRole("button", { name: "返回", exact: true }).click();
  await panel.getByRole("dialog").getByRole("button", { name: "放弃修改" }).click();
  await panel.locator(".trial-draft").waitFor({ state: "detached" });
  await panel.getByRole("button", { name: "流水", exact: true }).click();
  await panel.locator(".history-row").nth(17).waitFor();
  await panel
    .locator(".history-row")
    .filter({ hasText: "PATCH" })
    .first()
    .locator(".request-address-button")
    .click();
  await panel.getByText("PATCH Response", { exact: true }).waitFor();
  assert.ok((await panel.locator(".response-body-preview").first().innerText()).includes("refunded"));
  await panel.getByRole("button", { name: "树形", exact: true }).first().click();
  await panel.getByLabel("搜索字段或值").fill("refund");
  assert.equal(await panel.locator(".tree-entry").count(), 1);
  await shot("call-details");
  await panel.getByLabel("返回请求列表").click();
  await panel.getByRole("button", { name: "聚合", exact: true }).click();
  await row.getByLabel("收藏并置顶").click();
  await row.getByLabel("取消收藏").waitFor();
  await row.getByLabel("快速模拟和接口别名").click();
  await row.getByLabel("接口别名", { exact: true }).fill("订单列表");
  await row.getByText("保存别名", { exact: true }).click();
  await row
    .getByText(/订单列表/)
    .first()
    .waitFor();
  await panel.setViewportSize({ width: 320, height: 720 });
  const checkWidth = async (page) => {
    const items = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".app-header,.request-row,.editor-content,.edit-mode,.json-tree,.temporary-bar,.tree-line,.quick-mock,.condition-picker,.workspace-toolbar,.work-primary,.work-detail,.details-scroll",
        ),
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    );
    assert.deepEqual(items, []);
  };
  await checkWidth(panel);
  await shot("quick-320");
  await row.getByRole("button", { name: "500 服务异常", exact: true }).click();
  await panel.getByText("剩 1 次", { exact: true }).waitFor();
  assert.equal((await post()).status, 500);
  await idle();
  assert.equal((await post()).status, 201);
  await panel.getByRole("button", { name: "收藏", exact: true }).click();
  assert.equal(await panel.locator(".request-row").count(), 1);
  await panel.getByRole("button", { name: "收藏", exact: true }).click();
  await row.locator(".primary-button").click();
  await panel.getByRole("button", { name: "局部修改", exact: true }).click();
  await panel.getByLabel("修改 /active", { exact: true }).click();
  await panel.getByLabel("字段值").selectOption("false");
  await checkWidth(panel);
  await shot("field-320");
  await panel.getByRole("button", { name: "确认修改" }).click();
  await panel.getByText("应用到当前 Tab", { exact: true }).click();
  await panel.getByText("已应用到当前 Tab，等待请求命中", { exact: true }).waitFor();
  assert.equal(JSON.parse((await post()).body).active, false);
  await panel.getByRole("button", { name: "返回", exact: true }).click();
  await temporary({ statusCode: 418 });
  const inspected = (
    await messages("INSPECT_RUNTIME_MATCH", { request: { method: "POST", url: rule.match.url } })
  ).inspection;
  assert.deepEqual(
    inspected.rules.map((r) => [!!r.temporary, !!r.shadowed]),
    [
      [true, false],
      [false, true],
    ],
  );
  assert.equal((await post()).status, 418);
  assert.equal(JSON.parse((await post()).body).active, false);
  assert.equal((await state()).connected, true);
  const nextPage = ctx.waitForEvent("page");
  await panel.getByLabel("打开独立工作台").click();
  const work = await nextPage;
  work.on("pageerror", (e) => errors.push(e.message));
  work.setDefaultTimeout(7000);
  await work.setViewportSize({ width: 1280, height: 860 });
  await work.waitForURL("**/sidepanel.html?tabId=" + tabId);
  const workRow = work.locator(".request-row").filter({ hasText: "订单列表" }).first();
  await workRow.locator(".request-address-button").click();
  await work.getByText("PATCH Response", { exact: true }).waitFor();
  await checkWidth(work);
  await work.screenshot({ path: join(shots, "workbench.png") });
  await workRow.locator(".primary-button").click();
  await work.getByLabel("修改 /active", { exact: true }).waitFor();
  await checkWidth(work);
  await work.screenshot({ path: join(shots, "editor-wide.png") });
  await work.getByRole("button", { name: "返回", exact: true }).click();
  await messages("SET_MOCK_STATE", { enabled: false });
  await temporary({ statusCode: 429 });
  assert.equal((await post()).status, 429);
  await idle();
  assert.equal(JSON.parse((await post()).body).active, true);
  await panel.bringToFront();
  await messages("CLEAR_DISCOVERED_REQUESTS");
  await temporary({ statusCode: 500, body: '{"retry":true}' });
  assert.equal((await post()).status, 500);
  await idle();
  const retry = await post();
  const beforeReplay = sent;
  await panel.getByRole("button", { name: "流水", exact: true }).click();
  await panel.locator(".history-row").nth(1).waitFor();
  await panel.getByText("对比 / 回放", { exact: true }).click();
  await panel.getByText("全选", { exact: true }).click();
  await panel.getByText("对比", { exact: true }).click();
  await panel.locator(".call-diff").getByText("/retry", { exact: true }).waitFor();
  await shot("diff-320");
  await panel.getByText("重新选择", { exact: true }).click();
  await panel.getByText("存为场景", { exact: true }).click();
  await panel.getByLabel("回放场景名称").fill("重试成功");
  await checkWidth(panel);
  await shot("replay-320");
  await panel.getByText("保存回放场景", { exact: true }).click();
  await panel.getByText("重试成功", { exact: true }).waitFor();
  assert.equal((await state()).enabled, false);
  await panel.getByRole("button", { name: "应用场景", exact: true }).click();
  await panel.getByText(/已应用场景「重试成功」/).waitFor();
  assert.equal((await post()).status, 500);
  assert.equal((await post()).body, retry.body);
  assert.equal((await post()).body, retry.body);
  assert.equal(sent, beforeReplay);
  await messages("SET_MOCK_STATE", { enabled: false });
  await panel.getByRole("tab").first().click();
  console.log("History diff and three sequential replay calls verified without live requests");
  await app.evaluate(() => {
    window.stream = new EventSource("/stream?privateToken=example");
    window.socket = new WebSocket("ws://" + location.host + "/ws?privateToken=example");
    window.socket.onopen = () => window.socket.send("privatePayload");
    window.slow = fetch("/slow");
  });
  const activity = async () => (await messages("GET_NETWORK_ACTIVITY")).activity;
  await waitFor(async () => {
    const connections = await activity();
    return (
      connections.some((item) => item.transport === "SSE" && item.received === 1) &&
      connections.some((item) => item.transport === "WebSocket" && item.received === 1 && item.sent === 1) &&
      connections.some((item) => item.url.endsWith("/slow"))
    );
  });
  assert.doesNotMatch(JSON.stringify(await activity()), /privatePayload|privateToken/);
  await panel.bringToFront();
  await panel.getByRole("button", { name: "进行中", exact: true }).click();
  await panel.locator(".activity-row").filter({ hasText: "WebSocket" }).waitFor();
  await panel.locator(".activity-row").filter({ hasText: "SSE" }).waitFor();
  await checkWidth(panel);
  await shot("connections");
  releaseSlow();
  await app.evaluate(async () => {
    window.stream.close();
    window.socket.close();
    await window.slow;
  });
  await waitFor(async () => !(await activity()).some((item) => item.url.endsWith("/slow")));
  await waitFor(async () =>
    (await messages("GET_REQUEST_HISTORY")).requests.some((item) => item.displayUrl === "/slow"),
  );
  await messages("CLEAR_DISCOVERED_REQUESTS");
  assert.deepEqual(await activity(), []);
  assert.deepEqual(await history(), []);
  // An intercepted preflight must not grant blanket authorization for a later
  // real POST. Use a separate port and inspect the actual server calls.
  const crossRule = async (response) => {
    const result = await messages("APPLY_TEMPORARY", {
      expectedOrigin: origin,
      duration: "once",
      rule: {
        ...rule,
        match: { ...rule.match, url: crossUrl },
        response: { ...rule.response, ...response },
      },
    });
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  const crossPost = () =>
    app.evaluate(async (url) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "X-Region": "north", "Content-Type": "application/json" },
        body: "{}",
      });
      return { status: res.status, data: await res.json(), server: res.headers.get("X-Server") };
    }, crossUrl);
  await crossRule({ statusCode: 403 });
  assert.equal((await crossPost()).status, 403);
  await idle();
  assert.ok(!crossOriginCalls.includes("POST"));
  crossOriginCalls.length = 0;
  await crossRule({ edits: [{ op: "replace", path: "/account", value: '"edited"' }] });
  assert.deepEqual(await crossPost(), { status: 200, data: { account: "edited", a: 13 }, server: "live" });
  await idle();
  assert.deepEqual(crossOriginCalls, ["OPTIONS", "POST"]);
  assert.equal((await crossPost()).data.account, "live");
  assert.deepEqual(crossOriginCalls, ["OPTIONS", "POST", "OPTIONS", "POST"]);
  console.log(
    "Verified cross-origin preset, real CORS preflights and exactly one POST for a live field edit",
  );
  await app.close();
  await work.getByText("目标标签页已关闭或无法访问").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Editor, match picker, preset, bookmarks, independent history, workbench and temporary override restoration passed",
  );
} finally {
  await ctx?.close();
  server.close();
  other.close();
  await rm(temp, { recursive: true, force: true });
}
