import { t } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { isBackgroundToPopupMessage } from "../shared/message-guards";
import type { TemporaryResultMessage } from "../shared/messages";
import type {
  CaptureState,
  DiscoveredRequest,
  MockRuntimeState,
  RuleRuntimeStats,
  RuntimeDiagnostic,
  StoredRuleState,
} from "../shared/types";
import { loadEditorDraft, type StoredEditorDraft } from "./editor-draft-store";
import {
  bindPanelTarget,
  getActiveTab,
  getCaptureState,
  getDiscoveredRequests,
  getMockState,
  clearRuntimeDiagnostics,
  getRules,
  getRuleStats,
  getRuntimeDiagnostics,
  getTabById,
  setCaptureState,
  type ActiveTab,
} from "./extension-api";

const idleCapture: CaptureState = {
  enabled: false,
  connected: false,
  phase: "off",
  responseBodyCapture: "unavailable",
  targetOrigin: null,
  notice: null,
};
const idleMock: MockRuntimeState = {
  enabled: false,
  connected: false,
  phase: "off",
  adapter: "unavailable",
  targetOrigin: null,
  notice: null,
};

const target = new URLSearchParams(location.search).get("tabId");
export const workbenchTabId =
  target && /^[1-9]\d*$/.test(target) && Number.isSafeInteger(Number(target)) ? Number(target) : undefined;

export function useWorkspace(
  onTargetLoaded: (draft: StoredEditorDraft | null) => void,
  onError: (cause: unknown) => void,
  onTemporaryResult: (event: TemporaryResultMessage) => void,
) {
  const [activeTab, setActiveTab] = useState<ActiveTab | null>(null);
  const [historyMode, setHistoryMode] = useState(false);
  const historyRead = useRef(false);
  const [requests, setRequests] = useState<DiscoveredRequest[]>([]);
  const [ruleState, setRuleState] = useState<StoredRuleState>({ schemaVersion: 4, revision: 0, rules: [] });
  const { rules, revision: ruleRevision } = ruleState;
  const acceptRuleState = useCallback((next: StoredRuleState) => {
    setRuleState((current) => (next.revision >= current.revision ? next : current));
  }, []);
  const [capture, setCapture] = useState(idleCapture);
  const [mockInfo, setMockInfo] = useState(idleMock);
  const [diagnostics, setDiagnostics] = useState<RuntimeDiagnostic[]>([]);
  const [ruleStats, setRuleStats] = useState<RuleRuntimeStats>({});
  const [runtimeNotice, setRuntimeNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRevision = useRef(0);
  const contextRevision = useRef(0);
  const requestRead = useRef(0);
  const targetOrigin = useRef<string | null>(null);
  const updates = useRef({ capture: idleCapture, mock: idleMock, stats: 0, diagnostics: 0 });
  const targetId = useRef<number | null>(null);
  const windowId = useRef<number | null>(null);
  const requestRefreshTimer = useRef<number | null>(null);

  // Direct command replies and runtime events publish the same snapshots.
  // A pending hydration must never replace a more recent update.
  const acceptCapture = useCallback((state: CaptureState) => {
    updates.current.capture = state;
    setCapture(state);
    setRuntimeNotice(state.notice);
  }, []);
  const acceptMock = useCallback((state: MockRuntimeState) => {
    updates.current.mock = state;
    setMockInfo(state);
    setRuntimeNotice(state.notice);
  }, []);

  const [captureBusy, setCaptureBusy] = useState(false);
  const [mockBusy, setMockBusy] = useState(false);
  const [binding, setBinding] = useState(false);
  const pendingBind = useRef<number | null>(null);
  const needsAddress = useRef(false);
  const resetTarget = useCallback(() => {
    if (requestRefreshTimer.current !== null) window.clearTimeout(requestRefreshTimer.current);
    requestRefreshTimer.current = null;
    needsAddress.current = false;
    targetId.current = null;
    targetOrigin.current = null;
    historyRead.current = false;
    setHistoryMode(false);
    setRequests([]);
    setCaptureBusy(false);
    setMockBusy(false);
    setActiveTab(null);
    updates.current.capture = idleCapture;
    updates.current.mock = idleMock;
    setCapture(idleCapture);
    setMockInfo(idleMock);
    setDiagnostics([]);
    setRuleStats({});
    setRuntimeNotice(null);
  }, []);

  const loadTarget = useCallback(
    async (tabId?: number, start?: { windowId: number; origin: string }) => {
      const revision = loadRevision.current + 1;
      loadRevision.current = revision;
      const context = ++contextRevision.current;
      const requestVersion = ++requestRead.current;
      resetTarget();
      setLoading(true);
      targetId.current = tabId ?? null;
      targetOrigin.current = null;
      try {
        const currentWindow = await chrome.windows.getCurrent();
        windowId.current = currentWindow.id ?? null;
        const [tab, ruleState] = await Promise.all([
          tabId === undefined ? getActiveTab() : getTabById(tabId),
          getRules(),
        ]);
        if (loadRevision.current !== revision) return;
        targetId.current = tab.id;
        targetOrigin.current = tab.origin;
        let startError: unknown;
        if (start) {
          try {
            if (tab.origin !== start.origin) throw new Error(t("网页已变化，请确认后再开启记录"));
            await setCaptureState(tab.id, true, start.origin, start.windowId);
          } catch (cause) {
            // Keep the newly chosen page usable if the debugger is unavailable.
            startError = cause;
          }
          if (loadRevision.current !== revision) return;
        }
        const before = { ...updates.current };
        const [discovered, captureState, mockState, stats, runtimeDiagnostics, editorDraft] =
          await Promise.all([
            getDiscoveredRequests(tab.id),
            getCaptureState(tab.id),
            getMockState(tab.id),
            getRuleStats(tab.id),
            getRuntimeDiagnostics(tab.id),
            loadEditorDraft(tab.id, !!workbenchTabId),
          ]);
        if (loadRevision.current !== revision) return;

        if (contextRevision.current !== context) {
          // A fresher request read observed navigation while hydration was pending.
          // Keep its page metadata and do not reopen an old page's editor draft.
          acceptRuleState(ruleState);
          onTargetLoaded(null);
          return;
        }
        targetId.current = tab.id;
        setActiveTab(tab);
        acceptRuleState(ruleState);
        if (requestRead.current === requestVersion) setRequests(discovered);
        if (before.diagnostics === updates.current.diagnostics) setDiagnostics(runtimeDiagnostics);
        const loadCapture = before.capture === updates.current.capture;
        const loadMock = before.mock === updates.current.mock;
        if (loadCapture) {
          updates.current.capture = captureState;
          setCapture(captureState);
        }
        if (loadMock) {
          updates.current.mock = mockState;
          setMockInfo(mockState);
        }
        if (before.stats === updates.current.stats) setRuleStats(stats);
        if (loadCapture && loadMock) setRuntimeNotice(captureState.notice ?? mockState.notice);
        onTargetLoaded(
          tab.origin && (!editorDraft?.draft.pageOrigin || editorDraft.draft.pageOrigin === tab.origin)
            ? editorDraft
            : null,
        );
        if (!startError) return tab;
        onError(startError);
      } catch (cause: unknown) {
        if (loadRevision.current === revision) {
          resetTarget();
          setRuntimeNotice(cause instanceof Error ? cause.message : t("无法绑定目标页面"));
          onTargetLoaded(null);
          onError(cause);
        }
      } finally {
        if (loadRevision.current === revision) setLoading(false);
      }
      return undefined;
    },
    [onError, onTargetLoaded, acceptRuleState, resetTarget],
  );

  const bindCurrent = async (record: boolean, expectedId?: number) => {
    const owner = windowId.current;
    if (owner === null || workbenchTabId || binding || loading) return;
    const revision = loadRevision.current;
    setBinding(true);
    try {
      const [front] = await chrome.tabs.query({ active: true, windowId: owner });
      if (!front?.id || (expectedId !== undefined && front.id !== expectedId)) {
        throw new Error(t("当前标签页已变化，请重试"));
      }
      const tab = await getTabById(front.id);
      if (!tab.origin) throw new Error(tab.debuggerAccessReason ?? t("请选择 HTTP 或 HTTPS 网页"));
      if (revision !== loadRevision.current) return;
      pendingBind.current = tab.id;
      await bindPanelTarget(owner, tab.id, tab.origin);
      if (revision !== loadRevision.current) return;
      return await loadTarget(tab.id, record ? { windowId: owner, origin: tab.origin } : undefined);
    } catch (cause) {
      if (revision === loadRevision.current) onError(cause);
    } finally {
      pendingBind.current = null;
      setBinding(false);
    }
    return undefined;
  };

  const refreshRequests = useCallback(
    async (tabId: number, networkUpdate = false): Promise<void> => {
      if (targetId.current !== tabId) return;
      const generation = loadRevision.current;
      const sequence = ++requestRead.current;
      const knownOrigin = networkUpdate && !needsAddress.current ? targetOrigin.current : null;
      const [items, tab] = await Promise.all([
        getDiscoveredRequests(tabId, historyRead.current),
        getTabById(tabId, knownOrigin),
      ]);
      if (
        generation !== loadRevision.current ||
        targetId.current !== tabId ||
        sequence !== requestRead.current
      )
        return;
      needsAddress.current = false;
      const changed = targetOrigin.current !== tab.origin;
      if (changed) {
        contextRevision.current += 1;
        historyRead.current = false;
        setHistoryMode(false);
        setCaptureBusy(false);
        setMockBusy(false);
        onTargetLoaded(null);
      }
      targetOrigin.current = tab.origin;
      // The request read may have started before the previous document was cleared.
      setRequests(!changed && tab.origin ? items : []);
      setActiveTab(tab);
    },
    [onTargetLoaded],
  );

  const switchHistory = (enabled: boolean) => {
    if (historyRead.current === enabled || targetId.current === null) return;
    historyRead.current = enabled;
    setHistoryMode(enabled);
    setRequests([]);
    void refreshRequests(targetId.current).catch(onError);
  };

  const scheduleRequestRefresh = useCallback(
    (tabId: number): void => {
      if (requestRefreshTimer.current !== null) return;
      requestRefreshTimer.current = window.setTimeout(() => {
        requestRefreshTimer.current = null;
        void refreshRequests(tabId, true).catch((cause) => {
          if (targetId.current === tabId) onError(cause);
        });
      }, 80);
    },
    [refreshRequests, onError],
  );

  useEffect(() => {
    queueMicrotask(() => void loadTarget(workbenchTabId));
  }, [loadTarget]);

  useEffect(
    () => () => {
      loadRevision.current += 1;
      contextRevision.current += 1;
      if (requestRefreshTimer.current !== null) {
        window.clearTimeout(requestRefreshTimer.current);
      }
    },
    [],
  );

  useEffect(() => {
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
      if (
        workbenchTabId ||
        area !== "session" ||
        changes.sidePanelTargetsV1 === undefined ||
        windowId.current === null
      )
        return;
      const targets = changes.sidePanelTargetsV1.newValue as Record<string, { tabId?: number }> | undefined;
      const nextId = targets?.[String(windowId.current)]?.tabId;
      if (typeof nextId === "number" && nextId !== targetId.current && nextId !== pendingBind.current)
        void loadTarget(nextId);
    };
    const handleRuntimeMessage = (message: unknown): void => {
      if (!isBackgroundToPopupMessage(message)) return;
      if (
        !workbenchTabId &&
        message.type === "ACTION_TARGET_CHANGED" &&
        message.windowId === windowId.current
      ) {
        void loadTarget(message.tabId);
        return;
      }
      if (message.type === "RULES_CHANGED") {
        acceptRuleState(message.state);
        return;
      }
      const tabId = targetId.current;
      if (tabId === null || message.tabId !== tabId) return;
      switch (message.type) {
        case "NETWORK_REQUEST_UPDATED":
          scheduleRequestRefresh(tabId);
          break;
        case "CAPTURE_STATE_CHANGED":
          acceptCapture(message.state);
          break;
        case "MOCK_STATE_CHANGED":
          acceptMock(message.state);
          break;
        case "RULE_STATS_CHANGED":
          updates.current.stats += 1;
          setRuleStats(message.stats);
          break;
        case "RUNTIME_DIAGNOSTICS_CHANGED":
          updates.current.diagnostics += 1;
          setDiagnostics(message.diagnostics);
          break;
        case "TEMPORARY_RESULT":
          onTemporaryResult(message);
          break;
      }
    };
    const closed = (id: number) => {
      if (id !== targetId.current) return;
      loadRevision.current++;
      contextRevision.current++;
      resetTarget();
      setLoading(false);
      onTargetLoaded(null);
    };
    const moved = (id: number) => {
      if (!workbenchTabId) closed(id);
    };
    const updated = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (id !== targetId.current || (!info.status && info.url === undefined)) return;
      requestRead.current++;
      needsAddress.current = true;
      scheduleRequestRefresh(id);
    };
    chrome.tabs.onRemoved?.addListener(closed);
    chrome.tabs.onDetached?.addListener(moved);
    chrome.tabs.onUpdated?.addListener(updated);
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    chrome.storage.onChanged.addListener(onStorageChanged);
    return () => {
      chrome.tabs.onRemoved?.removeListener(closed);
      chrome.tabs.onDetached?.removeListener(moved);
      chrome.tabs.onUpdated?.removeListener(updated);
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, [
    loadTarget,
    scheduleRequestRefresh,
    acceptRuleState,
    onTargetLoaded,
    resetTarget,
    acceptMock,
    acceptCapture,
    onTemporaryResult,
  ]);

  function captureTarget(id: number) {
    const generation = contextRevision.current;
    return () => targetId.current === id && contextRevision.current === generation;
  }

  // A state event can be delivered before the command that triggered it
  // returns. Use the latest snapshot for follow-up actions such as reload.
  function beginRuntimeChange(id: number) {
    const isCurrent = captureTarget(id);
    const before = { ...updates.current };
    return {
      isCurrent,
      currentCapture: () => updates.current.capture,
      finishCapture(reply: CaptureState) {
        if (!isCurrent()) return;
        if (before.capture === updates.current.capture) acceptCapture(reply);
        return updates.current.capture;
      },
      finishMock(reply: MockRuntimeState) {
        if (!isCurrent()) return;
        if (before.mock === updates.current.mock) acceptMock(reply);
        return updates.current.mock;
      },
    };
  }

  async function runRuntimeChange(
    channel: "capture" | "mock",
    action: (tab: ActiveTab, change: ReturnType<typeof beginRuntimeChange>) => Promise<void>,
  ) {
    if (!activeTab || (channel === "capture" ? captureBusy : mockBusy)) return;
    const change = beginRuntimeChange(activeTab.id);
    const setBusy = channel === "capture" ? setCaptureBusy : setMockBusy;
    setBusy(true);
    try {
      await action(activeTab, change);
    } catch (cause) {
      if (change.isCurrent()) onError(cause);
    } finally {
      if (change.isCurrent()) setBusy(false);
    }
  }

  async function clearDiagnostics() {
    if (!activeTab) return;
    const isCurrent = captureTarget(activeTab.id);
    const before = updates.current.diagnostics;
    try {
      await clearRuntimeDiagnostics(activeTab.id);
      if (isCurrent() && before === updates.current.diagnostics) setDiagnostics([]);
    } catch (cause) {
      if (isCurrent()) onError(cause);
    }
  }

  return {
    binding,
    bindCurrent,
    loading,
    activeTab,
    setActiveTab,
    captureTarget,
    requests,
    refreshRequests,
    historyMode,
    switchHistory,
    rules,
    acceptRuleState,
    ruleRevision,
    ruleStats,
    scenarios: ruleState.scenarios ?? [],
    capture,
    mockInfo,
    captureBusy,
    mockBusy,
    runRuntimeChange,
    runtimeNotice,
    diagnostics,
    clearDiagnostics,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
