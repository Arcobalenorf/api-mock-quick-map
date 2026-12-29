import { readFileSync, readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILD_VERSION } from "../shared/messages";
import {
  browserLocale,
  currentLocale,
  formatDecimal,
  initializeLanguage,
  languages,
  setLanguage,
  t,
  uiLabel,
} from "./index";
import { diagnosticText } from "./diagnostics";
import english from "./locales/en.json";
import manifest from "../../public/manifest.json";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const locales = Object.keys(languages);

describe("language resources", () => {
  it("keeps the browser, UI, background and npm versions aligned", () => {
    expect(manifest.version).toBe(BUILD_VERSION);
    expect(read("package-lock.json").packages[""].version).toBe(read("package.json").version);
    expect(manifest.default_locale).toBe("en");
    expect(locales).toHaveLength(10);
    expect(
      readdirSync("public/_locales")
        .filter((file) => !file.startsWith("."))
        .sort(),
    ).toEqual(locales.map((locale) => locale.replace("-", "_")).sort());
    for (const locale of locales) {
      const messages = read("public/_locales/" + locale.replace("-", "_") + "/messages.json");
      for (const token of [manifest.name, manifest.description, manifest.action.default_title]) {
        const key = token.match(/^__MSG_(\w+)__$/)?.[1];
        expect(key).toBeTruthy();
        const message = messages[key!]?.message;
        expect(message?.trim().length).toBeGreaterThan(0);
        if (token === manifest.description) expect(message.length).toBeLessThanOrEqual(132);
      }
    }
  });

  it("includes the same keys and numbered arguments in every dictionary", () => {
    const placeholders = (value: string) => (value.match(/\{\d+\}/g) ?? []).sort();
    const keys = Object.keys(english).sort();
    expect(keys.length).toBeGreaterThan(800);
    for (const locale of locales.filter((code) => code !== "zh-CN")) {
      const dict: Record<string, string> = read("src/i18n/locales/" + locale + ".json");
      expect(Object.keys(dict).sort()).toEqual(keys);
      // A duplicated JSON key would disappear when parsed.
      expect(readFileSync("src/i18n/locales/" + locale + ".json", "utf8")).toBe(
        JSON.stringify(dict, null, 2) + "\n",
      );
      for (const [key, value] of Object.entries(dict)) {
        if (!value.trim() || placeholders(key).join() !== placeholders(value).join()) {
          throw new Error("Missing translation or argument in " + locale + " for " + key);
        }
        if (!["ja", "zh-TW"].includes(locale) && /\p{Script=Han}/u.test(value)) {
          throw new Error("Untranslated text in " + locale + " for " + key);
        }
      }
    }
  });
});

afterEach(() => vi.unstubAllGlobals());

async function initialize(lang = "en-US", stored: string | null = null) {
  const page = new EventTarget();
  vi.stubGlobal("document", { documentElement: { lang: "" } });
  vi.stubGlobal("window", page);
  vi.stubGlobal("navigator", { language: lang });
  vi.stubGlobal("localStorage", { getItem: () => stored, setItem: vi.fn(), removeItem: vi.fn() });
  await initializeLanguage();
  return page;
}

describe("language choice", () => {
  it.each([
    ["zh-Hant", "zh-TW"],
    ["zh_HK", "zh-TW"],
    ["zh-MO", "zh-TW"],
    ["zh-TW", "zh-TW"],
    ["zh-Hans-HK", "zh-CN"],
    ["zh-SG", "zh-CN"],
    ["zh", "zh-CN"],
    ["es-MX", "es"],
    ["pt-PT", "pt-BR"],
    ["fr-CA", "fr"],
    ["ru", "ru"],
    ["en-GB", "en"],
    ["it-IT", "en"],
    ["", "en"],
    ["__proto__", "en"],
  ])("maps %s to %s", (tag, expected) => expect(browserLocale(tag)).toBe(expected));

  it("follows the browser unless a supported override exists", async () => {
    const page = await initialize("zh-HK", "bogus");
    expect(t("规则")).toBe("規則");
    expect(document.documentElement.lang).toBe("zh-TW");
    vi.stubGlobal("navigator", { language: "zh-CN" });
    page.dispatchEvent(new Event("languagechange"));
    expect(currentLocale()).toBe("zh-CN");
    expect(t("规则")).toBe("规则");
    await initialize("zh-CN", "en");
    expect(t("规则")).toBe("Rules");
  });

  it("gives the latest selection priority and handles blocked storage", async () => {
    await initialize("en");
    setLanguage("ru");
    setLanguage("zh-CN");
    await vi.waitFor(() => expect(currentLocale()).toBe("zh-CN"));
    vi.stubGlobal("localStorage", {
      setItem() {
        throw new Error("storage denied");
      },
    });
    expect(setLanguage("ja")).toBe(false);
    await vi.waitFor(() => expect(currentLocale()).toBe("ja"));
    expect(document.documentElement.lang).toBe("ja");
  });

  it("formats metrics and labels in the chosen language", async () => {
    await initialize("en");
    expect(t("{0} 条生效规则", 1)).toBe("Active rules: 1");
    expect(formatDecimal(1.2, 2)).toBe("1.20");
    await initialize("de");
    expect(formatDecimal(1.2, 2)).toBe("1,20");
    await initialize("zh-Hant");
    expect(t("已选 {0} 次", 3)).toBe("已選取 3 筆");
    expect(t("发送 {0} 帧 · 接收 {1} 帧", 1, 3)).toBe("傳送 1 個訊框 · 接收 3 個訊框");
  });

  it("uses literal arguments and never interprets user values as replacement text", async () => {
    await initialize();
    const name = "保存 $1 $& {0} $$ <script> 😺";
    expect(t("匹配：{0}", name)).toBe("Match: " + name);
    expect(diagnosticText("规则「" + name + "」的响应变体不存在")).toBe(
      "Missing response variant for rule “" + name + "”",
    );
    expect(diagnosticText("规则 " + name + " 的响应 Body 为 3 MB，超过 2 MB 上限")).toBe(
      "Rule " + name + " has a 3 MB response body, over the 2 MB limit",
    );
    expect(diagnosticText("字段已存在 /保存")).toBe("Field already exists: /保存");
    expect(diagnosticText("net::ERR_CONNECTION_RESET")).toBe("net::ERR_CONNECTION_RESET");
    expect(uiLabel("__proto__")).toBe("__proto__");
    expect(uiLabel("constructor")).toBe("constructor");
  });

  it("localizes nested worker errors without reinterpreting Chrome diagnostics", async () => {
    await initialize();
    expect(diagnosticText("无法启用响应捕获：当前页面已被 DevTools 或其他调试器占用")).toBe(
      "Cannot enable response capture: DevTools or another debugger is already using this page",
    );
    expect(diagnosticText("页面刷新后无法恢复记录和 Mock：无法启动 Mock：Unknown error (42)")).toBe(
      "Could not restore recording and mock after reload: Cannot start mock: Unknown error (42)",
    );
    expect(diagnosticText("局部修改失败，已放行 · 局部修改仅支持 UTF-8 编码")).toBe(
      "Field edits failed, passed through · Field edits require UTF-8",
    );
    expect(diagnosticText("部分子页面或 Worker 无法调试（attach）：Error: detached")).toBe(
      "Cannot debug some frames or workers (attach): Error: detached",
    );
  });
});
