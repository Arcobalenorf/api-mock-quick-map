# Architecture

## Response editing and capture

`TemporaryRules` overlays the installed Tab snapshot. Reservations happen synchronously before delays, so concurrent requests cannot oversubscribe a trial. Expiration, replacement and removal change the inspection identity. A temporary-only run starts with an empty base and never persists an instruction to enable the saved rules. Pending response edits keep the transient session alive until they finish.

A matching live edit continues the request with response interception enabled. `FetchInterceptor` holds the chosen version under a Tab, generation, child session and request ID. At the second pause, `interception/live-response.ts` validates the response, reads the complete body, applies `domain/json-patch.ts` and rebuilds the response with the original status. The capture pipeline associates the original and edited snapshots with the same call. Explicit edit failures resume the paused response or fail it under strict mode. An unknown command result shuts down interception. Preflights with a possible live edit go to the server.

`NetworkRequestStore` maintains both bounded session aggregates and a separate volatile timeline of individual calls. `domain/replay.ts` maps selected calls to disabled default rules and a strict scenario, using existing sequence and import validation. `StreamMonitor` keeps only connection metadata, with query strings and fragments removed. The diagnostics view counts cache and body availability from the retained rows. Recording options are applied to the root and child targets, reset when recording ends, and never clear the browser cache.

The independent workspace binds to its explicit tab ID and keeps its editor draft separate. On hydration, the panel checks the background build version before editing to prevent an old worker from silently stripping new fields after an unpacked update.

## Network sessions

The root debugger session owns the Tab. ChildTargets uses filtered, recursive auto-attach. Dedicated workers report Network events in their own session and Fetch pauses on the owning frame. The pipeline correlates worker pauses by Tab, parent, request ID and URL in either event order. Child cleanup retires pending requests and delays. A resume deadline keeps a child from waiting indefinitely during setup.

Capture options live for one recording connection. History retention affects completed records only. A new document still invalidates pending callbacks. Cross-origin navigation clears the list and stops both modes. The storage queue coalesces pending writes per Tab, with explicit clear barriers. The byte budget reserves metadata before allocating bodies.

APPLY_DEFAULTS validates the page and repository revision and replaces the execution snapshot without mutating the rule library. Applying an individual rule still updates the selected rule in the current set.

## Layers

```text
Side Panel views / editor
  -> useWorkspace (hydration, target guard, monotonic rule revisions, subscriptions)
  -> typed commands
  -> TabOperationCoordinator / TabLifecycleService (per-Tab barriers and generations)
  -> RuleApplicationService (serialized document save / publish; scoped application)
       -> MockRuleRepository (schema validation, conflicts, revisions, migration)
       -> TabScenarioStore (immutable per-Tab snapshots and session references)
       -> TabRuntimeController (desired / actual, phases, navigation and recovery)
  -> DebuggerResponseCapture
       -> DebuggerSessionManager (canonical tabId and verified ownership)
       -> ChildTargets (flattened worker / iframe sessions)
       -> NetworkCapturePipeline -> NetworkRequestStore
       -> FetchInterceptor -> RuleSnapshot -> fulfill / fail / continue
```

`domain/` has no Chrome dependencies. The matching inspector and runtime use the
same match explanations. `RuleSnapshot` clones configuration on installation and
returns an execution plan carrying the rule revision and variant. Its sequence
cursor advances only for matched actual requests, never preflights.

`FetchInterceptor` owns protocol execution, CORS, cancellation and command deadlines.
It accepts immutable per-Tab snapshots, deduplicates concurrent paused events, and
keeps an existing request bound to its selected response when a scene changes.
Only explicit command rejection may lead to a fallback command. An unconfirmed
command times out into session shutdown because Chrome may already have executed it.
Stale interception IDs during disable/navigation are treated as released requests.

## Lifecycle coordination

Application commands and lifecycle cleanup share a per-Tab queue. Navigation,
Mock stop and external detach invalidate older scopes synchronously. Cleanup
barriers always finish before a newer apply can install its snapshot. The runtime
controller's internal queue reserves complete persistence/detach transitions
before awaiting storage, while operation scopes are checked at each application
commit boundary. Closing a Tab prevents later queued work from reviving it.

CDP pending requests retain a separate session generation. Cancellation is
monotonic, old request IDs cannot collide with a reconnected session, and cancelled
commands cannot report hits or invoke fatal cleanup against a newer session.
Snapshot references published during cancellation are rolled back before releasing
the store queue.

Each active capture session has a token. A navigation, detach or tab closure
invalidates the corresponding tokens and drops pending records. A late body read
checks its token before touching stored history or any Mock marker, even when
Chrome has already reused that request ID. Closed tabs need no permanent entries.

For a worker request, Fetch can pause on the parent frame. The capture pipeline
checks the tab, parent session, network ID and URL. An early parent marker can
belong to one worker. If multiple pending workers match, the pipeline keeps the
individual requests, skips attribution and emits a diagnostic. This prevents a
live response or rule name from being assigned to the wrong request.

## Side panel and workbench

- `shared/messages.ts` defines commands and events. `shared/message-guards.ts` maps every command to a validator and infers its reply type. `popup/extension-api.ts` checks incoming replies before passing data to the UI.
- `popup/use-workspace.ts` owns the target tab, request reads, runtime events and rule revisions. It invalidates pending actions on a target change. A newer state event also wins over an older reply from the same tab.
- `popup/runtime-controls.ts` validates the current page before starting recording or Mock. It checks the address and recording state again before an explicit page reload.
- `popup/request-filter.ts` scans each request once. Aggregates group favorites first, while individual calls keep their original order.
- `popup/editor-model.ts` handles variant updates and save modes. `popup/use-editor-draft.ts` and `popup/editor-draft-store.ts` coordinate pending saves with the stored draft. If the editor closes during a save, subsequent edits retain the newly saved revision as their baseline.

## State ownership

- Runtime inspection reads the exact `RuleSnapshot` held by `FetchInterceptor`, using its current sequence cursor without advancing it. Results contain rule metadata and match explanations, never response Bodies. Every snapshot installation receives a new identity; the panel discards results when that identity, Tab context, input or connection changes.
- The runtime summary compares saved revisions and scene membership/variants against the installed snapshot. Stopped snapshots remain selectable for recovery but are never reported as active rules.
- Scene duplication is a revision-checked repository mutation. Copies retain independent selection arrays while referencing existing rules. Selective export validates the selected scenes and includes each referenced rule once in the existing portable bundle format.

- The worker is the only writer of saved rules and scenarios.
- `RuleApplicationService` serializes persistence and snapshot publication, not
  just storage writes. Adapter revisions reject late older global snapshots.
- Navigation invalidates stored Tab snapshots independently of runtime switch state, and startup checks the snapshot Origin again. Snapshot saves and removals are serialized.
- A rule has a page Origin independently of its API Origin. Legacy rules retain an
  explicit unscoped value; migration never infers a page from an API hostname.
- A Tab scenario is a frozen set of rules. Saving a rule does not modify installed
  scenes. Applying a rule merges it into that Tab's snapshot; applying a scenario
  replaces the complete snapshot in a synchronous in-memory operation after durable
  persistence succeeds. Other Tabs retain their snapshots.
- The editor owns drafts. The repository preserves the original captured snapshot
  on subsequent saves and increments the individual rule version.
- Store-wide expected revision still guards writes. Concurrent edits fail visibly
  instead of silently overwriting another window.
- UI hydration and request refreshes are guarded by target generations. Controls
  are disabled while binding a new target. Session binding changes are observed
  through both runtime messages and storage notifications.
- The panel belongs to its window. Activation offers a switch and never starts recording by itself. `ActionTargetManager` validates the selected tab in that window before storing a new binding. A request to record also checks the window and origin immediately before starting. Standalone workbenches ignore panel binding changes.
- When a navigation has no visible tab URL, the background holds early capture and Fetch events until the selected page origin resolves. A different or unknown origin cannot use the previous document’s rules. A subsequent navigation supersedes the check.

## Storage

| Data | Storage | Budget / lifetime |
| --- | --- | --- |
| Rules, variants, scenarios, original response snapshots | IndexedDB `api-mock-documents/documents`, key `rules` | schema v4; 2 MB per response; 32 MiB total document |
| Per-Tab execution snapshots | Same IndexedDB store, versioned `tabScenario:` keys | Session references in `storage.session`; replaced snapshots deleted |
| Legacy rules | `storage.local/mockRuleState` | Retained migration backup; no longer the active document |
| Requests | `storage.session` | 150 per Tab; 3 MiB per Tab; 4 MiB total |
| Individual calls | Service worker memory | 250 calls or 8 MiB per Tab, 1,500 calls or 24 MiB total |
| Trial rules | Service worker memory | 12 rules, capped at 8 MiB per Tab |
| Recent trial draft | Current panel memory | Last edited trial in that view |
| Endpoint stars and aliases | `storage.local` | Per-page method, API origin, path and GraphQL operation |
| Editor drafts | `storage.session` | schema v2; 4 MiB draft/baseline pair budget |
| Runtime preferences / binding / diagnostics | `storage.session` | Browser session; bounded diagnostics |

Startup restores scenario references, migrates or loads rules, and reconciles saved
runtime preferences before accepting commands. Orphaned Tab snapshot documents
are collected on startup. Worker restarts can adopt an existing attachment only if
Chrome accepts an ownership-checking read command. Another debugger is never detached.

## Invariants and verification

1. Both runtime modes default off; unsaved rules never reach the repository.
2. Apply validates the exact Tab Origin before and after loading/starting. Partial
   success returns the saved revision, so connection failure can be retried.
3. New rules are scoped to their creating page, including cross-origin APIs.
4. Rule creation uses the latest real LIVE response and stores an immutable copy.
5. Query duplicate multiplicity is retained; ordering is ignored. Body predicates
   distinguish number/string/null and only traverse own JSON properties.
6. Rules in a scene may not have ambiguous overlapping match ranges.
7. An old session cannot change a new document's requests or response snapshots.
8. Superseded runtime operations cannot re-persist enabled preferences after navigation.
9. Delayed requests release on stop, and no commands are sent to a known detached session.
10. Compact bundle exports use the 32 MiB document budget plus a 1 MiB file envelope; the repository rechecks the merged state. Imports validate all rules and scene references before one atomic write; new
    IDs and disabled defaults keep imports separate from existing configuration.
11. Higher schemas are rejected without overwriting stored data.
12. The extension does not modify page DOM or request broad host permissions.

Unit tests cover matching, sequences, immutable snapshots, concurrency, cancellation,
command timeout, strict fallback, revisions, source preservation, imports, migrations
and debugger ownership. Browser tests cover the complete user flow, real response
replacement and independent Tab scenes. The adapter reports streaming and DevTools
coexistence as unsupported; proxy and remote collaboration remain future engines.

## Localization

Chrome reads extension metadata from `public/_locales/`. The panel and workbench share an origin, so they can use a local preference and the browser’s storage event. They load the selected language from the extension package before rendering. A React subscription updates the open views and CodeMirror controls without replacing the editor.

The UI uses Simplified Chinese source messages as keys. Only application-owned text goes through translation. Background messages stay stable for diagnostics and version checks. The UI resolves known diagnostic templates separately from their arguments. Request data, JSON tokens and saved names retain their original values. See [the translation guide](./docs/localization.md) for the workflow.
