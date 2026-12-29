import type {
  ActionTargetResponse,
  BackgroundErrorResponse,
  BackgroundResponse,
  BackgroundToPopupMessage,
  CaptureStateResponse,
  DiscoveredRequestsResponse,
  MockStateResponse,
  PopupToBackgroundMessage,
  RuleStateResponse,
  RuleStatsResponse,
  RuntimeDiagnosticsResponse,
} from "./messages";
import { parseHttpOrigin } from "./tab-address";
import { TEMPORARY_DURATIONS, type CaptureOptions, type RuleRuntimeStats } from "./types";
import {
  isHeaderMap,
  isNonNegativeInteger,
  isNullableNumber,
  isNullableString,
  isRecord,
} from "./value-guards";

const hasName = (value: unknown) => typeof value === "string" && value.trim().length > 0;
const isOrigin = (value: unknown) => typeof value === "string" && parseHttpOrigin(value) === value;

function isCaptureOptions(value: unknown): value is CaptureOptions {
  return (
    isRecord(value) &&
    typeof value.preserveLog === "boolean" &&
    typeof value.bypassServiceWorker === "boolean" &&
    typeof value.disableCache === "boolean"
  );
}

// Check the message envelope here. Rule, scenario and import normalization
// belongs to the domain and repository, which can report field-specific errors.
export function isPopupToBackgroundMessage(value: unknown): value is PopupToBackgroundMessage {
  if (!isRecord(value)) return false;
  const validRevision = isNonNegativeInteger(value.expectedRevision);
  const { tabId } = value;
  const validTab = isNonNegativeInteger(tabId);
  switch (value.type) {
    case "GET_RULES":
      return true;
    case "GET_PANEL_TARGET":
      return isNonNegativeInteger(value.windowId);
    case "BIND_PANEL_TARGET":
      return validTab && tabId > 0 && isNonNegativeInteger(value.windowId) && isOrigin(value.expectedOrigin);
    case "GET_REQUEST_HISTORY":
    case "GET_NETWORK_ACTIVITY":
    case "GET_DISCOVERED_REQUESTS":
    case "CLEAR_DISCOVERED_REQUESTS":
    case "GET_CAPTURE_STATE":
    case "GET_MOCK_STATE":
    case "GET_RULE_STATS":
    case "GET_RUNTIME_DIAGNOSTICS":
    case "CLEAR_RUNTIME_DIAGNOSTICS":
      return validTab;
    case "SET_CAPTURE_STATE":
    case "SET_MOCK_STATE":
      return (
        validTab &&
        typeof value.enabled === "boolean" &&
        (value.expectedOrigin === undefined || isOrigin(value.expectedOrigin)) &&
        (value.activeWindowId === undefined ||
          (value.type === "SET_CAPTURE_STATE" &&
            isNonNegativeInteger(value.activeWindowId) &&
            value.expectedOrigin !== undefined))
      );
    case "SET_CAPTURE_OPTIONS":
      return validTab && isOrigin(value.expectedOrigin) && isCaptureOptions(value.options);
    case "APPLY_TEMPORARY":
      return (
        validTab &&
        isOrigin(value.expectedOrigin) &&
        isRecord(value.rule) &&
        TEMPORARY_DURATIONS.some((duration) => duration === value.duration)
      );
    case "CLEAR_TEMPORARY":
      return (
        validTab && isOrigin(value.expectedOrigin) && (value.ruleId === undefined || hasName(value.ruleId))
      );
    case "INSPECT_RUNTIME_MATCH": {
      const { request } = value;
      return (
        validTab &&
        isRecord(request) &&
        typeof request.method === "string" &&
        typeof request.url === "string" &&
        (request.body === undefined || isNullableString(request.body)) &&
        (request.headers === undefined || isHeaderMap(request.headers))
      );
    }
    case "APPLY_RULE":
      return validTab && validRevision && isOrigin(value.expectedOrigin) && isRecord(value.rule);
    case "APPLY_DEFAULTS":
      return validTab && validRevision && isOrigin(value.expectedOrigin);
    case "APPLY_SCENARIO":
      return validTab && isOrigin(value.expectedOrigin) && hasName(value.scenarioId);
    case "SAVE_RULE":
      return validRevision && isRecord(value.rule);
    case "SAVE_SCENARIO":
      return validRevision && isRecord(value.scenario);
    case "SET_RULE_ENABLED":
      return validRevision && hasName(value.ruleId) && typeof value.enabled === "boolean";
    case "REMOVE_RULE":
      return validRevision && hasName(value.ruleId);
    case "REMOVE_SCENARIO":
      return validRevision && hasName(value.scenarioId);
    case "DUPLICATE_RULE":
    case "DUPLICATE_SCENARIO":
      return (
        validRevision &&
        hasName(value.type === "DUPLICATE_RULE" ? value.ruleId : value.scenarioId) &&
        (value.copyName === undefined || hasName(value.copyName))
      );
    case "IMPORT_BUNDLE":
      return validRevision && isRecord(value.bundle);
    default:
      return false;
  }
}

function isRuntimeState(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    typeof value.enabled === "boolean" &&
    typeof value.connected === "boolean" &&
    isNullableString(value.targetOrigin) &&
    isNullableString(value.notice) &&
    (value.phase === undefined ||
      ["off", "connecting", "running", "restoring", "stopping", "failed"].some((p) => p === value.phase))
  );
}

function isCaptureState(value: unknown) {
  return (
    isRuntimeState(value) &&
    (value.responseBodyCapture === "debugger" || value.responseBodyCapture === "unavailable") &&
    (value.options === undefined || isCaptureOptions(value.options))
  );
}

function isMockState(value: unknown) {
  return (
    isRuntimeState(value) &&
    (value.adapter === "debugger-fetch" || value.adapter === "unavailable") &&
    (value.loadedRules === undefined || isRecord(value.loadedRules)) &&
    (value.temporary === undefined || Array.isArray(value.temporary))
  );
}

function isStoredRuleState(value: unknown) {
  return (
    isRecord(value) &&
    value.schemaVersion === 4 &&
    isNonNegativeInteger(value.revision) &&
    Array.isArray(value.rules) &&
    (value.scenarios === undefined || Array.isArray(value.scenarios))
  );
}

export function isRuleRuntimeStats(value: unknown): value is RuleRuntimeStats {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (stat) =>
        isRecord(stat) &&
        isNonNegativeInteger(stat.hitCount) &&
        isNonNegativeInteger(stat.failureCount) &&
        isNullableNumber(stat.lastHitAt) &&
        isNullableNumber(stat.lastFailedAt) &&
        isNullableString(stat.lastError),
    )
  );
}

export function isBackgroundToPopupMessage(value: unknown): value is BackgroundToPopupMessage {
  if (!isRecord(value)) return false;
  if (value.type === "RULES_CHANGED") return isStoredRuleState(value.state);
  if (!isNonNegativeInteger(value.tabId)) return false;
  switch (value.type) {
    case "ACTION_TARGET_CHANGED":
      return isNonNegativeInteger(value.windowId);
    case "NETWORK_REQUEST_UPDATED":
      return true;
    case "CAPTURE_STATE_CHANGED":
      return isCaptureState(value.state);
    case "MOCK_STATE_CHANGED":
      return isMockState(value.state);
    case "RULE_STATS_CHANGED":
      return isRuleRuntimeStats(value.stats);
    case "RUNTIME_DIAGNOSTICS_CHANGED":
      return Array.isArray(value.diagnostics);
    case "TEMPORARY_RESULT":
      return (
        typeof value.error === "string" || (value.error === undefined && typeof value.active === "boolean")
      );
    default:
      return false;
  }
}

type Command = PopupToBackgroundMessage["type"];
type Success = Extract<BackgroundResponse, { ok: true }>;

function success<T extends Success>(valid: (value: Record<string, unknown>) => boolean) {
  return (value: unknown): value is T => isRecord(value) && value.ok === true && valid(value);
}

const target = success<ActionTargetResponse>((value) => isNonNegativeInteger(value.targetTabId));
const requests = success<DiscoveredRequestsResponse>((value) => Array.isArray(value.requests));
const capture = success<CaptureStateResponse>((value) => isCaptureState(value.state));
const mock = success<MockStateResponse>((value) => isMockState(value.mockState));
const diagnostics = success<RuntimeDiagnosticsResponse>((value) => Array.isArray(value.diagnostics));
const rules = success<RuleStateResponse>(
  (value) =>
    isStoredRuleState(value.ruleState) &&
    (value.buildVersion === undefined || typeof value.buildVersion === "string"),
);
const applied = success<RuleStateResponse & { applied: boolean }>(
  (value) =>
    typeof value.applied === "boolean" &&
    (value.applyError === undefined || isNullableString(value.applyError)) &&
    isStoredRuleState(value.ruleState),
);

// Keep command coverage, runtime checks and the UI's inferred return types in
// one table. Adding a command without a corresponding validator fails tsc.
const replies = {
  GET_PANEL_TARGET: target,
  BIND_PANEL_TARGET: target,
  GET_DISCOVERED_REQUESTS: requests,
  GET_REQUEST_HISTORY: requests,
  CLEAR_DISCOVERED_REQUESTS: requests,
  GET_NETWORK_ACTIVITY: success<Extract<Success, { activity: unknown }>>((value) =>
    Array.isArray(value.activity),
  ),
  GET_CAPTURE_STATE: capture,
  SET_CAPTURE_STATE: capture,
  SET_CAPTURE_OPTIONS: capture,
  GET_MOCK_STATE: mock,
  SET_MOCK_STATE: mock,
  APPLY_TEMPORARY: mock,
  CLEAR_TEMPORARY: mock,
  GET_RULE_STATS: success<RuleStatsResponse>((value) => isRuleRuntimeStats(value.stats)),
  GET_RUNTIME_DIAGNOSTICS: diagnostics,
  CLEAR_RUNTIME_DIAGNOSTICS: diagnostics,
  INSPECT_RUNTIME_MATCH: success<Extract<Success, { inspection: unknown }>>(
    (value) =>
      isRecord(value.inspection) &&
      typeof value.inspection.connected === "boolean" &&
      Array.isArray(value.inspection.rules),
  ),
  APPLY_RULE: applied,
  APPLY_SCENARIO: applied,
  GET_RULES: rules,
  SAVE_RULE: rules,
  APPLY_DEFAULTS: rules,
  REMOVE_RULE: rules,
  SET_RULE_ENABLED: rules,
  DUPLICATE_RULE: rules,
  SAVE_SCENARIO: rules,
  REMOVE_SCENARIO: rules,
  DUPLICATE_SCENARIO: rules,
  IMPORT_BUNDLE: rules,
} satisfies Record<Command, (value: unknown) => value is Success>;

type Guarded<T> = T extends (value: unknown) => value is infer Result ? Result : never;
export type ReplyFor<C extends Command> = Guarded<(typeof replies)[C]>;

export function isBackgroundResponse<C extends Command>(
  value: unknown,
  command: C,
): value is ReplyFor<C> | BackgroundErrorResponse {
  if (isRecord(value) && value.ok === false) return typeof value.error === "string";
  return replies[command](value);
}
