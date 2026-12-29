import { chromium } from "playwright";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (!process.env.PREVIOUS_DIST)
  throw new Error("Specify PREVIOUS_DIST as the unpacked previous release directory");
const temp = await mkdtemp(join(tmpdir(), "mock-upgrade-"));
const extension = join(temp, "extension");
const profile = join(temp, "profile");

async function runVersion(path, check) {
  await mkdir(extension, { recursive: true });
  await cp(path, extension, { recursive: true });
  const manifest = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
  console.log("Loading extension " + manifest.version);
  const ctx = await chromium.launchPersistentContext(profile, {
    locale: "zh-CN",
    channel: "chromium",
    headless: !process.env.UPGRADE_HEADED,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--load-extension=" + extension],
  });
  try {
    const ours = (worker) => worker.url().endsWith("/" + manifest.background.service_worker);
    const worker =
      ctx.serviceWorkers().find(ours) ??
      (await ctx.waitForEvent("serviceworker", { predicate: ours, timeout: 10000 }));
    console.log("Background online", worker.url());
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab)
        await chrome.storage.session.set({
          sidePanelTargetsV1: { [tab.windowId]: { tabId: tab.id, capturedAt: Date.now() } },
        });
    });
    let panel = await ctx.newPage();
    await panel.goto(new URL("sidepanel.html", worker.url()).href, { timeout: 6000 });
    // A user who loaded an unpacked extension already has developer mode on.
    // The command-line test installation otherwise starts with this off.
    const managePage = await ctx.newPage();
    await managePage.goto("chrome://extensions/");
    const dev = managePage.locator("extensions-toolbar #devMode");
    await dev.waitFor({ timeout: 5000 });
    if ((await dev.getAttribute("aria-pressed")) !== "true" && !(await dev.evaluate((el) => el.checked)))
      await dev.click();
    await managePage.close();
    const version = await panel.evaluate(() => chrome.runtime.getManifest().version);
    assert.equal(version, manifest.version);
    if (path === resolve("dist")) {
      const state = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "GET_RULES" }));
      if (state.buildVersion !== version) {
        console.log("Stale worker detected. Checking the user-visible reload action.");
        const address = panel.url();
        await panel
          .getByRole("button", { name: "重新加载插件", exact: true })
          .click({ timeout: 5000, noWaitAfter: true });
        // Unpacked extension reloads can reuse the worker target. Check the
        // actual response protocol on a newly opened page, not a target event.
        let lastError;
        for (let attempt = 0; attempt < 20; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          panel = await ctx.newPage();
          try {
            await panel.goto(address, { timeout: 1500 });
            const result = await panel.evaluate(() =>
              Promise.race([
                chrome.runtime.sendMessage({ type: "GET_RULES" }),
                new Promise((resolve) => setTimeout(() => resolve(null), 800)),
              ]),
            );
            if (result?.buildVersion === version) {
              lastError = undefined;
              break;
            }
            lastError = new Error("Unexpected worker version " + result?.buildVersion);
          } catch (cause) {
            lastError = cause;
          }
          await panel.close();
        }
        if (lastError) {
          const manage = await ctx.newPage();
          await manage.goto("chrome://extensions/");
          console.log(
            await manage
              .locator("extensions-item")
              .evaluateAll((items) =>
                items.map((item) => [
                  item.id,
                  item.shadowRoot?.querySelector("#name")?.textContent,
                  item.shadowRoot?.querySelector("#enableToggle")?.checked,
                ]),
              ),
          );
          throw lastError;
        }
      }
      const checked = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "GET_RULES" }));
      assert.equal(checked.buildVersion, version);
    }
    const send = async (type, fields = {}) => {
      const result = await panel.evaluate((msg) => chrome.runtime.sendMessage(msg), { type, ...fields });
      assert.ok(result.ok, result.error);
      return result.ruleState;
    };
    return await check(send, version);
  } finally {
    await ctx.close();
  }
}

try {
  const origin = "https://example.test";
  const previous = await runVersion(resolve(process.env.PREVIOUS_DIST), async (send, version) => {
    const initial = await send("GET_RULES");
    assert.equal(initial.rules.length, 0);
    const response = {
      body: '{"id":9007199254740993}',
      bodySource: "captured",
      bodyType: "json",
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
    };
    const rule = {
      id: "orders",
      name: "订单",
      enabled: true,
      pageOrigin: origin,
      createdAt: 3,
      updatedAt: 3,
      match: {
        method: "POST",
        url: origin + "/orders",
        type: "exact",
        originMode: "exact",
        queryMode: "exact",
        bodyFields: { "/operationName": "ListOrders" },
      },
      response,
      variants: [{ id: "empty", name: "空列表", response: { ...response, body: "[]" } }],
      source: { requestId: null, requestUrl: null },
    };
    const first = await send("SAVE_RULE", { expectedRevision: initial.revision, rule });
    const scenario = {
      id: "scene",
      name: "无订单",
      pageOrigin: origin,
      strict: true,
      updatedAt: 5,
      selections: [{ ruleId: rule.id, variantId: "empty" }],
    };
    const state = await send("SAVE_SCENARIO", { expectedRevision: first.revision, scenario });
    return { version, state };
  });
  // Reopen the same test profile with an updated unpacked extension at the same path.
  await rm(extension, { recursive: true });
  const saved = await runVersion(resolve("dist"), async (send, version) => {
    const restored = await send("GET_RULES");
    assert.deepEqual(restored, previous.state);
    const rule = restored.rules[0];
    const updated = await send("SAVE_RULE", {
      rule: {
        ...rule,
        response: { ...rule.response, edits: [{ op: "add", path: "/state", value: '"ok"' }] },
      },
      expectedRevision: restored.revision,
    });
    assert.equal(updated.rules[0].response.edits?.[0]?.path, "/state");
    assert.deepEqual(updated.scenarios, previous.state.scenarios);
    console.log(
      "Upgraded " +
        previous.version +
        " to " +
        version +
        " in place, preserving rules, versions, variants and scenes",
    );
    return updated;
  });
  await runVersion(resolve("dist"), async (send) => {
    assert.deepEqual(await send("GET_RULES"), saved);
    console.log("Verified the edited rule after a second restart");
  });
} finally {
  await rm(temp, { recursive: true, force: true });
}
