# Translating API Mock Quick Map

[English overview](../README.en.md) · [简体中文](../README.md)

The side panel and standalone workspace support ten languages. The default follows the browser. A manual choice is stored under `apiMock.language` on the extension origin and shared between open extension pages. Switching languages does not reload a website, resubmit a request, or rewrite rules and recorded content.

| Language | Panel locale | Chrome directory |
| --- | --- | --- |
| 简体中文 | `zh-CN` | `zh_CN` |
| 繁體中文 | `zh-TW` | `zh_TW` |
| English | `en` | `en` |
| 日本語 | `ja` | `ja` |
| 한국어 | `ko` | `ko` |
| Español | `es` | `es` |
| Français | `fr` | `fr` |
| Deutsch | `de` | `de` |
| Português (Brasil) | `pt-BR` | `pt_BR` |
| Русский | `ru` | `ru` |

The panel resolves `zh-Hant`, `zh-TW`, `zh-HK` and `zh-MO` to Traditional Chinese. An explicit `Hans` script takes priority. Portuguese uses the Brazilian translation. Other supported languages share one dictionary across regions. Unsupported browser languages fall back to English. Chrome resolves the extension description and toolbar tooltip separately using its own locale. The in-panel setting only affects extension pages.

## Editing messages

1. Check the source key in [the popup](../src/popup/) and its surrounding controls. Use `t("请求")` for application text. Simplified Chinese is the built-in source. The nine other dictionaries live in [src/i18n/locales](../src/i18n/locales/). Some technical labels have English source keys.
2. Keep the same keys in every file. Prefer a whole sentence with numbered arguments, for example `t("匹配：{0}", rule.name)`. Translators can move the arguments. Preserve each argument and any intentional whitespace. Change a shared key only after checking all of its uses.
3. Avoid passing request data, user-entered names or response bodies through a translation lookup. Technical tokens, URLs, HTTP methods, GraphQL operations, JSON keys, JSON Pointer paths and status codes keep their original values.
4. Keep protocol and storage messages stable. Known diagnostics are localized by [the display adapter](../src/i18n/diagnostics.ts). A new parameterized background error needs a format there and a test for its arguments. Raw browser errors pass through.
5. Update [Chrome’s message files](../public/_locales/) when changing the extension description or toolbar title. Keep the brand name consistent across languages.

## Checking a change

```sh
npm ci
npm run check
npx playwright install chromium
npm run verify:i18n
npm run verify:design
```

The tests check keys, placeholders, language selection, synchronization between pages, keyboard undo, JSON fidelity and narrow layouts. Visual checks use a disposable profile and local sample data. Review the screenshots under `artifacts/i18n/` and `artifacts/design/` after changing a long label. Keep screenshots containing real traffic out of the repository.

## 新增与校对翻译

界面文案按简体中文原文查找。另九份翻译位于 `src/i18n/locales/`，浏览器展示的扩展说明和图标提示位于 `public/_locales/`。繁体中文使用「分頁」「回應」「套用」等用语。建议整句翻译，用 `{0}`、`{1}` 传递参数，允许按语言调整语序。保留用户填写的规则名、URL、请求体和响应体。提交前请运行上面的检查，并查看窄侧栏和工作台截图。
