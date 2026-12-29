// Render the same vector used by the UI at Chrome's action and management sizes.
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";

const vector = await readFile("public/icons/mark.svg", "utf8");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.setContent("<style>body{margin:0}svg{display:block;width:100%}</style>" + vector);
  for (const width of [16, 32, 48, 128]) {
    await page.setViewportSize({ width, height: width });
    await page.screenshot({ path: "public/icons/" + width + ".png", omitBackground: true });
  }
} finally {
  await browser.close();
}
