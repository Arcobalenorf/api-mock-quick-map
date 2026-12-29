# API Mock Quick Map

[简体中文](./README.md) · English · [繁體中文介面預覽](./docs/images/workbench-zh-TW.png)

Chrome 127+ · Manifest V3 · [v0.1](./CHANGELOG.md) · [MIT](./LICENSE)

Capture an API response in Chrome, change it and see how your app behaves on the next call. Test an empty state, patch one JSON field or replay a failed checkout followed by a successful retry. Each tab can run a different scenario.

![The workspace showing local sample requests and the original JSON response](./docs/images/workbench-en.png)

## Install

Extract `dist.zip` into a permanent folder, or build from source with Node.js 20.19 or later. CI uses Node.js 24.

```sh
npm ci
npm run build
```

Open `chrome://extensions/`, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. For a source build, select `dist/`.

For updates, replace the files in the original folder to keep the extension ID and local rules. Click **Reload** on the extensions page. This ends active debugging sessions. Open the extension again on the target page. Chrome displays `0.1` and npm uses `0.1.0`.

## Try a mock

1. On a test page you control, click the toolbar icon or press `Ctrl+Shift+Y` (`⌘+Shift+Y` on macOS).
2. Choose **Record only** to preserve the page, or **Record & reload page** to capture initial requests.
3. Open a request and choose **Create mock**. Edit the response, then **Apply to tab**. Saving alone updates the rule library and leaves the running snapshot unchanged.
4. Trigger the same action again. Check for a `MOCK` badge, open the response or use **Match check** to inspect the active snapshot.

Try the lightning icon to return a single error or an empty response. Use **Patch live response** to change selected JSON fields while keeping other fields up to date. From the request log, use **Compare / replay** to compare two calls or save a sequence as a scenario.

**A live patch still sends the real request to the server.** A write can change server data. A successful fixed replacement handles the matching request in the browser. Unmatched calls can still reach the server, including in strict scenarios. Use test accounts and test data.

## Switch websites

- With the side panel open, select a new browser tab and choose **Switch & record**. **Switch only** shows its existing state. The previous tab keeps its own session.
- Navigating to a different origin in the same tab stops recording and mocking. Start recording again when ready.
- The refresh icon next to the API Mock title reconnects the panel to the current page without reloading it. The standalone workspace stays attached to the original tab.

## Language

Use the palette icon at the top right and open **Language**. **Browser default** follows your browser and falls back to English. Choose 简体中文, 繁體中文, English, 日本語, 한국어, Español, Français, Deutsch, Português (Brasil) or Русский.

The panel and workspace share the preference locally. Switching languages preserves drafts, undo history, rule names and original request and response data. Chrome chooses the extension description and toolbar tooltip separately. See the [translation guide](./docs/localization.md) to contribute.

## Missing a request?

Check the target tab, clear filters and look at **Diagnostics → Recording check**. Requests sent before attachment cannot be recovered. Reload with recording enabled, or temporarily disable the HTTP cache or bypass the service worker in **Capture options**. Bypassing a service worker can send traffic to the server.

Capture covers HTTP(S) API calls, including supported frames and dedicated workers. Automatic CORS preflights, ordinary static resources, shared workers and internal service worker requests are excluded. WebSocket and EventSource entries show connection state and counters only. Opening DevTools or another debugger may interrupt recording.

## Data and permissions

The extension uses `activeTab` to identify the selected page, `debugger` to observe and modify network traffic, `sidePanel` for the panel and `storage` for local state. The release manifest requests no persistent host access. Fonts, translations and icons are bundled. The extension keeps recorded data and saved rules in the browser.

URLs, headers, request bodies, responses, rule exports and screenshots can contain sensitive information. Remove identifying data before sharing a bug report or committing a fixture. Use synthetic examples where possible.

## Develop and verify

Start with the [contribution guide](./CONTRIBUTING.md). Run `npm run format` to apply the project style. The check command covers formatting, linting, unit tests, type checking and the extension build. To inspect the file list, permissions and licenses of an existing build, use `npm run verify:build`.

```sh
npm run check
npx playwright install chromium
npm run verify:i18n
npm run verify:design
```

`npm run release:package` runs checks and browser tests, then verifies the contents of `dist.zip` and writes `dist.zip.sha256`. For desktop tests on Linux, see the [CI workflow](./.github/workflows/ci.yml). macOS packaging opens the native panel through a test button in a disposable copy. The optional `verify:live-site` check requires `API_MOCK_TEST_URL` pointing to an HTTPS page you control. Keep credentials out of this URL.

Read the [architecture notes](./ARCHITECTURE.md) and [technical limits](./TECHNICAL_FEASIBILITY.md) for implementation details.

## License

Project code is available under the [MIT license](./LICENSE). [Font licenses](./public/licenses/) and runtime dependency notices ship in `dist/licenses/` alongside `dist/LICENSE`.
