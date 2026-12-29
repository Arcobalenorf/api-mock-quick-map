import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

// Only the disposable copy has access to this test origin.
const root = await mkdtemp(join(tmpdir(), "api-mock-languages-"));
const build = join(root, "unpacked");
const folder = resolve("artifacts/i18n");
const data =
  '{"id":9223372036854775807,"text":"规则","status":"保存","value":"$& {0}","items":["A.b[0]","a.b[0]","aXb0"]}';
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    return res.end("<title>Local shop</title>");
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(data);
});

const locales = ["zh-CN", "zh-TW", "en", "ja", "ko", "es", "fr", "de", "pt-BR", "ru"];
const issues = [];
const errors = [];
const readJSON = async (file) => JSON.parse(await readFile(file, "utf8"));
const expectLanguage = (page, language) =>
  page.waitForFunction((code) => document.documentElement.lang === code, language);
const fits = async (page, name, screenshot = false) => {
  const overflow = await page.evaluate(async () => {
    await document.fonts.ready;
    const selectors = [
      "html",
      "#root",
      ".app-header",
      ".app-shell",
      ".dashboard-tab",
      ".dashboard-tabs",
      ".workspace-toolbar",
      ".workspace-content",
      ".work-primary",
      ".work-detail",
      ".request-row",
      ".quick-mock",
      ".request-start",
      ".appearance-menu",
      ".details-header",
      ".details-scroll",
      ".editor-header",
      ".editor-content",
      ".editor-target",
      ".editor-bottom",
      ".edit-mode",
      ".temporary-bar",
      ".scenario-manager",
      ".scenario-editor",
      ".scenario-actions",
      ".diagnostics-workspace",
      ".capture-options",
      ".start-actions",
      ".row-footer",
      ".cm-search",
      ".filter-line",
      ".request-views",
      ".history-actions",
      ".history-heading",
      ".replay-options",
      "button:not(.request-address-button)",
    ];
    return [...document.querySelectorAll(selectors.join(","))]
      .filter(
        (el) =>
          el.clientWidth &&
          el.scrollWidth > el.clientWidth + 2 &&
          getComputedStyle(el).textOverflow !== "ellipsis",
      )
      .map((el) => [el.className || el.nodeName, el.scrollWidth, el.clientWidth, el.innerText.slice(0, 32)]);
  });
  if (overflow.length) issues.push({ name, overflow });
  if (screenshot) await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
};
const change = async (page, code) => {
  await page.locator(".appearance-trigger").click();
  await page.locator(".language-picker select").selectOption(code);
  await expectLanguage(page, code === "auto" ? "zh-TW" : code);
  await fits(page, "preferences-" + code, code === "zh-TW" || code === "en");
  await page.keyboard.press("Escape");
};

let browser;
try {
  await mkdir(folder, { recursive: true });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  await cp(resolve("dist"), build, { recursive: true });
  const manifestFile = join(build, "manifest.json");
  const manifest = await readJSON(manifestFile);
  assert.equal(manifest.host_permissions, undefined);
  await writeFile(
    manifestFile,
    JSON.stringify({ ...manifest, host_permissions: ["http://shop.localhost/*"] }),
  );
  browser = await chromium.launchPersistentContext(join(root, "profile"), {
    channel: "chromium",
    headless: true,
    locale: "zh-HK",
    reducedMotion: "reduce",
    viewport: { width: 320, height: 760 },
    args: ["--disable-extensions-except=" + build, "--load-extension=" + build],
  });
  browser.setDefaultTimeout(6500);
  browser.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  const bg = browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
  const shop = browser.pages()[0];
  await shop.goto("http://shop.localhost:" + server.address().port);
  const tabId = await bg.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.storage.session.set({
      sidePanelTargetsV1: { [tab.windowId]: { tabId: tab.id, capturedAt: Date.now() } },
    });
    return tab.id;
  });
  const url = new URL("sidepanel.html", bg.url()).href;
  const panel = await browser.newPage();
  await panel.goto(url);
  await panel.locator(".request-start").waitFor();
  await expectLanguage(panel, "zh-TW");
  assert.deepEqual(
    await panel.locator(".language-picker option").evaluateAll((nodes) => nodes.map((el) => el.value)),
    ["auto", ...locales],
  );
  const metadata = await panel.evaluate(() => chrome.runtime.getManifest());
  assert.equal(metadata.version, manifest.version);
  assert.equal(metadata.name, "API Mock Quick Map");
  assert.ok(!metadata.description.includes("__MSG_") && !metadata.action.default_title.includes("__MSG_"));
  for (const code of locales) {
    await change(panel, code);
    const dict = code === "zh-CN" ? {} : await readJSON("src/i18n/locales/" + code + ".json");
    assert.equal(
      await panel.locator(".request-start h2").innerText(),
      dict["捕获第一条请求"] ?? "捕获第一条请求",
    );
    assert.equal(await panel.locator("#tab-requests span").innerText(), dict["请求"] ?? "请求");
    await fits(panel, "start-" + code, ["de", "ru", "fr", "zh-TW"].includes(code));
  }
  await panel.reload();
  await panel.locator(".request-start").waitFor();
  await expectLanguage(panel, "ru");
  await change(panel, "auto");
  assert.equal(await panel.evaluate(() => localStorage.getItem("apiMock.language")), null);
  await panel.locator(".start-actions .secondary-button").click();
  await panel.locator(".listening").waitFor();
  await shop.evaluate(async () => (await fetch("/api/orders/1048")).text());
  await panel.locator(".request-row").waitFor();
  const work = await browser.newPage();
  await work.setViewportSize({ width: 1200, height: 800 });
  await work.goto(url + "?tabId=" + tabId);
  await work.locator(".work-detail .syntax-code").first().waitFor();
  await work.locator(".request-row .primary-button").click();
  const editor = work.locator(".cm-content");
  await editor.waitFor();
  const source = await editor.innerText();
  assert.ok(source.includes("9223372036854775807") && source.includes("规则") && source.includes("保存"));
  await editor.click();
  await work.keyboard.press("ControlOrMeta+Home");
  await work.keyboard.insertText(" ");
  const draft = await editor.innerText();
  assert.notEqual(draft, source);
  await work.locator(".response-toolbar > .tool-button").click();
  const search = work.locator(".cm-search input[name=search]");
  const replace = work.locator(".cm-search input[name=replace]");
  const sensitive = work.locator(".cm-search input[name=case]");
  await search.fill("规则");
  await replace.fill("保存 $&");
  await sensitive.check();
  // With an active result, reopening CodeMirror normally replaces the query with the selection.
  await work.locator(".cm-search [name=next]").click();
  for (const code of locales) {
    await panel.bringToFront();
    await change(panel, code);
    await expectLanguage(work, code);
    const dict = code === "zh-CN" ? {} : await readJSON("src/i18n/locales/" + code + ".json");
    await work
      .locator(".cm-search input[name=search][placeholder='" + (dict["搜索"] ?? "搜索") + "']")
      .waitFor();
    assert.equal(await replace.getAttribute("aria-label"), dict["替换"] ?? "替换");
    assert.equal(await search.inputValue(), "规则");
    assert.equal(await replace.inputValue(), "保存 $&");
    assert.ok(await sensitive.isChecked());
    assert.equal(await editor.innerText(), draft);
    await fits(work, "editor-wide-" + code, code === "en");
    await work.setViewportSize({ width: 320, height: 740 });
    await fits(work, "editor-" + code, ["de", "ru", "es", "pt-BR"].includes(code));
    await work.setViewportSize({ width: 1200, height: 800 });
    await fits(panel, "panel-" + code, ["en", "ru", "de", "zh-TW"].includes(code));
    await panel.locator(".filter-toggle").click();
    await panel.locator(".capture-options summary").click();
    await fits(panel, "options-" + code, ["de", "fr", "ru"].includes(code));
    await panel.locator(".capture-options summary").click();
    await panel.locator(".filter-line select").nth(1).selectOption("error");
    await panel.locator(".filter-line select").last().selectOption("unavailable");
    await fits(panel, "active-filters-" + code, ["de", "fr", "ru"].includes(code));
    await panel.locator(".filter-line .link-button").click();
    await panel.locator(".filter-toggle").click();
    await panel.locator(".request-views .segmented-control button").nth(1).click();
    await panel.locator(".choose-calls").click();
    await panel.locator(".history-heading .link-button").click();
    await panel.locator(".history-heading .secondary-button").last().click();
    await panel.locator(".replay-options").waitFor();
    await fits(panel, "replay-" + code, ["de", "fr", "ru"].includes(code));
    await panel.locator(".history-heading .icon-button").click();
    await panel.locator(".request-views .segmented-control button").first().click();
    await panel.locator(".quick-toggle").click();
    await fits(panel, "quick-" + code, ["de", "ru", "fr"].includes(code));
    await panel.locator(".quick-name input").press("Escape");
    await panel.locator(".request-address").click();
    const preview = await panel.locator(".syntax-code").first().textContent();
    assert.ok(
      preview.includes("9223372036854775807") && preview.includes("规则") && preview.includes("保存"),
    );
    await fits(panel, "details-" + code, code === "de");
    await panel.keyboard.press("Escape");
    for (const view of ["rules", "scenarios", "diagnostics", "requests"]) {
      await panel.locator("#tab-" + view).click();
      await fits(panel, view + "-" + code, ["de", "ru"].includes(code));
      if (view === "scenarios") {
        await panel.locator(".scene-toolbar .primary-button").click();
        await fits(panel, "scene-editor-" + code, ["de", "fr", "ru"].includes(code));
        await panel.locator(".scenario-editor .secondary-button").click();
      }
    }
  }
  await work.bringToFront();
  // Exercise the actual CodeMirror search UI after all language switches.
  // Dots and brackets are literal until the user enables regular expressions.
  await sensitive.uncheck();
  await search.fill("a.b[0]");
  await replace.fill("edited");
  await work.locator(".cm-search button[name=prev]").click();
  await work.locator(".cm-search button[name=next]").click();
  await work.locator(".cm-search button[name=replaceAll]").click();
  assert.equal(await editor.innerText(), draft.replace("A.b[0]", "edited").replace("a.b[0]", "edited"));
  await work.locator(".cm-search button[name=close]").click();
  await editor.click();
  await work.keyboard.press("ControlOrMeta+z");
  assert.equal(await editor.innerText(), draft);
  await editor.click();
  await work.keyboard.press("ControlOrMeta+z");
  assert.equal(await editor.innerText(), source);
  await work.keyboard.press("ControlOrMeta+Alt+g");
  const lineDialog = work.locator(".cm-dialog");
  const russian = await readJSON("src/i18n/locales/ru.json");
  assert.ok((await lineDialog.innerText()).includes(russian["跳转到行"]));
  await lineDialog.locator("input").press("Escape");
  await writeFile(join(folder, "report.json"), JSON.stringify({ locales, issues, errors }, null, 2));
  assert.deepEqual(errors, []);
  assert.equal(issues.length, 0, "Layout overflow, see artifacts/i18n/report.json");
  console.log(
    "Verified 10 languages, zh-HK fallback, stored choice, panel sync, drafts, undo, search, replace, replay, scenarios and original JSON.",
  );
} finally {
  await browser?.close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
