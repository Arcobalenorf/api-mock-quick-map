import { mkdtemp, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { ActionPopupController } from "./cdp-popup.mjs";

const liveUrl = process.env.API_MOCK_TEST_URL;
if (!liveUrl) throw new Error("Set API_MOCK_TEST_URL to a test page you control.");
let site;
try {
  site = new URL(liveUrl);
} catch {
  throw new Error("Set API_MOCK_TEST_URL to a valid HTTPS address.");
}
if (site.protocol !== "https:" || site.username || site.password) {
  throw new Error("Use an HTTPS test URL without embedded credentials.");
}
const workspacePath = resolve(import.meta.dirname, "..");
const extensionPath = join(workspacePath, "dist");
const userDataDirectory = await mkdtemp(join(tmpdir(), "api-mock-live-site-"));
let context;
const execFileAsync = promisify(execFile);

try {
  context = await chromium.launchPersistentContext(userDataDirectory, {
    headless: false,
    locale: "zh-CN",
    viewport: { width: 900, height: 650 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });

  const worker = await getExtensionWorker(context);
  const extensionWorkerUrl = new URL(worker.url());
  const extensionOrigin = `${extensionWorkerUrl.protocol}//${extensionWorkerUrl.host}`;
  const browserSession = await context.browser().newBrowserCDPSession();
  const panelController = new ActionPopupController(browserSession, extensionOrigin);
  const page = await context.newPage();
  await page.goto(liveUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.bringToFront();
  const targetTabId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id ?? null;
  });
  if (!Number.isInteger(targetTabId) || targetTabId <= 0) {
    throw new Error("Could not resolve the active test tab.");
  }

  let panel = await panelController.open(() => pressExtensionShortcut(page, worker, targetTabId));
  await panel.waitForText(site.host);
  await panel.click('[aria-label="开始记录当前标签页"]');
  await panel.waitForText("记录中");
  await panel.click('[aria-label="运行当前标签页 Mock"]');
  await panel.waitForText("Mock 空闲");

  await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
  await panel.waitFor("document.querySelector('[aria-label=\"停止记录当前标签页\"]') !== null");
  await panel.waitFor("document.querySelector('[aria-label=\"停止当前标签页 Mock\"]') !== null");
  await panel.close();

  console.log("Configured live site verified.");
  console.log(`Exact Tab ID: ${targetTabId}`);
  console.log("Direct tabId attachment, Side Panel startup, and same-Origin restoration passed.");
} catch {
  // Browser error messages can contain the complete URL and captured page text.
  throw new Error("Live-site verification failed. Check the page and extension access locally.");
} finally {
  await context?.close();
  if (dirname(userDataDirectory) === tmpdir()) {
    await rm(userDataDirectory, { recursive: true, force: true });
  }
}

async function getExtensionWorker(context) {
  let workers = context.serviceWorkers();
  if (workers.length === 0) {
    await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => undefined);
    workers = context.serviceWorkers();
  }
  const worker = workers.find((candidate) => candidate.url().startsWith("chrome-extension://"));
  if (worker === undefined) {
    throw new Error("Chrome did not register the unpacked extension service worker.");
  }
  return worker;
}

async function pressExtensionShortcut(page, worker, targetTabId) {
  await page.bringToFront();
  await worker.evaluate(async (tabId) => {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }, targetTabId);
  await page.waitForTimeout(150);
  if (process.platform !== "win32") {
    await page.keyboard.press("Control+Shift+Y");
    return;
  }
  await execFileAsync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$p = Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1; if ($null -eq $p) { exit 2 }; $w = New-Object -ComObject WScript.Shell; if (-not $w.AppActivate($p.Id)) { exit 3 }; Start-Sleep -Milliseconds 100; $w.SendKeys('^+y')",
  ]);
}
