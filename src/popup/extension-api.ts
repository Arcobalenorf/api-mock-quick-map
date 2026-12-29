import { t } from "../i18n";
import { parseHttpOrigin, readTabAddress } from "../shared/tab-address";
import type { PopupToBackgroundMessage } from "../shared/messages";
import type {
  CaptureOptions,
  CaptureState,
  DiscoveredRequest,
  MockRuntimeState,
  MockRule,
  RuleRuntimeStats,
  RuntimeDiagnostic,
  StoredRuleState,
  MockScenario,
  TemporaryDuration,
} from "../shared/types";
import { BUILD_VERSION, RELOAD_REQUIRED } from "../shared/messages";
import { isBackgroundResponse, type ReplyFor } from "../shared/message-guards";
import type { RequestContext } from "../domain/rule-matcher";
import type { RuntimeInspection } from "../domain/runtime-inspection";

export async function inspectRuntimeMatch(
  tabId: number,
  request: Omit<RequestContext, "pageOrigin">,
): Promise<RuntimeInspection> {
  const response = await sendBackgroundMessage({ type: "INSPECT_RUNTIME_MATCH", tabId, request });
  return response.inspection;
}

export async function duplicateScenario(
  scenarioId: string,
  expectedRevision: number,
  copyName: string,
): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({
    type: "DUPLICATE_SCENARIO",
    scenarioId,
    expectedRevision,
    copyName,
  });
  return response.ruleState;
}

export interface ActiveTab {
  id: number;
  label: string;
  url: string | null;
  origin: string | null;
  debuggerAccess: boolean;
  debuggerAccessReason: string | null;
}

export async function getActiveTab(): Promise<ActiveTab> {
  const currentWindow = await chrome.windows.getCurrent();
  if (currentWindow.id === undefined) {
    throw new Error(t("无法获取 Popup 所属浏览器窗口"));
  }
  const response = await sendBackgroundMessage({
    type: "GET_PANEL_TARGET",
    windowId: currentWindow.id,
  });
  return getTabById(response.targetTabId);
}

export async function bindPanelTarget(
  windowId: number,
  tabId: number,
  expectedOrigin: string,
): Promise<void> {
  const response = await sendBackgroundMessage({
    type: "BIND_PANEL_TARGET",
    windowId,
    tabId,
    expectedOrigin,
  });
  if (response.targetTabId !== tabId) throw new Error(t("当前网页未连接，请重试"));
}

export async function getTabById(tabId: number, knownOrigin?: string | null): Promise<ActiveTab> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.id === undefined) {
    throw new Error(t("标签页缺少有效 ID"));
  }
  // Request-list updates within one document need no debugger discovery.
  const targetUrl = tab.url ?? knownOrigin ?? (await readTabAddress(tab));
  const access = getDebuggerAccess(targetUrl);
  return {
    id: tab.id,
    label: getTabLabel(targetUrl),
    url: targetUrl ?? null,
    origin: parseHttpOrigin(targetUrl),
    debuggerAccess: access.allowed,
    debuggerAccessReason: access.reason,
  };
}

export interface DebuggerAccess {
  allowed: boolean;
  reason: string | null;
}

export function getDebuggerAccess(url: string | undefined): DebuggerAccess {
  if (url === undefined) {
    return { allowed: false, reason: "无法读取网页地址，请在目标网页点击一次扩展图标授权" };
  }

  try {
    const protocol = /^(?:chrome-extension|chrome|edge):$/.test(url) ? url : new URL(url).protocol;
    if (protocol === "http:" || protocol === "https:") {
      return { allowed: true, reason: null };
    }
    if (protocol === "chrome-extension:") {
      return {
        allowed: false,
        reason: "Chrome 不允许插件访问其他扩展页面",
      };
    }
    if (protocol === "chrome:" || protocol === "edge:") {
      return {
        allowed: false,
        reason: "Chrome 内部页面不支持请求记录和 Mock",
      };
    }
  } catch {
    return { allowed: false, reason: "当前标签页地址无效" };
  }

  return { allowed: false, reason: "当前仅支持 HTTP 和 HTTPS 页面" };
}

export async function applyTemporary(
  tabId: number,
  expectedOrigin: string,
  rule: MockRule,
  duration: TemporaryDuration,
) {
  const response = await sendBackgroundMessage({
    type: "APPLY_TEMPORARY",
    tabId,
    expectedOrigin,
    rule,
    duration,
  });
  return response.mockState;
}

export async function clearTemporary(tabId: number, expectedOrigin: string, ruleId?: string) {
  await sendBackgroundMessage({ type: "CLEAR_TEMPORARY", tabId, expectedOrigin, ruleId });
}

export async function getNetworkActivity(tabId: number) {
  const response = await sendBackgroundMessage({ type: "GET_NETWORK_ACTIVITY", tabId });
  return response.activity;
}

export async function getDiscoveredRequests(tabId: number, history = false): Promise<DiscoveredRequest[]> {
  const response = await sendBackgroundMessage({
    type: history ? "GET_REQUEST_HISTORY" : "GET_DISCOVERED_REQUESTS",
    tabId,
  });
  return response.requests;
}

export async function clearDiscoveredRequests(tabId: number): Promise<void> {
  await sendBackgroundMessage({ type: "CLEAR_DISCOVERED_REQUESTS", tabId });
}

export async function getCaptureState(tabId: number): Promise<CaptureState> {
  const response = await sendBackgroundMessage({ type: "GET_CAPTURE_STATE", tabId });
  return response.state;
}

export async function setCaptureState(
  tabId: number,
  enabled: boolean,
  expectedOrigin?: string,
  activeWindowId?: number,
): Promise<CaptureState> {
  const response = await sendBackgroundMessage({
    type: "SET_CAPTURE_STATE",
    tabId,
    enabled,
    expectedOrigin,
    activeWindowId,
  });
  return response.state;
}

export async function setCaptureOptions(
  tabId: number,
  expectedOrigin: string,
  options: CaptureOptions,
): Promise<CaptureState> {
  const response = await sendBackgroundMessage({
    type: "SET_CAPTURE_OPTIONS",
    tabId,
    expectedOrigin,
    options,
  });
  return response.state;
}

export async function getMockState(tabId: number): Promise<MockRuntimeState> {
  const response = await sendBackgroundMessage({ type: "GET_MOCK_STATE", tabId });
  return response.mockState;
}

export async function setMockState(
  tabId: number,
  enabled: boolean,
  expectedOrigin?: string,
): Promise<MockRuntimeState> {
  const response = await sendBackgroundMessage({ type: "SET_MOCK_STATE", tabId, enabled, expectedOrigin });
  return response.mockState;
}

export async function getRuleStats(tabId: number): Promise<RuleRuntimeStats> {
  const response = await sendBackgroundMessage({ type: "GET_RULE_STATS", tabId });
  return response.stats;
}

export async function getRules(): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({ type: "GET_RULES" });
  if (
    chrome.runtime.id &&
    (response.buildVersion !== BUILD_VERSION || chrome.runtime.getManifest().version !== BUILD_VERSION)
  )
    throw new Error(RELOAD_REQUIRED);
  return response.ruleState;
}

export async function saveRule(rule: MockRule, expectedRevision: number): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({
    type: "SAVE_RULE",
    rule,
    expectedRevision,
  });
  return response.ruleState;
}

export async function applyDefaults(
  tabId: number,
  expectedOrigin: string,
  expectedRevision: number,
): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({
    type: "APPLY_DEFAULTS",
    tabId,
    expectedOrigin,
    expectedRevision,
  });
  return response.ruleState;
}

export async function applyRule(
  rule: MockRule,
  expectedRevision: number,
  tabId: number,
  expectedOrigin: string,
): Promise<{
  ruleState: StoredRuleState;
  applied: boolean;
  error: string | null;
}> {
  const response = await sendBackgroundMessage({
    type: "APPLY_RULE",
    rule,
    expectedRevision,
    tabId,
    expectedOrigin,
  });
  return { ruleState: response.ruleState, applied: response.applied, error: response.applyError ?? null };
}

export async function saveScenario(
  scenario: MockScenario,
  expectedRevision: number,
): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({ type: "SAVE_SCENARIO", scenario, expectedRevision });
  return response.ruleState;
}
export async function removeScenario(scenarioId: string, expectedRevision: number): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({ type: "REMOVE_SCENARIO", scenarioId, expectedRevision });
  return response.ruleState;
}
export async function applyScenario(
  scenarioId: string,
  tabId: number,
  expectedOrigin: string,
): Promise<void> {
  const response = await sendBackgroundMessage({ type: "APPLY_SCENARIO", scenarioId, tabId, expectedOrigin });
  if (!response.applied) throw new Error(response.applyError ?? t("场景未应用"));
}
export async function importBundle(bundle: unknown, expectedRevision: number): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({ type: "IMPORT_BUNDLE", bundle, expectedRevision });
  return response.ruleState;
}

export async function removeRule(ruleId: string, expectedRevision: number): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({
    type: "REMOVE_RULE",
    ruleId,
    expectedRevision,
  });
  return response.ruleState;
}

export async function setRuleEnabled(
  ruleId: string,
  enabled: boolean,
  expectedRevision: number,
): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({
    type: "SET_RULE_ENABLED",
    ruleId,
    enabled,
    expectedRevision,
  });
  return response.ruleState;
}

export async function duplicateRule(
  ruleId: string,
  expectedRevision: number,
  copyName: string,
): Promise<StoredRuleState> {
  const response = await sendBackgroundMessage({
    type: "DUPLICATE_RULE",
    ruleId,
    copyName,
    expectedRevision,
  });
  return response.ruleState;
}

export async function getRuntimeDiagnostics(tabId: number): Promise<RuntimeDiagnostic[]> {
  const response = await sendBackgroundMessage({ type: "GET_RUNTIME_DIAGNOSTICS", tabId });
  return response.diagnostics;
}

export async function clearRuntimeDiagnostics(tabId: number): Promise<void> {
  await sendBackgroundMessage({ type: "CLEAR_RUNTIME_DIAGNOSTICS", tabId });
}

async function sendBackgroundMessage<M extends PopupToBackgroundMessage>(
  message: M,
): Promise<ReplyFor<M["type"]>> {
  const response: unknown = await chrome.runtime.sendMessage(message);
  if (!isBackgroundResponse<M["type"]>(response, message.type)) {
    throw new Error(t("后台服务返回了无效数据"));
  }
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response;
}

function getTabLabel(url: string | undefined): string {
  if (url === undefined) {
    return "当前标签页";
  }

  try {
    return new URL(url).host || "当前标签页";
  } catch {
    return "当前标签页";
  }
}
