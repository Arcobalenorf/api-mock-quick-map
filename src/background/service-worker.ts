import { TabOperationCoordinator } from "./tab-operation-coordinator";
import { TabLifecycleService } from "./tab-lifecycle-service";
import { RuleApplicationService } from "./rule-application-service";
import { TabScenarioStore } from "./tab-scenario-store";
import { normalizeMockRule } from "../shared/rule-validation";
import { matchesPageScope, rulesOverlap } from "../domain/rule-matcher";
import { isPopupToBackgroundMessage } from "../shared/message-guards";
import { BUILD_VERSION, type BackgroundResponse, type PopupToBackgroundMessage } from "../shared/messages";
import type { CaptureState, MockRuntimeState, RuntimeDiagnostic, RuleRuntimeStats } from "../shared/types";
import { MockRuleRepository } from "../storage/rule-repository";
import { DebuggerResponseCapture } from "./debugger-response-capture";
import { NetworkRequestStore } from "./network-request-store";
import { parseHttpOrigin, readTabAddress } from "../shared/tab-address";
import { ActionTargetManager, assertCurrentPage } from "./action-target-manager";
import { TabRuntimeController } from "./tab-runtime-controller";
import { RuntimePreferenceStore } from "./runtime-preference-store";
import { RuntimeDiagnosticsStore } from "./runtime-diagnostics-store";

const tabOperations = new TabOperationCoordinator();
const networkStore = new NetworkRequestStore();
const requestUpdateTimers = new Map<number, ReturnType<typeof setTimeout>>();
const pendingRequestCounts = new Map<number, number>();
// Do not route first requests through an old site's rules before checking a hidden URL.
const pageChecks = new Map<number, Promise<boolean>>();
const responseCapture: DebuggerResponseCapture = new DebuggerResponseCapture(networkStore, {
  onRequestsStored: scheduleRequestUpdate,
  pageCheck: (tabId) => pageChecks.get(tabId),
  onTemporaryChanged: temporaryChanged,
  onWarning: (tabId, message) => void recordDiagnostic(tabId, "CAPTURE_INCOMPLETE", message, null),
  getPageOrigin: (tabId) => runtimeController.getOrigin(tabId),
  isMockDesired: (tabId) => runtimeController.getDesired(tabId).mockEnabled,
});
// Never persist a transient-only runtime as an instruction to start the rule library.
const temporaryOnly = new Set<number>();
const temporaryUpdates = new Set<number>();
function temporaryChanged(tabId: number) {
  if (temporaryUpdates.has(tabId)) return;
  temporaryUpdates.add(tabId);
  queueMicrotask(() => {
    temporaryUpdates.delete(tabId);
    if (tabOperations.isClosed(tabId)) return;
    void notifyMockStateChanged(tabId);
    if (!temporaryOnly.has(tabId) || responseCapture.hasTemporaryWork(tabId)) return;
    void tabOperations
      .run(tabId, async (scope) => {
        scope.assertCurrent();
        if (!temporaryOnly.has(tabId) || responseCapture.hasTemporaryWork(tabId)) return;
        if (runtimeController.getDesired(tabId).mockEnabled) await setMockState(tabId, false);
        temporaryOnly.delete(tabId);
      })
      .catch(() => undefined);
  });
}

function promoteSnapshot(tabId: number) {
  temporaryOnly.delete(tabId);
  responseCapture.temporary.clear(tabId);
}

const ruleRepository = new MockRuleRepository();
const tabScenarios = new TabScenarioStore();
const interceptionAdapter = responseCapture;
const ruleStats = new Map<number, RuleRuntimeStats>();
const actionTargetManager = new ActionTargetManager();
const runtimePreferenceStore = new RuntimePreferenceStore();
const runtimeDiagnosticsStore = new RuntimeDiagnosticsStore();
const extensionVersion = chrome.runtime.getManifest().version;

const runtimeController: TabRuntimeController = new TabRuntimeController({
  scheduleRestore: (tabId, restore) => {
    void tabOperations
      .run(tabId, async (scope) => {
        await storageReady;
        scope.assertCurrent();
        await restore();
      })
      .catch((cause: unknown) => console.error("Runtime restoration interrupted", cause));
  },
  driver: {
    isCaptureEnabled: (tabId) => responseCapture.isCaptureEnabled(tabId),
    isMockEnabled: (tabId) => responseCapture.isMockingEnabled(tabId),
    enableCapture: (tabId) => responseCapture.enableCapture(tabId),
    disableCapture: (tabId) => responseCapture.disableCapture(tabId),
    enableMock: async (tabId) => {
      const pageOrigin = await getTabOrigin(tabId);
      await tabScenarios.removeOutsideOrigin(tabId, pageOrigin);
      if (temporaryOnly.has(tabId)) {
        responseCapture.installTabRules(tabId, []);
        await interceptionAdapter.start(tabId);
        return;
      }
      if (tabScenarios.get(tabId) === undefined) {
        const rules = (await ruleRepository.getState()).rules.filter(
          (rule) => rule.enabled && matchesPageScope(rule, pageOrigin),
        );
        await tabScenarios.save({
          tabId,
          pageOrigin,
          rules,
          scenarioId: null,
          scenarioName: "当前规则",
          strict: false,
        });
      }
      const state = tabScenarios.get(tabId)!;
      responseCapture.installTabRules(tabId, state.rules, state.strict);
      await interceptionAdapter.start(tabId);
    },
    disableMock: async (tabId) => {
      await interceptionAdapter.stop(tabId);
      temporaryOnly.delete(tabId);
    },
    detach: (tabId) => responseCapture.detach(tabId, true),
    synchronizeRules,
  },
  readOrigin: getTabOrigin,
  describeError: getDebuggerErrorMessage,
  onChanged: (tabId) => {
    void notifyCaptureStateChanged(tabId);
    void notifyMockStateChanged(tabId);
  },
  onMockStarted: (tabId) => {
    ruleStats.set(tabId, {});
    void notifyRuleStatsChanged(tabId);
  },
  persistDesired: (tabId, preference, origin) =>
    runtimePreferenceStore.save(
      tabId,
      temporaryOnly.has(tabId) ? { ...preference, mockEnabled: false } : preference,
      origin,
    ),
  onDiagnostic: (tabId, message) => {
    void recordDiagnostic(tabId, classifyRuntimeDiagnostic(message), message, null);
  },
});

const ruleApplication = new RuleApplicationService(
  ruleRepository,
  {
    ready: () => storageReady,
    synchronize: (rules, revision) => interceptionAdapter.synchronizeRules(rules, revision),
    publish: async (state) => {
      await chrome.runtime.sendMessage({ type: "RULES_CHANGED", state }).catch(() => undefined);
    },
    readOrigin: getTabOrigin,
    start: async (tabId) => {
      await setMockState(tabId, true);
      if (!responseCapture.isMockingEnabled(tabId)) throw new Error("当前 Tab 的 Mock 已停止，请重新应用");
    },
    installDefaults: async (tabId, pageOrigin, rules, scope) => {
      await tabScenarios.save(
        { tabId, pageOrigin, rules, scenarioId: null, scenarioName: "当前规则", strict: false },
        scope.assertCurrent,
      );
      scope.assertCurrent();
      promoteSnapshot(tabId);
      responseCapture.installTabRules(tabId, rules);
    },
    installRule: async (tabId, pageOrigin, rule, scope) => {
      scope.assertCurrent();
      const previous = tabScenarios.get(tabId);
      const rules =
        previous?.pageOrigin === pageOrigin ? previous.rules.filter((item) => item.id !== rule.id) : [];
      if (rules.some((other) => rulesOverlap(other, rule)))
        throw new Error("当前 Tab 已加载重叠规则，请切换场景后再应用");
      const next = {
        tabId,
        pageOrigin,
        rules: [...rules, rule],
        scenarioId: null,
        scenarioName: "自定义规则",
        strict: previous?.strict ?? false,
      };
      await tabScenarios.save(next, scope.assertCurrent);
      scope.assertCurrent();
      promoteSnapshot(tabId);
      responseCapture.installTabRules(tabId, next.rules, next.strict);
    },
    installScenario: async (tabId, scene, rules, scope) => {
      scope.assertCurrent();
      await tabScenarios.save(
        {
          tabId,
          pageOrigin: scene.pageOrigin,
          scenarioId: scene.id,
          scenarioName: scene.name,
          strict: scene.strict,
          rules,
        },
        scope.assertCurrent,
      );
      scope.assertCurrent();
      promoteSnapshot(tabId);
      responseCapture.installTabRules(tabId, rules, scene.strict);
      ruleStats.set(tabId, {});
      await notifyRuleStatsChanged(tabId);
      await notifyMockStateChanged(tabId);
    },
  },
  tabOperations,
);

const storageReady = tabScenarios.restore().then(synchronizeRules);
const lifecycle = new TabLifecycleService(tabOperations, {
  ready: () => storageReady,
  runtime: runtimeController,
  snapshots: tabScenarios,
  release: (tabId) => {
    temporaryOnly.delete(tabId);
    responseCapture.releaseTab(tabId);
  },
  onNavigation: async (tabId) => {
    await runtimePreferenceStore.remove(tabId);
    await chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
    await notifyMockStateChanged(tabId);
  },
  onRemoved: async (tabId) => {
    await Promise.all([
      networkStore.clearTab(tabId),
      runtimeDiagnosticsStore.clear(tabId),
      actionTargetManager.removeTab(tabId),
    ]);
  },
});
const startup = storageReady.then(restoreRuntimePreferences);
void startup.catch((cause: unknown) => console.error("Failed to initialize runtime", cause));

chrome.action.onClicked.addListener((tab) => {
  void actionTargetManager.openForTab(tab).catch((cause: unknown) => {
    console.error("Failed to open side panel", cause);
  });
});

responseCapture.setDetachedListener((tabId, reason, _previousState, cleanup) => {
  if (tabOperations.isClosed(tabId)) return;
  tabOperations.invalidate(tabId);
  const pending = cleanup ?? responseCapture.cancelDetachedRequests(tabId);
  void tabOperations
    .barrier(tabId, () => pending)
    .catch((cause: unknown) => console.error("Debugger cleanup failed", cause));
  runtimeController.handleDetached(tabId, reason);
  if (reason !== "target_closed") {
    void chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
  }
});

responseCapture.setHitListener((tabId, ruleId, revision, variantId) => {
  if (ruleId.startsWith("temporary-")) {
    void chrome.runtime
      .sendMessage({
        type: "TEMPORARY_RESULT",
        tabId,
        active: responseCapture.temporary.describe(tabId).some((item) => item.id === ruleId),
      })
      .catch(() => undefined);
    return;
  }
  const current = ruleStats.get(tabId) ?? {};
  const previous = current[ruleId] ?? emptyRuleStat();
  const next: RuleRuntimeStats = {
    ...current,
    [ruleId]: {
      ...previous,
      hitCount: previous.hitCount + 1,
      lastHitAt: Date.now(),
      lastHitRevision: revision,
      lastHitVariantId: variantId,
    },
  };
  ruleStats.set(tabId, next);
  void notifyRuleStatsChanged(tabId);
});

responseCapture.setFailureListener((tabId, ruleId, error) => {
  if (ruleId.startsWith("temporary-")) {
    void recordDiagnostic(tabId, "MOCK_FULFILL_FAILED", error, null);
    void chrome.runtime.sendMessage({ type: "TEMPORARY_RESULT", tabId, error }).catch(() => undefined);
    return;
  }
  const current = ruleStats.get(tabId) ?? {};
  const previous = current[ruleId] ?? emptyRuleStat();
  ruleStats.set(tabId, {
    ...current,
    [ruleId]: {
      ...previous,
      failureCount: previous.failureCount + 1,
      lastFailedAt: Date.now(),
      lastError: error,
    },
  });
  void notifyRuleStatsChanged(tabId);
  void recordDiagnostic(tabId, "MOCK_FULFILL_FAILED", error, ruleId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  ruleStats.delete(tabId);
  pageChecks.delete(tabId);
  cancelRequestUpdate(tabId);
  void lifecycle
    .remove(tabId)
    .catch((cause: unknown) => console.error("Failed to clean up closed tab", cause));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  void handleTabUpdated(tabId, changeInfo, tab.url).catch((cause: unknown) => {
    console.error("Navigation cleanup failed", cause);
  });
});

chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse: (response: BackgroundResponse) => void) => {
    if (!isPopupToBackgroundMessage(message)) return false;

    void handleMessage(message)
      .then(sendResponse)
      .catch((cause: unknown) => {
        const error = cause instanceof Error ? cause.message : "Unknown background error";
        sendResponse({ ok: false, error });
      });
    return true;
  },
);

async function handleMessage(message: PopupToBackgroundMessage): Promise<BackgroundResponse> {
  // Register lifecycle-sensitive commands before awaiting initialization so a
  // later navigation can cancel them and startup cannot restore stale intent.
  if (message.type === "APPLY_TEMPORARY" || message.type === "CLEAR_TEMPORARY") {
    const { tabId, expectedOrigin } = message;
    return tabOperations.run(tabId, async (scope) => {
      await storageReady;
      if ((await getTabOrigin(tabId)) !== expectedOrigin) throw new Error("目标页面已变化，请重新选择页面");
      scope.assertCurrent();
      if (message.type === "APPLY_TEMPORARY") {
        const rule = normalizeMockRule(message.rule);
        if (!matchesPageScope(rule, expectedOrigin)) throw new Error("规则不属于当前页面");
        const starting = !responseCapture.isMockingEnabled(tabId);
        if (starting && runtimeController.getDesired(tabId).mockEnabled)
          throw new Error("正在恢复 Mock，请稍后重试");
        const id = responseCapture.temporary.install(
          tabId,
          { ...rule, pageOrigin: expectedOrigin },
          message.duration,
        );
        if (starting) {
          temporaryOnly.add(tabId);
          try {
            await setMockState(tabId, true);
            scope.assertCurrent();
          } catch (cause) {
            responseCapture.temporary.clear(tabId, id);
            temporaryOnly.delete(tabId);
            throw cause;
          }
        }
      } else {
        responseCapture.temporary.clear(tabId, message.ruleId);
        if (temporaryOnly.has(tabId) && !responseCapture.hasTemporaryWork(tabId))
          await setMockState(tabId, false);
      }
      scope.assertCurrent();
      await notifyMockStateChanged(tabId);
      return { ok: true, mockState: getMockState(tabId) };
    });
  }
  if (message.type === "APPLY_DEFAULTS") {
    const ruleState = await ruleApplication.applyDefaults(
      message.tabId,
      message.expectedOrigin,
      message.expectedRevision,
    );
    return { ok: true, ruleState };
  }
  if (message.type === "APPLY_SCENARIO" || message.type === "APPLY_RULE") {
    const result =
      message.type === "APPLY_SCENARIO"
        ? await ruleApplication.applyScenario(message.scenarioId, message.tabId, message.expectedOrigin)
        : await ruleApplication.apply(
            message.rule,
            message.expectedRevision,
            message.tabId,
            message.expectedOrigin,
          );
    return { ok: true, ruleState: result.ruleState, applied: result.applied, applyError: result.error };
  }
  if (message.type === "SET_CAPTURE_OPTIONS") {
    return tabOperations.run(message.tabId, async (scope) => {
      if (
        runtimeController.getOrigin(message.tabId) !== message.expectedOrigin ||
        (await getTabOrigin(message.tabId)) !== message.expectedOrigin
      )
        throw new Error("页面已变化，请刷新目标网页绑定");
      scope.assertCurrent();
      await responseCapture.setCaptureOptions(message.tabId, message.options);
      scope.assertCurrent();
      await notifyCaptureStateChanged(message.tabId);
      return { ok: true, state: getCaptureState(message.tabId) };
    });
  }
  if (message.type === "SET_MOCK_STATE" && !message.enabled) {
    await lifecycle.stopMock(message.tabId);
    return { ok: true, mockState: getMockState(message.tabId) };
  }
  if (message.type === "SET_MOCK_STATE" || message.type === "SET_CAPTURE_STATE") {
    return tabOperations.run(message.tabId, async (scope) => {
      await storageReady;
      scope.assertCurrent();
      if (message.enabled && message.expectedOrigin !== undefined) {
        if (message.type === "SET_CAPTURE_STATE" && message.activeWindowId !== undefined) {
          await assertCurrentPage(message.activeWindowId, message.tabId, message.expectedOrigin);
        } else if ((await getTabOrigin(message.tabId)) !== message.expectedOrigin) {
          throw new Error("页面已变化，请刷新目标网页绑定");
        }
        scope.assertCurrent();
      }
      if (message.type === "SET_CAPTURE_STATE") {
        await setCaptureState(message.tabId, message.enabled);
        scope.assertCurrent();
        return { ok: true, state: getCaptureState(message.tabId) };
      }
      await setMockState(message.tabId, message.enabled);
      scope.assertCurrent();
      return { ok: true, mockState: getMockState(message.tabId) };
    });
  }
  await startup;
  if (message.type === "BIND_PANEL_TARGET") {
    await actionTargetManager.bindCurrent(message.windowId, message.tabId, message.expectedOrigin);
    return { ok: true, targetTabId: message.tabId };
  }
  if (message.type === "GET_PANEL_TARGET") {
    return { ok: true, targetTabId: await actionTargetManager.resolve(message.windowId) };
  }
  if (message.type === "GET_RULES") {
    return { ok: true, ruleState: await ruleRepository.getState(), buildVersion: BUILD_VERSION };
  }
  if (message.type === "INSPECT_RUNTIME_MATCH")
    return { ok: true, inspection: responseCapture.inspectRuntime(message.tabId, message.request) };
  if (message.type === "DUPLICATE_SCENARIO")
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.duplicateScenario(message.scenarioId, message.expectedRevision, message.copyName),
      ),
    };
  if (message.type === "SAVE_SCENARIO")
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.saveScenario(message.scenario, message.expectedRevision),
      ),
    };
  if (message.type === "REMOVE_SCENARIO")
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.removeScenario(message.scenarioId, message.expectedRevision),
      ),
    };
  if (message.type === "IMPORT_BUNDLE")
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.importBundle(message.bundle, message.expectedRevision),
      ),
    };
  if (message.type === "SAVE_RULE") {
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.save(message.rule, message.expectedRevision),
      ),
    };
  }
  if (message.type === "REMOVE_RULE") {
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.remove(message.ruleId, message.expectedRevision),
      ),
    };
  }
  if (message.type === "SET_RULE_ENABLED") {
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.setEnabled(message.ruleId, message.enabled, message.expectedRevision),
      ),
    };
  }
  if (message.type === "DUPLICATE_RULE") {
    return {
      ok: true,
      ruleState: await ruleApplication.commit(() =>
        ruleRepository.duplicate(message.ruleId, message.expectedRevision, message.copyName),
      ),
    };
  }
  if (message.type === "GET_RUNTIME_DIAGNOSTICS") {
    return {
      ok: true,
      diagnostics: await runtimeDiagnosticsStore.list(message.tabId),
    };
  }
  if (message.type === "CLEAR_RUNTIME_DIAGNOSTICS") {
    await runtimeDiagnosticsStore.clear(message.tabId);
    await notifyRuntimeDiagnosticsChanged(message.tabId);
    return { ok: true, diagnostics: [] };
  }
  if (message.type === "GET_NETWORK_ACTIVITY") {
    return { ok: true, activity: responseCapture.activity(message.tabId) };
  }
  if (message.type === "GET_REQUEST_HISTORY") {
    return { ok: true, requests: networkStore.historyForTab(message.tabId) };
  }
  if (message.type === "CLEAR_DISCOVERED_REQUESTS") {
    cancelRequestUpdate(message.tabId);
    responseCapture.clearCapture(message.tabId);
    await networkStore.clearTab(message.tabId);
    await chrome.action.setBadgeText({ tabId: message.tabId, text: "" });
    return { ok: true, requests: [] };
  }
  if (message.type === "GET_CAPTURE_STATE") {
    return { ok: true, state: getCaptureState(message.tabId) };
  }
  if (message.type === "GET_MOCK_STATE") {
    return { ok: true, mockState: getMockState(message.tabId) };
  }
  if (message.type === "GET_RULE_STATS") {
    return { ok: true, stats: ruleStats.get(message.tabId) ?? {} };
  }

  if (message.type === "GET_DISCOVERED_REQUESTS") {
    return { ok: true, requests: await networkStore.listForTab(message.tabId) };
  }
  // New commands must have a handler before they can be sent by the panel.
  const unhandled: never = message;
  throw new Error("Unhandled extension command: " + String(unhandled));
}

async function setCaptureState(tabId: number, enabled: boolean): Promise<void> {
  try {
    await runtimeController.setCaptureEnabled(tabId, enabled);
    if (!enabled) {
      cancelRequestUpdate(tabId);
      await chrome.action.setBadgeText({ tabId, text: "" });
    }
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : "未知 debugger 错误";
    throw new Error(`${enabled ? "无法启用" : "无法关闭"}响应捕获：${message}`, {
      cause,
    });
  } finally {
    await notifyCaptureStateChanged(tabId);
    await notifyMockStateChanged(tabId);
  }
}

async function setMockState(tabId: number, enabled: boolean): Promise<void> {
  try {
    await runtimeController.setMockEnabled(tabId, enabled);
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : "未知 debugger 错误";
    throw new Error(`${enabled ? "无法启动" : "无法停止"} Mock：${message}`, { cause });
  } finally {
    await notifyCaptureStateChanged(tabId);
    await notifyMockStateChanged(tabId);
  }
}

function getCaptureState(tabId: number): CaptureState {
  const connected = responseCapture.isCaptureEnabled(tabId);
  const enabled = runtimeController.getDesired(tabId).captureEnabled;
  return {
    phase: runtimeController.getPhase(tabId, "captureEnabled"),
    enabled,
    connected,
    options: responseCapture.getCaptureOptions(tabId),
    responseBodyCapture: connected ? "debugger" : "unavailable",
    targetOrigin: runtimeController.getOrigin(tabId),
    notice: runtimeController.getNotice(tabId),
  };
}

function getMockState(tabId: number): MockRuntimeState {
  const connected = responseCapture.isMockingEnabled(tabId);
  const enabled = runtimeController.getDesired(tabId).mockEnabled;
  return {
    ...(connected ? responseCapture.describeRuntime(tabId) : { snapshotId: null, loadedRuleNames: {} }),
    temporaryOnly: temporaryOnly.has(tabId),
    hasSnapshot: tabScenarios.get(tabId) !== undefined,
    scenarioId: tabScenarios.get(tabId)?.scenarioId ?? null,
    scenarioName: temporaryOnly.has(tabId)
      ? "仅临时生效"
      : (tabScenarios.get(tabId)?.scenarioName ?? "当前规则"),
    loadedRules: connected ? responseCapture.getLoadedRules(tabId) : {},
    phase: runtimeController.getPhase(tabId, "mockEnabled"),
    enabled,
    connected,
    adapter: connected ? "debugger-fetch" : "unavailable",
    targetOrigin: runtimeController.getOrigin(tabId),
    notice: runtimeController.getNotice(tabId),
  };
}

async function handleTabUpdated(
  tabId: number,
  changeInfo: { status?: "loading" | "complete" | "unloaded"; url?: string },
  tabUrl?: string,
): Promise<void> {
  const current = runtimeController.getOrigin(tabId) ?? tabScenarios.get(tabId)?.pageOrigin;
  const loading = changeInfo.status === "loading";
  if (loading || changeInfo.url !== undefined) pageChecks.delete(tabId);
  if (loading) responseCapture.beginDocument(tabId);
  let address = changeInfo.url ?? (loading && current ? tabUrl : undefined);
  if (loading && current && address === undefined) {
    const lookup = readTabAddress({ id: tabId });
    const check: Promise<boolean> = lookup.then(
      (url) => pageChecks.get(tabId) === check && parseHttpOrigin(url) === current,
    );
    pageChecks.set(tabId, check);
    address = (await lookup) ?? "";
    if (pageChecks.get(tabId) !== check) return;
    pageChecks.delete(tabId);
  }
  const sameOrigin = !!address && !!current && parseHttpOrigin(address) === current;
  const preserve =
    sameOrigin &&
    responseCapture.isCaptureEnabled(tabId) &&
    responseCapture.getCaptureOptions(tabId).preserveLog;
  const navigation = address === undefined ? Promise.resolve() : lifecycle.navigate(tabId, address);
  const work: Promise<unknown>[] = [navigation];
  if (loading || (current && address !== undefined && !sameOrigin)) {
    if (!loading) responseCapture.beginDocument(tabId);
    if (preserve) return navigation;
    cancelRequestUpdate(tabId);
    work.push(
      networkStore.clearTab(tabId).then(async () => {
        await chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
        await chrome.runtime.sendMessage({ type: "NETWORK_REQUEST_UPDATED", tabId }).catch(() => undefined);
      }),
    );
  }
  await Promise.all(work);
}

function scheduleRequestUpdate(tabId: number, requestCount: number): void {
  pendingRequestCounts.set(tabId, requestCount);
  if (requestUpdateTimers.has(tabId)) return;
  requestUpdateTimers.set(
    tabId,
    setTimeout(() => {
      requestUpdateTimers.delete(tabId);
      const count = pendingRequestCounts.get(tabId) ?? 0;
      pendingRequestCounts.delete(tabId);
      void chrome.action
        .setBadgeBackgroundColor({ tabId, color: "#2563eb" })
        .then(() =>
          chrome.action.setBadgeText({
            tabId,
            text: count > 99 ? "99+" : String(count),
          }),
        )
        .catch(() => undefined);
      void chrome.runtime.sendMessage({ type: "NETWORK_REQUEST_UPDATED", tabId }).catch(() => undefined);
    }, 80),
  );
}

function cancelRequestUpdate(tabId: number): void {
  const timer = requestUpdateTimers.get(tabId);
  if (timer !== undefined) clearTimeout(timer);
  requestUpdateTimers.delete(tabId);
  pendingRequestCounts.delete(tabId);
}

async function restoreRuntimePreferences(): Promise<void> {
  const preferences = await runtimePreferenceStore.list();
  await Promise.all(
    preferences.map(async (preference) => {
      if (tabOperations.wasTouched(preference.tabId)) return;
      await tabOperations
        .run(preference.tabId, async (scope) => {
          scope.assertCurrent();
          if ((await getTabOrigin(preference.tabId)) !== preference.origin) {
            await runtimePreferenceStore.remove(preference.tabId);
            await tabScenarios.removeOutsideOrigin(preference.tabId, await getTabOrigin(preference.tabId));
            return;
          }
          scope.assertCurrent();
          await runtimeController.restoreDesired(preference.tabId, preference, preference.origin);
        })
        .catch((cause: unknown) => console.error("Failed to restore persisted runtime preference", cause));
    }),
  );
}

async function getTabOrigin(tabId: number): Promise<string> {
  const tab = await chrome.tabs.get(tabId);
  const origin = parseHttpOrigin(await readTabAddress(tab));
  if (origin === null) {
    throw new Error("当前仅支持 HTTP 和 HTTPS 页面");
  }
  return origin;
}

async function notifyCaptureStateChanged(tabId: number): Promise<void> {
  await chrome.runtime
    .sendMessage({ type: "CAPTURE_STATE_CHANGED", tabId, state: getCaptureState(tabId) })
    .catch(() => undefined);
}

async function notifyMockStateChanged(tabId: number): Promise<void> {
  await chrome.runtime
    .sendMessage({ type: "MOCK_STATE_CHANGED", tabId, state: getMockState(tabId) })
    .catch(() => undefined);
}

async function notifyRuleStatsChanged(tabId: number): Promise<void> {
  await chrome.runtime
    .sendMessage({ type: "RULE_STATS_CHANGED", tabId, stats: ruleStats.get(tabId) ?? {} })
    .catch(() => undefined);
}

async function notifyRuntimeDiagnosticsChanged(tabId: number): Promise<void> {
  await chrome.runtime
    .sendMessage({
      type: "RUNTIME_DIAGNOSTICS_CHANGED",
      tabId,
      diagnostics: await runtimeDiagnosticsStore.list(tabId),
    })
    .catch(() => undefined);
}

async function recordDiagnostic(
  tabId: number,
  code: RuntimeDiagnostic["code"],
  message: string,
  ruleId: string | null,
): Promise<void> {
  await runtimeDiagnosticsStore.add({
    tabId,
    level: code === "CAPTURE_INCOMPLETE" ? "warning" : "error",
    code,
    message,
    ruleId,
  });
  await notifyRuntimeDiagnosticsChanged(tabId);
}

function classifyRuntimeDiagnostic(message: string): RuntimeDiagnostic["code"] {
  if (message.includes("刷新后无法恢复")) return "RUNTIME_RESTORE_FAILED";
  if (message.includes("断开") || message.includes("终止")) return "DEBUGGER_DETACHED";
  return "DEBUGGER_ATTACH_FAILED";
}

async function synchronizeRules(): Promise<void> {
  const state = await ruleRepository.getState();
  await interceptionAdapter.synchronizeRules(state.rules, state.revision);
}

function emptyRuleStat(): RuleRuntimeStats[string] {
  return {
    hitCount: 0,
    lastHitAt: null,
    failureCount: 0,
    lastFailedAt: null,
    lastError: null,
  };
}

async function getDebuggerErrorMessage(cause: unknown, tabId: number): Promise<string> {
  const message = cause instanceof Error ? cause.message : "未知 debugger 错误";
  if (message.includes("Cannot access a chrome-extension:// URL of different extension")) {
    const target = await describeDebuggerTarget(tabId);
    return target.kind === "web"
      ? `Chrome 拒绝通过 tabId 直接附加网页 Tab ${tabId}（${target.label}）。请确认 Popup 显示 v${extensionVersion}，并关闭该页面的 DevTools 或其他调试扩展后重试`
      : `实际选中的 Tab ${tabId} 是${target.label}，请切回目标网页后点击侧栏顶部的刷新绑定按钮`;
  }
  if (message.includes("Cannot access a chrome:// URL")) {
    return "Chrome 内部页面不允许附加调试器，请切换到 HTTP 或 HTTPS 页面";
  }
  if (message.includes("Another debugger is already attached")) {
    return "当前页面已被 DevTools 或其他调试器占用";
  }
  return message;
}

async function describeDebuggerTarget(tabId: number): Promise<{ kind: "web" | "restricted"; label: string }> {
  try {
    const url = await readTabAddress(await chrome.tabs.get(tabId));
    if (url === undefined) {
      return { kind: "restricted", label: "无法读取地址的页面" };
    }
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return { kind: "web", label: parsed.origin };
    }
    if (parsed.protocol === "chrome-extension:") {
      return { kind: "restricted", label: "扩展页面" };
    }
    return { kind: "restricted", label: `${parsed.protocol} 页面` };
  } catch {
    return { kind: "restricted", label: "已关闭或不可访问的页面" };
  }
}
