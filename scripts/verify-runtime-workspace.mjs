import { createServer } from "vite";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 420, height: 860 },
    acceptDownloads: true,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0] + "scripts/fixtures/runtime-workspace.html");
  const status = page.getByRole("region", { name: "当前 Tab 运行状态" });
  await status.getByText("运行中 · Base", { exact: true }).waitFor();
  assert.ok((await status.innerText()).includes("1 条生效规则"));
  await page.evaluate(() => window.fixture.saveChangedRule());
  await status.getByText("1 条规则有变化；重新应用后生效", { exact: true }).waitFor();
  await page.getByRole("button", { name: "诊断运行快照", exact: true }).click();
  const inspector = page.getByRole("region", { name: "运行快照诊断" });
  await inspector.getByLabel("运行诊断 URL").fill("https://api.test/user");
  await inspector.getByRole("button", { name: "检查运行快照", exact: true }).click();
  await inspector.getByText("匹配运行规则：User · v1 · 下一响应 default", { exact: true }).waitFor();
  await inspector.getByLabel("运行诊断 URL").fill("https://api.test/new-user");
  assert.equal(
    await inspector.locator(".runtime-match-result").count(),
    0,
    "Editing inputs must invalidate previous results",
  );
  await inspector.getByRole("button", { name: "检查运行快照", exact: true }).click();
  await inspector.getByText("运行快照未匹配，请求将放行真实网络", { exact: true }).waitFor();
  await status.getByRole("button", { name: "应用场景最新版本" }).click();
  await status.getByText("已加载规则与保存版本一致", { exact: true }).waitFor();
  await inspector.getByLabel("运行诊断 URL").fill("https://api.test/new-user");
  await inspector.getByRole("button", { name: "检查运行快照", exact: true }).click();
  await inspector.getByText("匹配运行规则：User · v2 · 下一响应 default", { exact: true }).waitFor();
  await page.evaluate(() => {
    window.holdInspection = true;
  });
  await inspector.getByRole("button", { name: "检查运行快照", exact: true }).click();
  await page.waitForFunction(() => typeof window.releaseInspection === "function");
  await page.evaluate(() => window.fixture.install("other"));
  await status.getByText("运行中 · Other", { exact: true }).waitFor();
  await page.evaluate(() => {
    window.holdInspection = false;
    window.releaseInspection();
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await inspector.locator(".runtime-match-result").count(),
    0,
    "An old inspection must not reappear after switching scenes",
  );
  await page.getByLabel("停止当前标签页 Mock").click();
  await status.getByRole("button", { name: "恢复上次场景" }).waitFor();
  assert.ok((await status.innerText()).includes("0 条生效规则"));
  await inspector.getByLabel("运行诊断 URL").fill("https://api.test/other");
  await inspector.getByRole("button", { name: "检查运行快照", exact: true }).click();
  await inspector.getByText("Mock 未运行，当前没有生效规则", { exact: true }).waitFor();
  await status.getByRole("button", { name: "恢复上次场景" }).click();
  await status.getByText("运行中 · Other", { exact: true }).waitFor();

  await page.getByRole("tab", { name: /场景/ }).click();
  const base = page.locator(".scenario-card").filter({ has: page.getByText("Base", { exact: true }) });
  await base.getByRole("button", { name: "复制场景" }).click();
  await page.getByText("Base 副本", { exact: true }).waitFor();
  let state = await page.evaluate(() => window.fixture.state());
  assert.equal(state.rules.length, 2);
  const copy = state.scenarios.find((scene) => scene.name === "Base 副本");
  assert.notEqual(copy.id, "base");
  assert.deepEqual(copy.selections, state.scenarios.find((scene) => scene.id === "base").selections);
  await page.getByLabel("导出场景 Base", { exact: true }).check();
  await page.getByLabel("导出场景 Base 副本", { exact: true }).check();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出所选场景（2）", exact: true }).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  const bundle = JSON.parse(await readFile(downloadPath, "utf8"));
  assert.equal(bundle.rules.length, 1);
  assert.equal(bundle.rules[0].id, "user");
  assert.deepEqual(
    bundle.scenarios.map((scene) => scene.name),
    ["Base", "Base 副本"],
  );
  await page.getByLabel("导入规则与场景").setInputFiles(downloadPath);
  await page.getByText("已导入，规则默认关闭；应用场景后生效", { exact: true }).waitFor();
  state = await page.evaluate(() => window.fixture.state());
  assert.equal(state.rules.length, 3);
  assert.equal(state.scenarios.length, 5);
  const imported = state.rules.find((rule) => !["user", "unrelated"].includes(rule.id));
  assert.equal(imported.enabled, false);
  assert.ok(state.scenarios.slice(-2).every((scene) => scene.selections[0].ruleId === imported.id));
  const output = resolve("artifacts/verification");
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: resolve(output, "runtime-workspace-scenarios.png") });
  await page.getByRole("button", { name: "诊断运行快照", exact: true }).click();
  await inspector.getByLabel("运行诊断 URL").fill("https://api.test/other");
  await inspector.getByRole("button", { name: "检查运行快照", exact: true }).click();
  await inspector.getByText("匹配运行规则：Unrelated · v1 · 下一响应 default", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(output, "runtime-workspace-diagnostics.png") });
  await page.setViewportSize({ width: 360, height: 760 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    "Panel must not overflow horizontally",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "runtime-workspace.json"),
    JSON.stringify(
      {
        savedVsRunning: true,
        lateInspectionDiscarded: true,
        stoppedAndRestored: true,
        independentSceneCopy: true,
        selectedExportDependencies: true,
        importRoundTrip: true,
        narrowPanel: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "Runtime status, snapshot diagnosis, stale replies, recovery, scene copy and selective export/import passed.",
  );
} finally {
  await browser?.close();
  await server.close();
}
