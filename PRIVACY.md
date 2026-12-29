# API Mock Quick Map · Privacy Policy

Version 0.1 · 29 December 2026 · 中文说明见下方

API Mock Quick Map helps you inspect and simulate API responses in browser tabs you choose. It works locally. The extension has no developer-operated data service, analytics, advertising or cloud sync.

## What the extension reads and why

- When you open or reconnect the panel, the extension identifies the target tab and site. Recording is off by default. Starting recording or applying a mock connects the Chrome debugger to that tab to inspect requests, match rules and deliver responses. Switching tabs does not stop an existing session. Stop recording and mocking separately in each tab when finished.
- The extension can process page and request URLs, methods, headers, request and response bodies, status codes, timing, errors and connection metadata. This can include personal data, credentials or other sensitive content in the traffic you debug. The recording pipeline masks Authorization, Proxy-Authorization, Cookie and X-API-Key request headers and omits Set-Cookie and Set-Cookie2 response headers. Other headers, URLs and bodies may still contain secrets.
- Settings, drafts, rules, snapshots, scenarios and diagnostics let you resume work, troubleshoot and repeat tests. A rule can contain data copied from a real response.

## Where data goes

The extension does not send captured data to its developer or analytics providers. It does not sell data or use it for advertising, credit decisions or unrelated purposes. Use of data from Chrome APIs follows the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use), including its Limited Use requirements.

Pages still communicate with their own servers. Unmatched requests, live patches and some fallback requests can reach those servers. Writes may change server data. The page receives any simulated response you apply. Only use test data on sites you are authorized to debug. Check data before copying, exporting or sharing it.

## Retention and controls

Request history is bounded in memory. Grouped records, drafts and session state use temporary browser storage. Clear the request log in the panel to remove grouped records, call history and connection entries. Closing the panel alone does not stop a session or erase data.

Preferences, saved rules, scenarios and some snapshots can persist locally in browser storage and IndexedDB. Delete saved items in the extension or uninstall the extension to remove its local storage. Exported files and clipboard copies are separate and must be deleted separately.

For questions, use [project support](https://github.com/Arcobalenorf/api-mock-quick-map/issues). Issues are public. Never include private traffic, credentials or identifying details.

---

## 隐私政策

API Mock Quick Map 用于检查和模拟你选定标签页中的接口响应。扩展在本机运行，不设开发者数据接收服务，不接入统计、广告或云同步。

### 处理哪些数据

打开或重新连接面板时，扩展会识别目标标签页和站点。默认关闭记录。开启记录或应用模拟规则后，扩展会连接该标签页的 Chrome 调试器，用于查看请求、匹配规则并返回响应。切换标签页不会停止原有会话。用完后，请在各标签页分别关闭记录和模拟。

扩展可能处理页面和请求地址、请求方法、请求头、响应头、请求体、响应正文、状态码、耗时、错误和连接信息。调试流量可能包含个人信息、凭据等敏感内容。记录时会遮盖 Authorization、Proxy-Authorization、Cookie 和 X-API-Key 请求头，省略 Set-Cookie 和 Set-Cookie2 响应头。其他请求头、网址或正文中仍可能有敏感数据。

为恢复编辑、排查问题和重复测试，扩展会在本地保存设置、草稿、规则、快照、场景和诊断信息。规则可能包含真实响应中的数据。

### 数据流向和用途

扩展不会把捕获的数据发送给开发者或统计服务商，不出售数据，不将其用于广告、信用评估或无关用途。对 Chrome API 数据的使用遵循 [Chrome 网上应用店用户数据政策](https://developer.chrome.com/docs/webstore/program-policies/limited-use)及其有限使用要求。

网页仍会与自身服务器通信。未匹配请求、局部修改和部分回退请求会访问真实服务器，写操作可能改变服务器数据。网页可以读取你应用的模拟响应。请只在有权调试的网站上使用测试数据，复制、导出或分享前请检查内容。

### 保留和删除

逐次调用流水在内存中限量保留，聚合记录、草稿和会话状态使用浏览器临时存储。可在面板清空请求记录，移除聚合、流水和连接列表。仅关闭面板不会停止会话或清除数据。

偏好设置、已保存的规则、场景及部分快照可保存在浏览器本地存储和 IndexedDB 中。你可以在扩展中删除已保存的项目，或卸载扩展以移除其本地存储。导出文件和剪贴板副本需另行删除。

如有疑问，可通过[项目支持页面](https://github.com/Arcobalenorf/api-mock-quick-map/issues)联系。该页面公开可见，请勿提交真实流量、凭据或身份信息。
