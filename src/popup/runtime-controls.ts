import { matchesPageScope } from "../domain/rule-matcher";
import { t } from "../i18n";
import type { CaptureOptions } from "../shared/types";
import {
  applyDefaults,
  applyScenario,
  getTabById,
  setCaptureOptions,
  setCaptureState,
  setMockState,
  type ActiveTab,
} from "./extension-api";
import type { Workspace } from "./use-workspace";

type RuntimeWorkspace = Pick<
  Workspace,
  "activeTab" | "rules" | "capture" | "ruleRevision" | "runRuntimeChange" | "setActiveTab" | "acceptRuleState"
>;

export function createRuntimeControls(
  workspace: RuntimeWorkspace,
  notify: (toast: { tone: "success" | "warning"; message: string }) => void,
) {
  const { runRuntimeChange, capture, activeTab, rules, ruleRevision } = workspace;
  const enabledCount = rules.filter(
    (rule) => rule.enabled && matchesPageScope(rule, activeTab?.origin ?? null),
  ).length;

  async function verifyTarget(
    tab: ActiveTab,
    isCurrent: () => boolean,
    fallback: string,
    checkOrigin = true,
  ) {
    if (!tab.debuggerAccess) return;
    const current = await getTabById(tab.id);
    if (!isCurrent()) return;
    if (checkOrigin && current.origin !== tab.origin)
      throw new Error(t("目标页面已变化，请点击顶部刷新绑定"));
    if (!current.debuggerAccess) throw new Error(current.debuggerAccessReason ?? fallback);
    workspace.setActiveTab(current);
    return current;
  }

  function toggleCapture(enabled: boolean, reload = false) {
    return runRuntimeChange("capture", async (tab, change) => {
      const target = await verifyTarget(tab, change.isCurrent, t("当前标签页无法启用响应捕获"));
      if (!target) return;
      const state = change.finishCapture(
        await setCaptureState(target.id, enabled, target.origin ?? undefined),
      );
      if (!reload || !state?.enabled || !state.connected) return;

      const current = await getTabById(target.id);
      const latest = change.currentCapture();
      if (change.isCurrent() && current.origin === target.origin && latest.enabled && latest.connected) {
        await chrome.tabs.reload(target.id, { bypassCache: true });
      }
    });
  }

  function changeOption(key: keyof CaptureOptions, value: boolean) {
    return runRuntimeChange("capture", async (tab, change) => {
      if (!tab.origin || !capture.options) return;
      change.finishCapture(await setCaptureOptions(tab.id, tab.origin, { ...capture.options, [key]: value }));
    });
  }

  function toggleMock(enabled: boolean) {
    return runRuntimeChange("mock", async (tab, change) => {
      // Stopping a previous session must remain possible after navigation.
      const target = await verifyTarget(tab, change.isCurrent, t("当前标签页无法运行 Mock"), enabled);
      if (!target) return;
      const state = change.finishMock(await setMockState(target.id, enabled, target.origin ?? undefined));
      if (!state || state.enabled !== enabled) return;
      const idle = enabled && !Object.keys(state.loadedRules ?? {}).length;
      notify({
        tone: idle ? "warning" : "success",
        message: idle ? t("Mock 已运行，但当前没有启用规则") : enabled ? t("Mock 已运行") : t("Mock 已停止"),
      });
    });
  }

  function loadDefaults() {
    return runRuntimeChange("mock", async (tab, change) => {
      if (!tab.origin) return;
      const next = await applyDefaults(tab.id, tab.origin, ruleRevision);
      workspace.acceptRuleState(next);
      if (change.isCurrent())
        notify({ tone: "success", message: t("已在当前 Tab 加载 {0} 条规则", enabledCount) });
    });
  }

  function loadScenario(id: string) {
    return runRuntimeChange("mock", async (tab, change) => {
      if (!tab.origin) return;
      await applyScenario(id, tab.id, tab.origin);
      if (change.isCurrent()) notify({ tone: "success", message: t("已应用场景最新版本") });
    });
  }

  return { enabledCount, loadDefaults, loadScenario, changeOption, toggleCapture, toggleMock };
}
