# Contributing to API Mock Quick Map

[简体中文](#参与开发) · [English overview](./README.en.md) · [Architecture](./ARCHITECTURE.md) · [Translations](./docs/localization.md)

## Run locally

Use Node.js 24 for the same environment as CI. The minimum supported version is 20.19.

```sh
npm ci
npm run check
npx playwright install chromium
npm run verify:browser
```

In Chrome, enable developer mode at `chrome://extensions/` and load `dist/` as an unpacked extension. Rebuild after changing code. Reload the extension in the same directory to retain the profile’s rules and scenarios. A disposable Chrome profile keeps test data separate.

`npm run format` applies Prettier to TypeScript, JSX, CSS, browser fixtures and scripts. `npm run check` covers formatting, ESLint, unit tests, strict TypeScript checks and a production build. To isolate one test file, run `npm test -- src/popup/request-filter.test.ts`.

## Choose a test

| Change | Useful checks |
| --- | --- |
| Matching, response editing or storage | Add a focused test beside the module. Include failure cases and preserve the original response. |
| Recording, frames or workers | `npm run verify:coverage` |
| Live edits, temporary rules or replay | `npm run verify:studio` |
| Drafts, tab changes or delayed replies | `npm run verify:browser` and `npm run verify:target` |
| Layout, keyboard or accessibility | `npm run verify:design` |
| Language or user-facing copy | Follow the [translation guide](./docs/localization.md) and run `npm run verify:i18n`. |
| Package contents or permissions | `npm run verify:build` checks an existing `dist/`. |

Browser tests that load the extension use the latest build. Refresh it with `npm run build` before testing. The desktop shortcut test needs a graphical session. See the [Linux CI setup](./.github/workflows/ci.yml) or use `MOCK_LOOPBACK_TEST=panel npm run verify:extension` in a POSIX shell to exercise the native panel with a local test button. The button does not test the desktop shortcut or its permission grant.

## Keep changes reviewable

- Describe the observed behavior, the intended behavior and the checks you ran. Reproduce a bug with synthetic requests, for example `https://api.example.com/orders/42` and `{"status":"pending"}`.
- Keep browser commands and event validation in `src/shared/`. Keep matching and transformation logic in `src/domain/` independent of Chrome. Check the active tab and origin after asynchronous operations that affect a page.
- In `src/popup/`, translate interface copy and preserve user-supplied names, URLs and response bodies. Check the narrow panel as well as the wide workspace.
- Review the staged diff and file list before sharing. Keep real endpoints, access tokens, personal paths, HAR files, exported rules, traces and browser profiles private. Use sample data for screenshots.
- Keep feature work on the current release number. A release updates the manifest, npm metadata, lockfile and changelog together. Chrome’s `0.1` corresponds to npm’s `0.1.0`.

## 参与开发

推荐使用 Node.js 24。依次执行上方的安装和检查命令，在 Chrome 扩展管理页开启开发者模式，加载 `dist/` 目录。修改后运行 `npm run build`，在同一目录重新加载扩展。建议用独立的浏览器配置测试，避免混入日常调试数据。

- **定位代码**。匹配与数据变换位于 `src/domain/`，消息和校验位于 `src/shared/`，浏览器会话在 `src/background/`，侧栏与工作台在 `src/popup/`。详情见[架构说明](./ARCHITECTURE.md)。
- **复现问题**。请提供最小操作步骤、预期结果、实际结果和运行过的测试。使用 `https://api.example.com/orders/42` 和 `{"status":"pending"}` 等虚构数据。涉及换站、并发或保存的问题，请注明操作顺序。
- **验证改动**。`npm run format` 统一代码格式，`npm run check` 检查格式、静态分析、单测、类型和构建产物。上表列出了按功能划分的浏览器测试。修改文案请参阅[翻译指南](./docs/localization.md)，同时检查窄侧栏和独立工作台。
- **提交前检查**。逐项查看提交文件和差异。真实业务域名、凭据、个人路径、浏览器配置、抓包、录屏和规则导出文件只留在本机。文档配图使用虚构数据。
- **版本管理**。日常功能改动沿用当前版本。正式发布时统一核对清单、npm 元数据、锁文件和更新记录。Chrome 显示 `0.1`，npm 使用 `0.1.0`。
