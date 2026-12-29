import { version as packageVersion } from "../../package.json";

import type {
  TemporaryDuration,
  CaptureOptions,
  NetworkActivity,
  CaptureState,
  DiscoveredRequest,
  MockRuntimeState,
  MockRule,
  RuleRuntimeStats,
  RuntimeDiagnostic,
  StoredRuleState,
  MockScenario,
} from "./types";
import type { RequestContext } from "../domain/rule-matcher";
import type { RuntimeInspection } from "../domain/runtime-inspection";

export const BUILD_VERSION = packageVersion.replace(/^(\d+\.\d+)\.0$/, "$1");
export const RELOAD_REQUIRED = "检测到插件更新，请重新加载插件后再编辑规则";

export interface GetDiscoveredRequestsMessage {
  type: "GET_DISCOVERED_REQUESTS";
  tabId: number;
}

export interface GetPanelTargetMessage {
  type: "GET_PANEL_TARGET";
  windowId: number;
}

export interface ClearDiscoveredRequestsMessage {
  type: "CLEAR_DISCOVERED_REQUESTS";
  tabId: number;
}

export interface GetCaptureStateMessage {
  type: "GET_CAPTURE_STATE";
  tabId: number;
}

export interface SetCaptureStateMessage {
  type: "SET_CAPTURE_STATE";
  tabId: number;
  enabled: boolean;
  expectedOrigin?: string;
  activeWindowId?: number;
}

export interface GetMockStateMessage {
  type: "GET_MOCK_STATE";
  tabId: number;
}

export interface SetMockStateMessage {
  type: "SET_MOCK_STATE";
  tabId: number;
  enabled: boolean;
  expectedOrigin?: string;
}

export interface GetRuleStatsMessage {
  type: "GET_RULE_STATS";
  tabId: number;
}

export interface GetRulesMessage {
  type: "GET_RULES";
}

export interface SaveRuleMessage {
  type: "SAVE_RULE";
  rule: MockRule;
  expectedRevision: number;
}

export interface ApplyRuleMessage {
  type: "APPLY_RULE";
  tabId: number;
  expectedOrigin: string;
  rule: MockRule;
  expectedRevision: number;
}

export type ScenarioCommand =
  | { type: "DUPLICATE_SCENARIO"; scenarioId: string; copyName?: string; expectedRevision: number }
  | { type: "SAVE_SCENARIO"; scenario: MockScenario; expectedRevision: number }
  | { type: "REMOVE_SCENARIO"; scenarioId: string; expectedRevision: number }
  | { type: "APPLY_SCENARIO"; scenarioId: string; tabId: number; expectedOrigin: string }
  | { type: "IMPORT_BUNDLE"; bundle: unknown; expectedRevision: number };

export interface RemoveRuleMessage {
  type: "REMOVE_RULE";
  ruleId: string;
  expectedRevision: number;
}

export interface SetRuleEnabledMessage {
  type: "SET_RULE_ENABLED";
  ruleId: string;
  enabled: boolean;
  expectedRevision: number;
}

export interface DuplicateRuleMessage {
  type: "DUPLICATE_RULE";
  copyName?: string;
  ruleId: string;
  expectedRevision: number;
}

export interface GetRuntimeDiagnosticsMessage {
  type: "GET_RUNTIME_DIAGNOSTICS";
  tabId: number;
}

export interface ClearRuntimeDiagnosticsMessage {
  type: "CLEAR_RUNTIME_DIAGNOSTICS";
  tabId: number;
}

export interface NetworkRequestUpdatedMessage {
  type: "NETWORK_REQUEST_UPDATED";
  tabId: number;
}

export interface CaptureStateChangedMessage {
  type: "CAPTURE_STATE_CHANGED";
  tabId: number;
  state: CaptureState;
}

export interface MockStateChangedMessage {
  type: "MOCK_STATE_CHANGED";
  tabId: number;
  state: MockRuntimeState;
}

export interface RuleStatsChangedMessage {
  type: "RULE_STATS_CHANGED";
  tabId: number;
  stats: RuleRuntimeStats;
}

export interface RulesChangedMessage {
  type: "RULES_CHANGED";
  state: StoredRuleState;
}

export interface RuntimeDiagnosticsChangedMessage {
  type: "RUNTIME_DIAGNOSTICS_CHANGED";
  tabId: number;
  diagnostics: RuntimeDiagnostic[];
}

export interface ActionTargetChangedMessage {
  type: "ACTION_TARGET_CHANGED";
  tabId: number;
  windowId: number;
}

export type PopupToBackgroundMessage =
  | {
      type: "APPLY_TEMPORARY";
      tabId: number;
      expectedOrigin: string;
      rule: MockRule;
      duration: TemporaryDuration;
    }
  | { type: "CLEAR_TEMPORARY"; tabId: number; expectedOrigin: string; ruleId?: string }
  | { type: "GET_REQUEST_HISTORY"; tabId: number }
  | { type: "GET_NETWORK_ACTIVITY"; tabId: number }
  | { type: "INSPECT_RUNTIME_MATCH"; tabId: number; request: Omit<RequestContext, "pageOrigin"> }
  | GetPanelTargetMessage
  | { type: "BIND_PANEL_TARGET"; tabId: number; windowId: number; expectedOrigin: string }
  | GetDiscoveredRequestsMessage
  | ClearDiscoveredRequestsMessage
  | GetCaptureStateMessage
  | SetCaptureStateMessage
  | { type: "SET_CAPTURE_OPTIONS"; tabId: number; expectedOrigin: string; options: CaptureOptions }
  | GetMockStateMessage
  | SetMockStateMessage
  | GetRuleStatsMessage
  | GetRulesMessage
  | SaveRuleMessage
  | ApplyRuleMessage
  | { type: "APPLY_DEFAULTS"; tabId: number; expectedOrigin: string; expectedRevision: number }
  | ScenarioCommand
  | RemoveRuleMessage
  | SetRuleEnabledMessage
  | DuplicateRuleMessage
  | GetRuntimeDiagnosticsMessage
  | ClearRuntimeDiagnosticsMessage;

export type TemporaryResultMessage =
  | { type: "TEMPORARY_RESULT"; tabId: number; active: boolean; error?: never }
  | { type: "TEMPORARY_RESULT"; tabId: number; error: string; active?: never };

export type BackgroundToPopupMessage =
  | TemporaryResultMessage
  | NetworkRequestUpdatedMessage
  | CaptureStateChangedMessage
  | MockStateChangedMessage
  | RuleStatsChangedMessage
  | RulesChangedMessage
  | RuntimeDiagnosticsChangedMessage
  | ActionTargetChangedMessage;

export interface DiscoveredRequestsResponse {
  ok: true;
  requests: DiscoveredRequest[];
}

export interface ActionTargetResponse {
  ok: true;
  targetTabId: number;
}

export interface CaptureStateResponse {
  ok: true;
  state: CaptureState;
}

export interface MockStateResponse {
  ok: true;
  mockState: MockRuntimeState;
}

export interface RuleStatsResponse {
  ok: true;
  stats: RuleRuntimeStats;
}

export interface RuleStateResponse {
  ok: true;
  buildVersion?: string;
  ruleState: StoredRuleState;
  applied?: boolean;
  applyError?: string | null;
}

export interface RuntimeDiagnosticsResponse {
  ok: true;
  diagnostics: RuntimeDiagnostic[];
}

export interface BackgroundErrorResponse {
  ok: false;
  error: string;
}

export type BackgroundResponse =
  | { ok: true; activity: NetworkActivity[] }
  | { ok: true; inspection: RuntimeInspection }
  | ActionTargetResponse
  | DiscoveredRequestsResponse
  | CaptureStateResponse
  | MockStateResponse
  | RuleStatsResponse
  | RuleStateResponse
  | RuntimeDiagnosticsResponse
  | BackgroundErrorResponse;
