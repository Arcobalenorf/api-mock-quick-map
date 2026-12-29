import { createServer } from "vite";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
let browser;
try {
  await server.listen();
  const state = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key) => ({ [key]: state[key] }),
        set: async (value) => Object.assign(state, structuredClone(value)),
      },
    },
  };
  const { MockRuleRepository } = await server.ssrLoadModule("/src/storage/rule-repository.ts");
  const repository = new MockRuleRepository();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ locale: "zh-CN", acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("importBundleForTest", (bundle, revision) =>
    repository.importBundle(bundle, revision),
  );
  await page.goto(server.resolvedUrls.local[0] + "scripts/fixtures/review-fixes.html");
  const editor = page.locator("#editor");
  await editor.locator(".headers-editor summary").click();
  const add = editor.getByRole("button", { name: "添加 Header" });
  await add.click();
  await add.click();
  const rows = editor.locator(".header-row");
  await rows.first().locator("input").last().fill("keep this value");
  await rows.first().locator("input").first().fill("");
  await rows.last().locator("input").first().fill("");
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.first().locator("input").last().inputValue(), "keep this value");
  assert.equal(await rows.last().locator("input").first().inputValue(), "X-Mock-Header-2");
  await editor.getByRole("button", { name: "重置", exact: true }).click();
  assert.equal(await rows.count(), 0);
  await editor.getByText("更多匹配条件", { exact: true }).click();
  const body = editor.getByLabel("JSON Body 条件");
  const headers = editor.getByLabel("Request Headers 条件");
  await body.fill('{"/id":2}');
  await headers.fill('{"X-Mode":"two"}');
  await editor.getByRole("button", { name: "重置", exact: true }).click();
  assert.deepEqual(JSON.parse(await body.inputValue()), { "/id": 1 });
  assert.deepEqual(JSON.parse(await headers.inputValue()), { "X-Mode": "one" });
  await body.fill("{");
  await headers.fill("{");
  assert.equal(await body.evaluate((node) => node.validity.valid), false);
  await editor.getByRole("button", { name: "重置", exact: true }).click();
  assert.equal(await body.evaluate((node) => node.validity.valid), true);
  assert.equal(await headers.evaluate((node) => node.validity.valid), true);
  assert.equal(await editor.getByText("请修正 JSON 后再保存", { exact: true }).count(), 0);
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => window.savedRule !== undefined);
  assert.deepEqual(await page.evaluate(() => window.savedRule.match.bodyFields), { "/id": 1 });
  assert.deepEqual(await page.evaluate(() => window.savedRule.match.headers), { "X-Mode": "one" });
  await page.locator("#requests").getByRole("button", { name: "编辑 Mock", exact: true }).click();
  assert.equal(await page.evaluate(() => window.editedRuleId), "GetOrder");

  const scenarios = page.locator("#scenarios");
  const downloading = page.waitForEvent("download");
  await scenarios.getByRole("button", { name: "导出规则与场景", exact: true }).click();
  const path = await (await downloading).path();
  const bytes = (await stat(path)).size;
  assert.ok(bytes > 8 * 1024 * 1024);
  await scenarios.getByLabel("导入规则与场景").setInputFiles(path);
  await scenarios.getByRole("status").filter({ hasText: "已导入" }).waitFor();
  assert.equal(await page.evaluate(() => window.importedRuleCount), 1);
  const saved = await repository.getState();
  assert.equal(saved.rules[0].variants.length, 4);
  assert.equal(saved.rules[0].response.body.length, 1900000);
  assert.equal(saved.rules[0].enabled, false);
  assert.deepEqual(errors, []);
  const directory = resolve("artifacts/verification");
  await mkdir(directory, { recursive: true });
  await writeFile(
    resolve(directory, "review-fixes.json"),
    JSON.stringify(
      {
        conditionReset: "passed",
        invalidConditionReset: "passed",
        requestAssociation: "GetOrder",
        bundleRoundTrip: { bytes, importedRules: 1 },
        pageErrors: errors,
      },
      null,
      2,
    ),
  );
  console.log(
    `Editor reset, native validation reset, full-request association and ${bytes}-byte export/import passed.`,
  );
} finally {
  await browser?.close();
  await server.close();
}
