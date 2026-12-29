import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { ActionPopupController } from "./cdp-popup.mjs";

const workspacePath = resolve(import.meta.dirname, "..");
const extensionPath = join(workspacePath, "dist");
const screenshotDirectory = resolve(workspacePath, "artifacts", "verification");
const dashboardScreenshotPath = join(screenshotDirectory, "api-mock-refactor-side-panel.png");
const editorScreenshotPath = join(screenshotDirectory, "api-mock-refactor-codemirror.png");
const detailsScreenshotPath = join(screenshotDirectory, "api-mock-refactor-request-details.png");
const execFileAsync = promisify(execFile);

if (!existsSync(join(extensionPath, "manifest.json"))) {
  throw new Error("dist/manifest.json is missing. Run npm run build first.");
}

const userDataDirectory = await mkdtemp(join(tmpdir(), "api-mock-extension-"));
const testServer = createApiTestServer();
const serverOrigin = await listen(testServer);
const alternateOrigin = serverOrigin.replace("127.0.0.1", "localhost");
let context;
let loopbackPanel;
let launcher;

try {
  const testPath = process.env.MOCK_LOOPBACK_TEST ? join(userDataDirectory, "test-extension") : extensionPath;
  if (testPath !== extensionPath) {
    console.log("Testing an isolated loopback-only manifest. Native activeTab shortcut is not exercised.");
    if (process.env.MOCK_LOOPBACK_TEST === "panel")
      console.log("Opening the native Chrome Side Panel from a test-only extension button.");
    await cp(extensionPath, testPath, { recursive: true });
    const manifest = JSON.parse(await readFile(join(testPath, "manifest.json"), "utf8"));
    manifest.host_permissions = ["http://127.0.0.1/*", "http://localhost/*"];
    await writeFile(join(testPath, "manifest.json"), JSON.stringify(manifest));
    if (process.env.MOCK_LOOPBACK_TEST === "panel") {
      await writeFile(
        join(testPath, "launcher.html"),
        '<button>Open panel</button><script src="launcher.js"></script>',
      );
      await writeFile(
        join(testPath, "launcher.js"),
        `
        document.querySelector("button").onclick = async () => {
          try {
            await chrome.sidePanel.open({ windowId: Number(new URLSearchParams(location.search).get("windowId")) });
            document.body.dataset.result = "opened";
          } catch (error) { document.body.dataset.result = error.message; }
        };
      `,
      );
    }
  }
  context = await chromium.launchPersistentContext(userDataDirectory, {
    locale: "zh-CN",
    headless: false,
    viewport: { width: 1000, height: 760 },
    args: [
      `--disable-extensions-except=${testPath}`,
      `--load-extension=${testPath}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });

  const worker = await getExtensionWorker(context);
  worker.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("browser is shutting down"))
      console.log("Worker error:", message.text());
  });
  const extensionWorkerUrl = new URL(worker.url());
  const extensionOrigin = `${extensionWorkerUrl.protocol}//${extensionWorkerUrl.host}`;
  const browserSession = await context.browser().newBrowserCDPSession();
  const panelController = new ActionPopupController(browserSession, extensionOrigin);
  const appPage = await context.newPage();
  const pageErrors = [];
  appPage.on("pageerror", (error) => pageErrors.push(error.message));
  await appPage.goto(serverOrigin, { waitUntil: "domcontentloaded" });
  const targetTabId = await getTabId(worker, appPage);
  const [actionCommand] = await worker.evaluate(() => chrome.commands.getAll());
  if (actionCommand?.shortcut !== (process.platform === "darwin" ? "⇧⌘Y" : "Ctrl+Shift+Y")) {
    throw new Error(`Extension action shortcut was not registered: ${JSON.stringify(actionCommand)}`);
  }

  await appPage.evaluate(() => fetch("/api/ignored-before-enable"));
  await appPage.waitForTimeout(150);
  if ((await getStoredRequestCount(worker, targetTabId)) !== 0) {
    throw new Error("Recording should default to off.");
  }

  let panel = await openPanel(appPage, panelController, worker, targetTabId);
  await panel.waitForText(new URL(serverOrigin).host);
  await panel.waitForText("接口记录已关闭");
  await panel.click('[aria-label="开始记录当前标签页"]');
  await panel.waitForText("记录中");

  await appPage.evaluate(async () => {
    await Promise.all([
      fetch("/api/user/info?case=1"),
      fetch("/api/user/info?case=2"),
      fetch("/api/login", {
        method: "POST",
        headers: {
          Authorization: "Bearer should-not-be-stored",
          "Content-Type": "application/json",
          "X-API-Key": "secret-key",
        },
        body: "{}",
      }),
      fetch("/api/concurrent"),
      fetch("/api/concurrent"),
    ]);
  });
  await waitForStoredRequests(worker, targetTabId, 4, true);
  await verifyCapturedRequestIntegrity(worker, targetTabId);

  await panel.waitForText("/api/user/info?case=1");
  await panel.clickInRow(".request-row", "/api/user/info?case=1", ".primary-button");
  await panel.waitForText("Mock Editor");
  await panel.waitFor('document.querySelector(".cm-content")?.textContent?.includes("Ada") === true');
  const unsavedCount = (await getStoredRuleState(worker)).rules.length;
  if (unsavedCount !== 0) throw new Error("A new draft was persisted before Save.");

  await panel.clickButtonByText("搜索");
  await panel.waitFor('document.querySelector(".cm-search") !== null');
  await panel.fill('.cm-search input[name="search"]', "Ada");
  await panel.fill('.cm-search input[name="replace"]', "Grace");
  await panel.click('.cm-search button[name="next"]');
  await panel.click('.cm-search button[name="replace"]');
  await panel.waitFor('document.querySelector(".cm-content")?.textContent?.includes("Grace") === true');
  await panel.fill(".status-field input", "202");
  await appPage.waitForTimeout(500);
  await mkdir(screenshotDirectory, { recursive: true });
  await writeFile(editorScreenshotPath, await panel.screenshotBase64(), "base64");
  await panel.reload();
  await panel.waitForText("Mock Editor");
  await panel.waitFor('document.querySelector(".cm-content")?.textContent?.includes("Grace") === true');
  if ((await panel.inputValue(".status-field input")) !== "202") {
    throw new Error("Editor draft status was not restored after reloading the Side Panel.");
  }
  await panel.clickButtonByText("应用到当前 Tab");
  await panel.waitForText("已应用到当前 Tab，等待请求命中");
  await panel.click('[aria-label="返回"]');
  await panel.click('[role="tab"]:nth-child(2)');
  await panel.waitForText("Query 精确");
  await panel.waitFor("document.querySelector('[aria-label=\"禁用规则\"]') !== null");
  await panel.waitForText("Mock 中");

  const exactMock = await appPage.evaluate(async () => {
    const response = await fetch("/api/user/info?case=1");
    return { status: response.status, body: await response.json() };
  });
  if (exactMock.status !== 202 || exactMock.body?.name !== "Grace") {
    throw new Error(`Exact request was not fulfilled by Mock: ${JSON.stringify(exactMock)}`);
  }
  const queryVariant = await appPage.evaluate(async () => {
    const response = await fetch("/api/user/info?case=2");
    return { status: response.status, body: await response.json() };
  });
  if (queryVariant.status !== 200 || queryVariant.body?.name !== "Ada") {
    throw new Error(`Exact Query rule leaked to another query: ${JSON.stringify(queryVariant)}`);
  }
  await verifyLiveResponseWasPreserved(worker, targetTabId);

  await appPage.reload({ waitUntil: "domcontentloaded" });
  const inlineReloadResult = await appPage.evaluate(() => window.loadMockResult);
  if (inlineReloadResult?.status !== 202 || inlineReloadResult?.body?.name !== "Grace") {
    throw new Error(
      `Page-load request escaped Mock during same-Origin reload: ${JSON.stringify(inlineReloadResult)}`,
    );
  }
  await panel.waitFor("document.querySelector('[aria-label=\"停止记录当前标签页\"]') !== null");
  await panel.waitFor("document.querySelector('[aria-label=\"停止当前标签页 Mock\"]') !== null");
  await panel.click('[role="tab"]:first-child');
  await panel.waitForText("MOCK");
  await panel.waitFor('document.querySelectorAll(".request-row").length === 1');
  await writeFile(dashboardScreenshotPath, await panel.screenshotBase64(), "base64");

  await panel.clickInRow(".request-row", "/api/user/info?case=1", ".request-address-button");
  await panel.waitForText("LIVE Response");
  await panel.waitForText("MOCK Response");
  await panel.waitForText("编辑 Mock");
  await writeFile(detailsScreenshotPath, await panel.screenshotBase64(), "base64");
  await panel.click('[aria-label="返回请求列表"]');

  // Cross-origin APIs remain visible and one click saves + starts Mock.
  await panel.click('[aria-label="停止当前标签页 Mock"]');
  await appPage.evaluate((origin) => fetch(`${origin}/api/user/info?case=cross`), alternateOrigin);
  await waitForStoredRequests(worker, targetTabId, 2, false);
  await panel.waitForText("/api/user/info?case=cross");
  await panel.clickInRow(".request-row", "/api/user/info?case=cross", ".primary-button");
  await panel.waitForText("Mock Editor");
  await panel.fill(".status-field input", "209");
  await panel.clickButtonByText("应用到当前 Tab");
  await panel.waitForText("已应用到当前 Tab，等待请求命中");
  const crossMock = await appPage.evaluate(async (origin) => {
    const response = await fetch(`${origin}/api/user/info?case=cross`);
    return { status: response.status, body: await response.json() };
  }, alternateOrigin);
  if (crossMock.status !== 209 || crossMock.body.name !== "Ada") {
    const debugRules = await getStoredRuleState(worker);
    const debugRuntime = await panel.evaluate(
      `chrome.runtime.sendMessage({type:"GET_MOCK_STATE",tabId:${targetTabId}})`,
    );
    const debugDiagnostics = await panel.evaluate(
      `chrome.runtime.sendMessage({type:"GET_RUNTIME_DIAGNOSTICS",tabId:${targetTabId}})`,
    );
    throw new Error(
      `Cross-origin one-click apply failed: ${JSON.stringify({ crossMock, debugRules, debugRuntime, debugDiagnostics })}`,
    );
  }
  await panel.evaluate("[...document.querySelectorAll('details')].forEach(node => node.open = true)");
  await panel.waitForText("/status");
  await panel.fill('[aria-label="试匹配 URL"]', `${alternateOrigin}/api/user/info?case=wrong`);
  await panel.waitFor(
    "document.querySelector('.check-fail strong')?.textContent?.includes('Query') === true",
  );
  await writeFile(
    join(screenshotDirectory, "api-mock-refactor-diff.png"),
    await panel.screenshotBase64(),
    "base64",
  );
  await panel.click('[aria-label="返回"]');

  // Scenario snapshots are independent across Tabs, including POST matching.
  let ruleState = await getStoredRuleState(worker);
  const scenarioRule = {
    ...ruleState.rules[0],
    id: "scenario-post",
    name: "POST scenario",
    enabled: false,
    match: {
      method: "POST",
      url: `${serverOrigin}/api/scenario`,
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
      bodyFields: { "/operationName": "GetUser" },
    },
    response: {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: '{"scene":"normal"}',
      bodyType: "json",
      bodySource: "manual",
    },
    variants: [
      {
        id: "empty",
        name: "空数据",
        response: {
          statusCode: 200,
          headers: { "Content-Type": "application/json" },
          body: '{"scene":"empty"}',
          bodyType: "json",
          bodySource: "manual",
          delayMs: 80,
        },
      },
    ],
    source: { requestUrl: null, requestId: null },
    sequence: [],
    activeVariantId: "default",
  };
  ruleState = (
    await command(panel, { type: "SAVE_RULE", rule: scenarioRule, expectedRevision: ruleState.revision })
  ).ruleState;
  for (const [id, variantId] of [
    ["normal-scene", "default"],
    ["empty-scene", "empty"],
  ]) {
    ruleState = (
      await command(panel, {
        type: "SAVE_SCENARIO",
        expectedRevision: ruleState.revision,
        scenario: {
          id,
          name: id === "normal-scene" ? "正常数据" : "空数据",
          pageOrigin: serverOrigin,
          selections: [{ ruleId: scenarioRule.id, variantId }],
          strict: false,
          updatedAt: Date.now(),
        },
      })
    ).ruleState;
  }
  await panel.click('[role="tab"]:nth-child(4)');
  await panel.waitForText("正常数据");
  await panel.clickInRow(".scenario-card", "正常数据", ".primary-button");
  await panel.waitForText("已应用场景「正常数据」");
  const secondPage = await context.newPage();
  await secondPage.goto(serverOrigin, { waitUntil: "domcontentloaded" });
  const secondTabId = await getTabId(worker, secondPage);
  await pressExtensionShortcut(secondPage, worker, secondTabId);
  panel = await panelController.open();
  try {
    await panel.waitFor(`document.querySelector('[aria-label="运行当前标签页 Mock"]') !== null`);
  } catch (cause) {
    console.log(
      JSON.stringify({
        secondTabId,
        text: await panel.evaluate("document.body.innerText"),
        actual: await command(panel, { type: "GET_MOCK_STATE", tabId: secondTabId }),
        binding: await worker.evaluate(async () => chrome.storage.session.get("sidePanelTargetsV1")),
        window: await panel.evaluate("chrome.windows.getCurrent()"),
      }),
    );
    throw cause;
  }
  await command(panel, {
    type: "APPLY_SCENARIO",
    scenarioId: "empty-scene",
    tabId: secondTabId,
    expectedOrigin: serverOrigin,
  });
  const fetchScenario = async (page, operation = "GetUser") =>
    page.evaluate(async (operationName) => {
      const response = await fetch("/api/scenario", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operationName }),
      });
      return response.json();
    }, operation);
  const [normal, empty, unmatched] = await Promise.all([
    fetchScenario(appPage),
    fetchScenario(secondPage),
    fetchScenario(appPage, "OtherOperation"),
  ]);
  if (normal.scene !== "normal" || empty.scene !== "empty" || unmatched.ignored !== true)
    throw new Error(`Tab scenario or POST isolation failed: ${JSON.stringify({ normal, empty, unmatched })}`);
  await pressExtensionShortcut(appPage, worker, targetTabId);
  panel = await panelController.open();
  try {
    await panel.waitForText("运行中 · 正常数据");
  } catch (cause) {
    console.log(
      JSON.stringify({
        text: await panel.evaluate("document.body.innerText"),
        actual: await command(panel, { type: "GET_MOCK_STATE", tabId: targetTabId }),
        binding: await worker.evaluate(async () => chrome.storage.session.get("sidePanelTargetsV1")),
      }),
    );
    throw cause;
  }
  await panel.click('[role="tab"]:nth-child(4)');
  await panel.clickInRow(".scenario-card", "空数据", ".primary-button");
  await panel.waitForText("已应用场景「空数据」");
  if ((await fetchScenario(appPage)).scene !== "empty") throw new Error("Scene switch did not take effect");
  await writeFile(
    join(screenshotDirectory, "api-mock-refactor-scenarios.png"),
    await panel.screenshotBase64(),
    "base64",
  );
  await secondPage.close();
  // Saving must not modify the installed snapshot; re-apply updates it.
  const editedScenarioRule = { ...ruleState.rules.find((rule) => rule.id === "scenario-post") };
  editedScenarioRule.variants[0].response.body = '{"scene":"edited"}';
  ruleState = (
    await command(panel, {
      type: "SAVE_RULE",
      rule: editedScenarioRule,
      expectedRevision: ruleState.revision,
    })
  ).ruleState;
  if ((await fetchScenario(appPage)).scene !== "empty")
    throw new Error("Save unexpectedly changed a running scene");
  await command(panel, {
    type: "APPLY_SCENARIO",
    scenarioId: "empty-scene",
    tabId: targetTabId,
    expectedOrigin: serverOrigin,
  });
  if ((await fetchScenario(appPage)).scene !== "edited")
    throw new Error("Reapply did not load saved scene changes");
  // Reload must retain the Tab snapshot independently of global enabled flags.
  await appPage.reload({ waitUntil: "domcontentloaded" });
  if ((await fetchScenario(appPage)).scene !== "edited") throw new Error("Scene snapshot was lost on reload");

  // Exercise variant editing through the actual editor, preserving the default.
  await panel.click('[role="tab"]:nth-child(2)');
  await panel.clickInRow(".rule-row", "/api/scenario", '[aria-label="编辑规则"]');
  await panel.waitForText("Mock Editor");
  await panel.clickButtonByText("添加变体");
  await panel.waitForText("变体名称");
  await panel.fill(".action-dialog input", "编辑器变体");
  await panel.clickButtonByText("创建变体");
  await panel.fill(".status-field input", "418");
  await panel.clickButtonByText("应用到当前 Tab");
  await panel.waitForText("已应用到当前 Tab，等待请求命中");
  const variantStatus = await appPage.evaluate(
    async () =>
      (
        await fetch("/api/scenario", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: '{"operationName":"GetUser"}',
        })
      ).status,
  );
  const variantState = await getStoredRuleState(worker);
  const variantRule = variantState.rules.find((rule) => rule.id === "scenario-post");
  if (
    variantStatus !== 418 ||
    variantRule.response.statusCode !== 200 ||
    variantRule.variants.find((variant) => variant.name === "编辑器变体")?.response.statusCode !== 418
  ) {
    throw new Error("Editing a variant did not preserve the default response");
  }
  await panel.click('[aria-label="返回"]');
  const imported = await command(panel, {
    type: "IMPORT_BUNDLE",
    expectedRevision: variantState.revision,
    bundle: { format: "api-mock-bundle-v1", rules: [variantRule], scenarios: variantState.scenarios },
  });
  if (
    imported.ruleState.rules.length !== variantState.rules.length + 1 ||
    imported.ruleState.rules.at(-1).enabled
  )
    throw new Error("Bundle import was not isolated and disabled");

  await appPage.goto(`${alternateOrigin}/next-page`, { waitUntil: "domcontentloaded" });
  await panel.waitForText("记录和 Mock 已自动停止");
  await panel.waitFor("document.querySelector('[aria-label=\"开始记录当前标签页\"]') !== null");
  await panel.waitFor("document.querySelector('[aria-label=\"运行当前标签页 Mock\"]') !== null");

  await pressExtensionShortcut(appPage, worker, targetTabId);
  await panel.waitForText(new URL(alternateOrigin).host);
  await panel.click('[aria-label="开始记录当前标签页"]');
  try {
    await panel.waitForText("记录中");
  } catch (cause) {
    console.log(
      JSON.stringify({
        finalText: await panel.evaluate("document.body.innerText"),
        capture: await command(panel, { type: "GET_CAPTURE_STATE", tabId: targetTabId }),
        diagnostics: await command(panel, { type: "GET_RUNTIME_DIAGNOSTICS", tabId: targetTabId }),
      }),
    );
    throw cause;
  }
  await panel.click('[aria-label="运行当前标签页 Mock"]');
  const wrongPageResult = await appPage.evaluate(async (origin) => {
    const response = await fetch(`${origin}/api/user/info?case=1`);
    return { status: response.status, body: await response.json() };
  }, serverOrigin);
  if (wrongPageResult.status !== 200 || wrongPageResult.body.name !== "Ada") {
    throw new Error(`Page-scoped rule leaked to another page: ${JSON.stringify(wrongPageResult)}`);
  }
  await panel.click('[aria-label="停止当前标签页 Mock"]');
  await panel.click('[aria-label="停止记录当前标签页"]');
  await panel.waitFor("document.querySelector('[aria-label=\"开始记录当前标签页\"]') !== null");

  // A stopped Tab must discard its previous page snapshot on cross-origin navigation.
  await appPage.goto(`${serverOrigin}/after-stopped-navigation`, { waitUntil: "domcontentloaded" });
  await panel.waitFor(
    `chrome.storage.session.get("tabScenario:${targetTabId}").then(value => value["tabScenario:${targetTabId}"] === undefined)`,
  );
  await pressExtensionShortcut(appPage, worker, targetTabId);
  panel = await panelController.open();
  await panel.click('[aria-label="运行当前标签页 Mock"]');
  await panel.waitForText("Mock 中");
  const restarted = await appPage.evaluate(async () => {
    const response = await fetch("/api/user/info?case=1");
    return { status: response.status, body: await response.json() };
  });
  if (restarted.status !== 202 || restarted.body.name !== "Grace") {
    throw new Error(`Stopped navigation retained a stale scene: ${JSON.stringify(restarted)}`);
  }
  await panel.click('[aria-label="停止当前标签页 Mock"]');

  // Real-worker lifecycle interleaving: block navigation persistence, then
  // submit a new page's scene and verify it cannot overtake cleanup.
  let raceState = await getStoredRuleState(worker);
  const raceRule = {
    ...raceState.rules[0],
    id: "race-new-rule",
    name: "Race new page",
    enabled: false,
    pageOrigin: alternateOrigin,
    match: {
      method: "GET",
      url: `${serverOrigin}/api/lifecycle-race`,
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    },
    response: {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: '{"race":"new"}',
      bodyType: "json",
      bodySource: "manual",
    },
    variants: [],
    activeVariantId: "default",
    sequence: [],
    source: { requestUrl: null, requestId: null },
  };
  raceState = (
    await command(panel, { type: "SAVE_RULE", rule: raceRule, expectedRevision: raceState.revision })
  ).ruleState;
  await command(panel, {
    type: "SAVE_SCENARIO",
    expectedRevision: raceState.revision,
    scenario: {
      id: "race-new-scene",
      name: "Race new page",
      pageOrigin: alternateOrigin,
      selections: [{ ruleId: raceRule.id, variantId: "default" }],
      strict: true,
      updatedAt: Date.now(),
    },
  });
  await command(panel, { type: "SET_MOCK_STATE", tabId: targetTabId, enabled: true });
  const previousReference = await worker.evaluate(
    async (tabId) => (await chrome.storage.session.get(`tabScenario:${tabId}`))[`tabScenario:${tabId}`],
    targetTabId,
  );
  await worker.evaluate((tabId) => {
    const original = chrome.storage.session.set.bind(chrome.storage.session);
    globalThis.__originalSessionSet = original;
    globalThis.__navigationBlocked = false;
    const gate = new Promise((resolve) => {
      globalThis.__releaseNavigation = resolve;
    });
    chrome.storage.session.set = async (value) => {
      if (
        value.tabRuntimePreferencesV1 &&
        !value.tabRuntimePreferencesV1.tabs[String(tabId)] &&
        !globalThis.__navigationBlocked
      ) {
        globalThis.__navigationBlocked = true;
        await gate;
      }
      return original(value);
    };
  }, targetTabId);
  try {
    await appPage.goto(`${alternateOrigin}/lifecycle-race`, { waitUntil: "domcontentloaded" });
    const deadline = Date.now() + 5000;
    while (!(await worker.evaluate(() => globalThis.__navigationBlocked))) {
      if (Date.now() > deadline) throw new Error("Navigation did not reach the persistence gate");
      await delay(50);
    }
    await pressExtensionShortcut(appPage, worker, targetTabId);
    panel = await panelController.open();
    let appliedEarly = false;
    const applying = command(panel, {
      type: "APPLY_SCENARIO",
      tabId: targetTabId,
      scenarioId: "race-new-scene",
      expectedOrigin: alternateOrigin,
    }).then((result) => {
      appliedEarly = true;
      return result;
    });
    await delay(200);
    const duringReference = await worker.evaluate(
      async (tabId) => (await chrome.storage.session.get(`tabScenario:${tabId}`))[`tabScenario:${tabId}`],
      targetTabId,
    );
    if (appliedEarly || duringReference !== previousReference)
      throw new Error("New scene overtook blocked navigation cleanup");
    await worker.evaluate(() => globalThis.__releaseNavigation());
    const result = await applying;
    if (!result.applied)
      throw new Error(`New scene failed after navigation cleanup: ${JSON.stringify(result)}`);
    const actual = await appPage.evaluate(
      async (origin) => (await fetch(`${origin}/api/lifecycle-race`)).json(),
      serverOrigin,
    );
    const runtime = await command(panel, { type: "GET_MOCK_STATE", tabId: targetTabId });
    if (
      actual.race !== "new" ||
      !runtime.mockState.connected ||
      runtime.mockState.scenarioId !== "race-new-scene"
    ) {
      throw new Error(`Late cleanup damaged the new scene: ${JSON.stringify({ actual, runtime })}`);
    }
    await writeFile(
      join(screenshotDirectory, "lifecycle-hardening.json"),
      JSON.stringify(
        {
          blockedApplyWaited: true,
          oldReferencePreservedUntilCleanup: true,
          newSceneConnected: true,
          actualResponse: actual,
        },
        null,
        2,
      ),
    );
  } finally {
    await worker
      .evaluate(() => {
        globalThis.__releaseNavigation?.();
        if (globalThis.__originalSessionSet) chrome.storage.session.set = globalThis.__originalSessionSet;
      })
      .catch(() => undefined);
  }
  // Inspect the actual interceptor, including immutable revisions and sequence cursors.
  const inspectRuntime = (url) =>
    command(panel, {
      type: "INSPECT_RUNTIME_MATCH",
      tabId: targetTabId,
      request: { method: "GET", url, headers: {} },
    });
  const beforeInspection = (await inspectRuntime(`${serverOrigin}/api/lifecycle-race`)).inspection;
  if (!beforeInspection.connected || !beforeInspection.rules[0]?.explanation.matched)
    throw new Error("Running scene was not inspectable");
  let runtimeState = await getStoredRuleState(worker);
  const installedRule = runtimeState.rules.find((rule) => rule.id === "race-new-rule");
  const nextRule = {
    ...installedRule,
    match: { ...installedRule.match, url: `${serverOrigin}/api/runtime-next` },
    variants: [
      { id: "first", name: "First", response: { ...installedRule.response, body: '{"step":"first"}' } },
    ],
    sequence: ["first", "default"],
  };
  runtimeState = (
    await command(panel, { type: "SAVE_RULE", rule: nextRule, expectedRevision: runtimeState.revision })
  ).ruleState;
  const stillOld = (await inspectRuntime(`${serverOrigin}/api/lifecycle-race`)).inspection;
  if (
    stillOld.snapshotId !== beforeInspection.snapshotId ||
    !stillOld.rules[0]?.explanation.matched ||
    stillOld.rules[0].revision !== beforeInspection.rules[0].revision
  ) {
    throw new Error("Saving changed the inspected running snapshot");
  }
  const rulesBeforeCopy = runtimeState.rules.length;
  runtimeState = (
    await command(panel, {
      type: "DUPLICATE_SCENARIO",
      scenarioId: "race-new-scene",
      expectedRevision: runtimeState.revision,
    })
  ).ruleState;
  const sceneCopy = runtimeState.scenarios.find((scene) => scene.name === "Race new page 副本");
  if (
    !sceneCopy ||
    sceneCopy.id === "race-new-scene" ||
    runtimeState.rules.length !== rulesBeforeCopy ||
    sceneCopy.selections[0].ruleId !== nextRule.id
  )
    throw new Error("Scene duplication did not preserve dependencies");
  await command(panel, {
    type: "APPLY_SCENARIO",
    tabId: targetTabId,
    scenarioId: "race-new-scene",
    expectedOrigin: alternateOrigin,
  });
  for (let index = 0; index < 3; index++) {
    const result = (await inspectRuntime(`${serverOrigin}/api/runtime-next`)).inspection;
    if (
      result.snapshotId === beforeInspection.snapshotId ||
      !result.rules[0]?.explanation.matched ||
      result.rules[0]?.variantId !== "first"
    )
      throw new Error("Runtime inspection consumed a sequence step or used old rules");
  }
  const firstResponse = await appPage.evaluate(
    async (origin) => (await fetch(`${origin}/api/runtime-next`)).json(),
    serverOrigin,
  );
  if (firstResponse.step !== "first") throw new Error("Inspection changed the first real response");
  const nextInspection = (await inspectRuntime(`${serverOrigin}/api/runtime-next`)).inspection;
  if (nextInspection.rules[0]?.variantId !== "default")
    throw new Error("Inspection did not reflect the next real sequence step");
  await command(panel, { type: "SET_MOCK_STATE", tabId: targetTabId, enabled: false });
  const stoppedInspection = (await inspectRuntime(`${serverOrigin}/api/runtime-next`)).inspection;
  if (
    stoppedInspection.connected ||
    stoppedInspection.rules.length !== 0 ||
    stoppedInspection.snapshotId !== null
  )
    throw new Error("Stopped runtime still claims active rules");
  const stoppedState = (await command(panel, { type: "GET_MOCK_STATE", tabId: targetTabId })).mockState;
  if (!stoppedState.hasSnapshot || Object.keys(stoppedState.loadedRules).length !== 0)
    throw new Error("Stopped runtime lost recovery metadata");
  await command(panel, { type: "SET_MOCK_STATE", tabId: targetTabId, enabled: true });
  const restoredInspection = (await inspectRuntime(`${serverOrigin}/api/runtime-next`)).inspection;
  if (restoredInspection.rules[0]?.variantId !== "first")
    throw new Error("Restoring scene did not reset sequence");
  await writeFile(
    join(screenshotDirectory, "runtime-workspace-extension.json"),
    JSON.stringify(
      {
        actualInterceptorInspection: true,
        savedRevisionIsolation: true,
        sceneCopy: true,
        inspectionDoesNotConsumeSequence: true,
        firstResponse,
        stoppedRulesEmpty: true,
        restoredSequence: true,
      },
      null,
      2,
    ),
  );
  await command(panel, { type: "SET_MOCK_STATE", tabId: targetTabId, enabled: false });

  if (pageErrors.length > 0) throw new Error(`Page errors: ${pageErrors.join(" | ")}`);
  console.log(`Extension service worker: ${worker.url()}`);
  console.log(`Side Panel screenshot: ${dashboardScreenshotPath}`);
  console.log(`CodeMirror screenshot: ${editorScreenshotPath}`);
  console.log(`Request details screenshot: ${detailsScreenshotPath}`);
  console.log(
    "Side Panel binding, capture, drafts, one-click apply, cross-origin APIs, diff, query/body matching, per-Tab scenarios, immutable snapshots, reload recovery and navigation shutdown passed.",
  );
} finally {
  await context?.close();
  await close(testServer);
  if (dirname(userDataDirectory) === tmpdir()) {
    await rm(userDataDirectory, { recursive: true, force: true });
  }
}

async function openPanel(page, controller, worker, targetTabId) {
  await page.bringToFront();
  return controller.open(() => pressExtensionShortcut(page, worker, targetTabId));
}

async function pressExtensionShortcut(page, worker, targetTabId) {
  if (process.env.MOCK_LOOPBACK_TEST) {
    await page.bringToFront();
    await worker.evaluate(async (tabId) => {
      const { windowId } = await chrome.tabs.get(tabId);
      await chrome.storage.session.set({
        sidePanelTargetsV1: { [windowId]: { tabId, capturedAt: Date.now() } },
      });
      await chrome.runtime.sendMessage({ type: "ACTION_TARGET_CHANGED", tabId, windowId }).catch(() => {});
    }, targetTabId);
    if (process.env.MOCK_LOOPBACK_TEST === "panel") {
      const windowId = await worker.evaluate(async (id) => (await chrome.tabs.get(id)).windowId, targetTabId);
      launcher ??= await context.newPage();
      await launcher.goto(new URL("launcher.html?windowId=" + windowId, worker.url()).href);
      await launcher.bringToFront();
      await launcher.getByRole("button").click();
      await launcher.waitForFunction(() => document.body.dataset.result);
      const result = await launcher.evaluate(() => document.body.dataset.result);
      if (result !== "opened") throw new Error(result);
      await page.bringToFront();
      return;
    }
    if (!loopbackPanel) {
      loopbackPanel = await context.newPage();
      await loopbackPanel.setViewportSize({ width: 400, height: 850 });
      await loopbackPanel.goto(new URL("sidepanel.html", worker.url()).href);
    }
    await loopbackPanel.bringToFront();
    return;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.bringToFront();
    await page.mouse.click(30, 80);
    const clickedAfter = Date.now();
    await pressExtensionShortcutOnce(page, worker, targetTabId);
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const bound = await worker.evaluate(
        async ({ id, clickedAfter }) => {
          const { sidePanelTargetsV1 } = await chrome.storage.session.get("sidePanelTargetsV1");
          return Object.values(sidePanelTargetsV1 ?? {}).some(
            (target) => target.tabId === id && target.capturedAt >= clickedAfter,
          );
        },
        { id: targetTabId, clickedAfter },
      );
      if (bound) return;
      await delay(50);
    }
  }
  throw new Error(`Chrome action did not authorize the requested Tab ${targetTabId}`);
}

async function pressExtensionShortcutOnce(page, worker, targetTabId) {
  await page.bringToFront();
  await worker.evaluate(async (tabId) => {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }, targetTabId);
  await page.waitForTimeout(150);
  if (process.platform !== "win32") {
    if (process.platform === "linux") {
      // Chrome extension actions require a native shortcut to grant activeTab.
      // CI supplies Xvfb and a window manager; synthetic CDP keys do not grant it.
      await execFileAsync("xdotool", ["key", "--clearmodifiers", "ctrl+shift+y"]);
    } else await page.keyboard.press("Meta+Shift+Y");
    return;
  }
  const activation = await execFileAsync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$p = Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1; if ($null -eq $p) { exit 2 }; Write-Output ($p.Id.ToString() + '|' + $p.MainWindowTitle); $w = New-Object -ComObject WScript.Shell; if (-not $w.AppActivate($p.Id)) { exit 3 }; Start-Sleep -Milliseconds 100; $w.SendKeys('^+y')",
  ]);
  if (activation.stdout.trim().length === 0) {
    throw new Error("Could not activate the Chrome test window.");
  }
}

async function getExtensionWorker(context) {
  let workers = context.serviceWorkers();
  if (workers.length === 0) {
    await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => undefined);
    workers = context.serviceWorkers();
  }
  const worker = workers.find((candidate) => candidate.url().startsWith("chrome-extension://"));
  if (worker === undefined) throw new Error("Chrome did not register the extension service worker.");
  return worker;
}

async function getTabId(worker, page) {
  await page.bringToFront();
  const tabId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id ?? null;
  });
  if (!Number.isInteger(tabId) || tabId <= 0) {
    throw new Error(`Could not resolve the active Tab ID for ${page.url()}.`);
  }
  return tabId;
}

async function getStoredRuleState(worker) {
  return worker.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("api-mock-documents", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("documents", "readonly");
          const read = tx.objectStore("documents").get("rules");
          tx.oncomplete = () => {
            db.close();
            resolve(read.result ?? { rules: [], scenarios: [], revision: 0 });
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
}

async function command(panel, message) {
  const response = await panel.evaluate(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);
  if (!response.ok) throw new Error(response.error);
  return response;
}

async function getStoredRequests(worker, tabId) {
  return worker.evaluate(async (targetTabId) => {
    const key = `discoveredRequestStateV3:${targetTabId}`;
    const result = await chrome.storage.session.get(key);
    return result[key]?.requests ?? [];
  }, tabId);
}

async function getStoredRequestCount(worker, tabId) {
  return (await getStoredRequests(worker, tabId)).length;
}

async function waitForStoredRequests(worker, tabId, expectedCount, requireBodies) {
  const deadline = Date.now() + 10_000;
  let snapshot = [];
  while (Date.now() < deadline) {
    snapshot = await getStoredRequests(worker, tabId);
    const bodyCount = snapshot.filter(
      (request) => request.lastLiveResponse?.responseBody?.available === true,
    ).length;
    if (snapshot.length >= expectedCount && (!requireBodies || bodyCount >= expectedCount)) return;
    await delay(100);
  }
  const runtime = await worker.evaluate(async () => {
    const data = await chrome.storage.session.get(null);
    return Object.fromEntries(
      Object.entries(data).filter(
        ([key]) => key.includes("Runtime") || key.toLowerCase().includes("diagnostic"),
      ),
    );
  });
  throw new Error(
    `Timed out waiting for stored requests: ${JSON.stringify({ expectedCount, snapshot, runtime })}`,
  );
}

async function verifyCapturedRequestIntegrity(worker, tabId) {
  const requests = await getStoredRequests(worker, tabId);
  const concurrent = requests.find((request) => request.url.includes("/api/concurrent"));
  const login = requests.find((request) => request.url.includes("/api/login"));
  const body = concurrent?.lastLiveResponse?.responseBody?.available
    ? JSON.parse(concurrent.lastLiveResponse.responseBody.value)
    : null;
  const responseSequence =
    Object.entries(concurrent?.lastLiveResponse?.responseHeaders ?? {}).find(
      ([name]) => name.toLowerCase() === "x-sequence",
    )?.[1] ?? null;
  if (
    concurrent?.occurrenceCount !== 2 ||
    (body?.sequence !== 1 && body?.sequence !== 2) ||
    responseSequence !== String(body.sequence)
  )
    throw new Error(`Concurrent request correlation failed: ${JSON.stringify(concurrent)}`);
  const serializedHeaders = JSON.stringify(login?.requestHeaders ?? {}).toLowerCase();
  if (
    serializedHeaders.includes("should-not-be-stored") ||
    serializedHeaders.includes("secret-key") ||
    !serializedHeaders.includes("[redacted]")
  )
    throw new Error(`Sensitive headers were not redacted: ${serializedHeaders}`);
}

async function verifyLiveResponseWasPreserved(worker, tabId) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const requests = await getStoredRequests(worker, tabId);
    const request = requests.find((candidate) => candidate.url.endsWith("/api/user/info?case=1"));
    if (
      request?.lastLiveResponse?.responseBody?.available &&
      request?.lastMockResponse?.responseBody?.available
    ) {
      const live = JSON.parse(request.lastLiveResponse.responseBody.value);
      const mocked = JSON.parse(request.lastMockResponse.responseBody.value);
      if (live.name === "Ada" && mocked.name === "Grace") return;
    }
    await delay(100);
  }
  throw new Error("LIVE and MOCK response snapshots were not preserved independently.");
}

function createApiTestServer() {
  let concurrentRequestCount = 0;
  return createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const corsHeaders = { "Access-Control-Allow-Origin": "*" };
    if (pathname === "/api/user/info") {
      response.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
      response.end(JSON.stringify({ id: 7, name: "Ada" }));
      return;
    }
    if (pathname === "/api/login") {
      response.writeHead(201, { ...corsHeaders, "Content-Type": "application/json" });
      response.end(JSON.stringify({ token: "test-token" }));
      return;
    }
    if (pathname === "/api/concurrent") {
      concurrentRequestCount += 1;
      const sequence = concurrentRequestCount;
      setTimeout(
        () => {
          response.writeHead(200, {
            ...corsHeaders,
            "Content-Type": "application/json",
            "X-Sequence": String(sequence),
          });
          response.end(JSON.stringify({ sequence }));
        },
        sequence % 2 === 1 ? 80 : 5,
      );
      return;
    }
    if (pathname.startsWith("/api/")) {
      response.writeHead(200, { ...corsHeaders, "Content-Type": "application/json" });
      response.end(JSON.stringify({ ignored: true }));
      return;
    }

    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html><body>
      <main>API discovery test page</main>
      <script>
        window.loadMockResult = fetch("/api/user/info?case=1").then(async (response) => ({
          status: response.status,
          body: await response.json(),
        }));
      </script>
    </body></html>`);
  });
}

async function listen(server) {
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("Failed to read server address.");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server) {
  if (!server.listening) return;
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error === undefined ? resolveClose() : rejectClose(error)));
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
