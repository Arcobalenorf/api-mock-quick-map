# Manifest V3 technical feasibility

## Capability matrix

| Mechanism | Discover | Read response body | Replace response body | Constraint |
| --- | --- | --- | --- | --- |
| `chrome.webRequest` | Yes | No | No | Observational use needs host access; MV3 blocking is policy restricted. |
| `declarativeNetRequest` | Rule matches | No | No | Can block, redirect, or modify supported headers, but cannot synthesize a dynamic response body. |
| `chrome.debugger` + CDP | Yes | Yes | Yes | Requires the visible debugger permission and an exclusive debugger session for the Tab. |
| Local proxy | Yes | Yes | Yes | Requires an external trusted process and is outside the pure-extension release. |

## Implementation

The extension uses the canonical Chrome debuggee `{ tabId }`. When the selected Tab has no visible URL, `readTabAddress` finds the exact page by `tabId` in `chrome.debugger.getTargets()` and uses only its HTTP(S) origin. The target list is discarded. Attachments always use the Tab ID. No content script, broad site access or page DOM changes are required.

Recording enables the CDP Network domain in the root session, dedicated workers and out-of-process frames. Auto-attach is recursive and excludes shared workers and Service Worker targets. `Network.requestWillBeSent`, `Network.responseReceived`, `Network.loadingFinished`, and `Network.getResponseBody` are correlated by session and CDP request ID. A per-Tab document generation prevents asynchronous responses from an old document being written after a reload. Bodies above 2 MB, binary responses, and bodies unavailable to CDP are represented as unavailable rather than fabricated.

Mock execution enables CDP Fetch for Fetch, XHR, Ping and Other API-like requests in the root and child frame sessions. Per-Tab snapshots match exact paths, path parameters and optional Header or JSON Body conditions. Full replacements use `Fetch.fulfillRequest` or an intentional failure. Live field edits first send the real request with `interceptResponse` enabled, then read the paused response using `Fetch.getResponseBody`. A failed edit never issues a second request. Real writes cannot be rolled back. Preflights with a possible live edit reach the server. Synthetic preflights use a zero max age.

The optional `Network.setCacheDisabled` setting is separate from Service Worker bypass. Recording resets both settings on stop. The live activity view counts EventSource messages and WebSocket frames without storing their payloads. It shows ongoing HTTP requests before response bodies are available.

Recording and Mock share one debugger attachment. The runtime controller separates desired switch state from actual connection state, serializes concurrent changes, restores the desired modes after same-Origin reload, and moves to an explicit off/error state if restoration times out. Cross-Origin navigation clears the desired state and detaches.

## Permissions

- `activeTab`: identifies and reads the exact page selected by an explicit action click.
- `debugger`: reads response bodies and fulfills matching requests.
- `sidePanel`: hosts the long-lived interface.
- `storage`: stores rules, transient requests, drafts, runtime preferences, and diagnostics.

No host permissions or `scripting` permission are requested.

## Known platform limits

- Chrome internal pages and other extensions' `chrome-extension://` pages cannot be attached.
- DevTools or another debugger client can take the exclusive debugging session.
- Requests issued before a debugger attachment or during an unavoidable reload reattach window cannot be retroactively intercepted.
- Response streams, opaque/cached cases, and binary bodies may not be available through `Network.getResponseBody`.
- A pure MV3 extension cannot provide debugger-free dynamic response bodies; a future proxy adapter remains the path for DevTools coexistence.

## References

- https://developer.chrome.com/docs/extensions/reference/api/webRequest
- https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
- https://developer.chrome.com/docs/extensions/reference/api/debugger
- https://developer.chrome.com/docs/extensions/reference/api/sidePanel
- https://chromedevtools.github.io/devtools-protocol/tot/Network/#method-getResponseBody
- https://chromedevtools.github.io/devtools-protocol/tot/Fetch/#method-fulfillRequest
- https://chromedevtools.github.io/devtools-protocol/tot/Fetch/#method-continueRequest
- https://chromedevtools.github.io/devtools-protocol/tot/Fetch/#method-getResponseBody
- https://chromedevtools.github.io/devtools-protocol/tot/Network/#method-setCacheDisabled

## Refactor execution model

One-click application and scenarios share the CDP adapter. Scenario changes install
an entire per-Tab snapshot; existing paused requests retain their chosen version.
Delays are bounded to 30 seconds, intentional network failures use `Fetch.failRequest`,
and preflights are matched by URL/method/page scope without requiring a nonexistent
preflight Body. A successful preflight does not imply that the following request
will match its Header/Body conditions.

Command acknowledgement has a 5-second deadline. A rejected fulfill may fall back to
real network, or fail in strict mode. An acknowledgement timeout closes the session
rather than guessing whether the response was already sent. No arbitrary page scripts
or debugger takeover is used. Rules and Tab snapshots are stored in IndexedDB;
session references determine which snapshots can be restored.
