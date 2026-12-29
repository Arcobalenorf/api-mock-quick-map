import { diagnosticText } from "../i18n/diagnostics";
import { uiLabel, t, currentLocale, useLanguage } from "../i18n";
import { ActionDialog, type DialogAction } from "./components/ActionDialog";
import { WorkspaceTabs, type DashboardView } from "./components/WorkspaceTabs";
import { ResizeHandle } from "./components/ResizeHandle";
import { WorkspaceHeader } from "./components/WorkspaceHeader";
import { RELOAD_REQUIRED, type TemporaryResultMessage } from "../shared/messages";
import { durations } from "../shared/response-presets";
import { HistoryActions } from "./components/HistoryActions";
import { CaptureCheck } from "./components/CaptureCheck";
import { ActivityList } from "./components/ActivityList";
import { RequestStart } from "./components/RequestStart";
import { filterRequests, hasRequestFilters, initialFilters } from "./request-filter";
import { SearchField } from "./components/SearchField";
import { ScenarioManager } from "./components/ScenarioManager";
import { RuntimeStatus } from "./components/RuntimeStatus";
import { RuntimeMatchInspector } from "./components/RuntimeMatchInspector";
import { RequestToolbar, type RequestView } from "./components/RequestToolbar";
import { ArrowRightLeft, Plus, RotateCw, Braces, X } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  createBlankRule,
  createRuleFromRequest,
  getOriginalResponse,
  getAssociatedRule,
} from "../shared/rule-utils";
import { createRuntimeControls } from "./runtime-controls";
import type { DiscoveredRequest, MockRule, TemporaryDuration } from "../shared/types";
import { DiagnosticsPanel } from "./components/DiagnosticsPanel";
import { RequestDetails } from "./components/RequestDetails";
import { RequestList } from "./components/RequestList";
import { RuleList } from "./components/RuleList";
import type { DraftSnapshot, StoredEditorDraft } from "./editor-draft-store";
import { useForegroundTab } from "./use-foreground-tab";
import { useWorkspace, workbenchTabId } from "./use-workspace";
import { bookmarkKey, useBookmarks } from "./use-bookmarks";
import { matchesPageScope } from "../domain/rule-matcher";
import {
  applyTemporary,
  clearTemporary,
  applyRule,
  clearDiscoveredRequests,
  duplicateRule,
  getRules,
  removeRule,
  saveRule as saveRuleInBackground,
  setRuleEnabled,
} from "./extension-api";

const wideLayout = window.matchMedia("(min-width: 900px)");
function subscribeToLayout(refresh: () => void) {
  wideLayout.addEventListener("change", refresh);
  return () => wideLayout.removeEventListener("change", refresh);
}
const isWideWorkbench = () => !!workbenchTabId && wideLayout.matches;
const MockEditor = lazy(() =>
  import("./components/MockEditor").then((module) => ({
    default: module.MockEditor,
  })),
);

type Toast = { tone: "success" | "warning" | "error"; message: string } | null;
type EditorSession = DraftSnapshot & { request?: DiscoveredRequest };
type OriginFilter = "current" | "all";

export function App(): React.JSX.Element {
  useLanguage();
  const wide = useSyncExternalStore(subscribeToLayout, isWideWorkbench);
  const [previewLatest, setPreviewLatest] = useState(true);
  const [dialog, setDialog] = useState<DialogAction | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [ruleQuery, setRuleQuery] = useState("");
  const [selection, setSelection] = useState<string[]>();
  const [showActivity, setShowActivity] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [activeView, setActiveView] = useState<DashboardView>("requests");
  const [originFilter, setOriginFilter] = useState<OriginFilter>("current");
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [recentTrial, setRecentTrial] = useState<EditorSession>();
  const [editor, setEditor] = useState<EditorSession | null>(null);
  const [toast, setToast] = useState<Toast>(null);

  const workspace = useRef<HTMLElement>(null);
  const focusRequest = useRef<string | null>(null);
  const scrollPositions = useRef<Partial<Record<DashboardView, number>>>({});
  const onWorkspaceError = useCallback((cause: unknown) => showError(cause, setToast), []);
  const onTargetLoaded = useCallback((draft: StoredEditorDraft | null) => {
    scrollPositions.current = {};
    focusRequest.current = null;
    setToast(null);
    setPreviewLatest(true);
    setActiveView("requests");
    setDialog(null);
    setSelectedRequestId(null);
    setSelection(undefined);
    setFilters(initialFilters);
    setShowActivity(false);
    setOriginFilter("current");
    setShowFilters(false);
    setRuleQuery("");
    setRecentTrial(undefined);
    setEditor(draft);
  }, []);
  const onTemporaryResult = useCallback((event: TemporaryResultMessage) => {
    setToast(
      event.error !== undefined
        ? { tone: "warning", message: event.error }
        : {
            tone: "success",
            message: event.active ? t("临时规则已命中") : t("本次临时规则已完成，已恢复原有设置"),
          },
    );
  }, []);
  const target = useWorkspace(onTargetLoaded, onWorkspaceError, onTemporaryResult);
  const {
    historyMode,
    switchHistory,
    activeTab,
    requests,
    rules,
    acceptRuleState,
    ruleRevision,
    scenarios,
    diagnostics,
    clearDiagnostics,
    capture,
    mockInfo,
    captureBusy,
    mockBusy,
    ruleStats,
    runtimeNotice,
    loading,
    refreshRequests,
    captureTarget,
    binding,
    bindCurrent,
  } = target;
  const { enabled: captureEnabled, connected: captureConnected, options: captureOptions } = capture;
  const { connected: mockConnected } = mockInfo;

  useEffect(() => {
    if (toast === null) return undefined;
    const timeout = window.setTimeout(() => setToast(null), toast.tone === "success" ? 2400 : 5500);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const foregroundId = useForegroundTab(!workbenchTabId);
  const pageChanged = foregroundId !== undefined && activeTab !== null && foregroundId !== activeTab.id;
  const canBind = !binding && !loading && !captureBusy && !mockBusy;
  const connect = async (record: boolean) => {
    if (!canBind) return;
    const target = await bindCurrent(record, pageChanged ? foregroundId : undefined);
    if (target)
      setToast({
        tone: "success",
        message: record
          ? t("正在记录 ") + target.label
          : target.id === activeTab?.id
            ? t("已刷新绑定 · ") + target.label
            : t("已连接 ") + target.label,
      });
  };

  const watching = showActivity && captureConnected;
  const { data: bookmarks, update: updateBookmark } = useBookmarks(
    activeTab?.origin ?? null,
    onWorkspaceError,
  );
  const visibleRequests = useMemo(
    () =>
      filterRequests(
        requests,
        filters,
        historyMode,
        (request) => bookmarks[bookmarkKey(activeTab?.origin ?? null, request)],
      ),
    [requests, filters, historyMode, bookmarks, activeTab?.origin],
  );
  const resetFilters = () => setFilters(initialFilters);
  const filtered = hasRequestFilters(filters);
  const visibleRules = useMemo(
    () =>
      rules.filter(
        (rule) =>
          ruleMatchesOrigin(rule, activeTab?.origin ?? null, originFilter) &&
          matchesSearch(rule.match.method, rule.match.url + " " + rule.name, ruleQuery.trim().toLowerCase()),
      ),
    [rules, activeTab?.origin, originFilter, ruleQuery],
  );
  const canPreview = wide && previewLatest && activeView === "requests" && !watching && !selection;
  const currentRequest =
    (selectedRequestId && visibleRequests.find((request) => request.id === selectedRequestId)) ||
    (canPreview ? visibleRequests[0] : null) ||
    null;
  const associatedRule =
    currentRequest === null ? null : getAssociatedRule(rules, currentRequest, activeTab?.origin ?? null);

  const inDetails = currentRequest !== null && !wide;
  const showTools =
    activeView === "rules" ||
    (activeView === "requests" && (requests.length > 0 || captureConnected || historyMode || filtered));
  const inEditor = editor !== null;
  useLayoutEffect(() => {
    if (!inDetails && !inEditor && workspace.current) {
      workspace.current.scrollTop = scrollPositions.current[activeView] ?? 0;
      if (activeView === "requests" && focusRequest.current) {
        const selector = `[data-request-id="${CSS.escape(focusRequest.current)}"]`;
        workspace.current.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
        focusRequest.current = null;
      }
    }
  }, [inDetails, inEditor, activeView, loading]);

  const openEditor = (rule: MockRule, request?: DiscoveredRequest): void => {
    setEditor({
      draft: rule,
      baseline: rule,
      revision: ruleRevision,
      request: request ?? requests.find((item) => item.networkRequestId === rule.source.requestId),
    });
  };

  const { enabledCount, toggleCapture, changeOption, toggleMock, loadDefaults, loadScenario } =
    createRuntimeControls(target, setToast);

  const createManualRule = () => {
    if (activeTab?.origin) openEditor({ ...createBlankRule(activeTab.origin), name: t("新建规则") });
  };

  const createRule = (request: DiscoveredRequest, patch = false): void => {
    try {
      const rule = createRuleFromRequest(request, Date.now(), activeTab?.origin ?? null);
      if (patch) {
        if (rule.response.bodyType !== "json") throw new Error(t("此响应不支持局部修改，请用整包替换"));
        rule.response.edits = [];
      }
      openEditor(rule, request);
    } catch (cause: unknown) {
      showError(cause, setToast);
    }
  };

  const runTemporary = async (rule: MockRule, duration: TemporaryDuration) => {
    if (!activeTab?.origin) throw new Error(t("请先绑定要调试的网页"));
    const current = captureTarget(activeTab.id);
    await applyTemporary(activeTab.id, activeTab.origin, rule, duration);
    if (!current()) throw new Error(t("目标页面已变化"));
    setToast({
      tone: "success",
      message: t("临时规则已启用 · ") + uiLabel(durations[duration]) + t(" · 未保存到规则库"),
    });
  };

  const endTemporary = (id?: string) => {
    if (!activeTab?.origin) return;
    const current = captureTarget(activeTab.id);
    void clearTemporary(activeTab.id, activeTab.origin, id)
      .then(() => {
        if (current()) setToast({ tone: "success", message: t("已撤销临时规则") });
      })
      .catch((cause: unknown) => {
        if (current()) onWorkspaceError(cause);
      });
  };

  const saveRule = async (
    rule: MockRule,
    expectedRevision: number,
    apply = false,
  ): Promise<{ rule: MockRule; revision: number; applied?: boolean; error?: string | null }> => {
    const isCurrent = captureTarget(activeTab?.id ?? -1);
    let result;
    if (apply) {
      if (!activeTab?.origin) throw new Error(t("请先绑定 HTTP 或 HTTPS 页面"));
      result = await applyRule(rule, expectedRevision, activeTab.id, activeTab.origin);
    } else {
      result = {
        ruleState: await saveRuleInBackground(rule, expectedRevision),
        applied: undefined,
        error: null,
      };
    }
    const state = result.ruleState;
    acceptRuleState(state);
    const persistedRule = state.rules.find((candidate) => candidate.id === rule.id);
    if (persistedRule === undefined) throw new Error(t("保存后的规则未返回"));
    if (isCurrent()) {
      setRecentTrial((previous) => (previous?.draft.id === persistedRule.id ? undefined : previous));
      setEditor((current) =>
        current?.draft.id === persistedRule.id
          ? { ...current, draft: persistedRule, baseline: persistedRule, revision: state.revision }
          : current,
      );
    }
    return { rule: persistedRule, revision: state.revision, applied: result.applied, error: result.error };
  };

  const copyResponse = async (request: DiscoveredRequest): Promise<void> => {
    const originalResponse = getOriginalResponse(request);
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(
          {
            statusCode: originalResponse?.statusCode ?? null,
            headers: originalResponse?.responseHeaders ?? {},
            body:
              originalResponse?.responseBody.available === true ? originalResponse.responseBody.value : null,
            bodyAvailable: originalResponse?.responseBody.available === true,
          },
          null,
          2,
        ),
      );
      setToast({ tone: "success", message: t("原始响应已复制") });
    } catch (cause: unknown) {
      showError(cause, setToast);
    }
  };

  if (!loading && runtimeNotice === RELOAD_REQUIRED)
    return (
      <div className="empty-state closed-target version-mismatch">
        <RotateCw size={25} />
        <strong>{t("请重新加载插件")}</strong>
        <span>
          {t(
            "编辑器与后台版本不同。加载已解压扩展时，请先确认开发者模式已开启。重新加载会中断调试，已保存的规则和场景会保留。完成后请在原网页再次打开插件。",
          )}
        </span>
        <button type="button" className="primary-button" onClick={() => chrome.runtime.reload()}>
          {t("重新加载插件")}
        </button>
      </div>
    );

  if (!loading && editor !== null && activeTab !== null) {
    return (
      <Suspense fallback={<div className="loading-state editor-loading">{t("正在加载编辑器...")}</div>}>
        <MockEditor
          key={`${activeTab.id}:${editor.draft.id}`}
          rule={editor.draft}
          request={editor.request}
          standalone={!!workbenchTabId}
          onTemporary={runTemporary}
          stat={ruleStats[editor.draft.id]}
          running={mockConnected && !!mockInfo.loadedRules?.[editor.draft.id]}
          baselineRule={editor.baseline}
          ruleRevision={editor.revision}
          tabId={activeTab.id}
          pageOrigin={activeTab.origin}
          onBack={(trial) => {
            if (trial) setRecentTrial({ ...trial, request: editor.request });
            setEditor(null);
          }}
          onSave={saveRule}
        />
      </Suspense>
    );
  }

  if (workbenchTabId && !loading && !activeTab)
    return (
      <div className="empty-state closed-target">
        <strong>{t("目标标签页已关闭或无法访问")}</strong>
        <span>{t("请在要调试的网页中重新打开插件。")}</span>
        <button type="button" className="secondary-button" onClick={() => window.close()}>
          {t("关闭工作台")}
        </button>
      </div>
    );

  const detailPanel = currentRequest && (
    <RequestDetails
      key={`${activeTab?.id}:${activeTab?.origin}:${currentRequest.id}`}
      tabId={activeTab?.id ?? -1}
      runtimeKey={`${mockInfo.snapshotId ?? "off"}:${mockConnected}`}
      snapshotId={mockInfo.snapshotId ?? null}
      request={currentRequest}
      split={wide}
      rules={rules}
      pageOrigin={activeTab?.origin ?? null}
      associatedRule={associatedRule}
      onBack={() => {
        if (!wide) focusRequest.current = currentRequest.id;
        setPreviewLatest(false);
        setSelectedRequestId(null);
      }}
      onCreateRule={createRule}
      onEditRule={(rule) => openEditor(rule, currentRequest)}
      onCopyResponse={(request) => void copyResponse(request)}
    />
  );
  const split = wide && activeView === "requests" && !watching && requests.length > 0;
  const clearRequests = async () => {
    if (!activeTab) return;
    const isCurrent = captureTarget(activeTab.id);
    try {
      await clearDiscoveredRequests(activeTab.id);
      if (!isCurrent()) return;
      setSelection(undefined);
      setSelectedRequestId(null);
      setRecentTrial(undefined);
      await refreshRequests(activeTab.id);
    } catch (cause) {
      if (isCurrent()) onWorkspaceError(cause);
    }
  };
  const changeRequestView = (view: RequestView) => {
    setSelectedRequestId(null);
    setSelection(undefined);
    setShowActivity(view === "activity");
    if (view !== "activity") switchHistory(view === "history");
  };
  const refreshList = () => activeTab !== null && void refreshRequests(activeTab.id).catch(onWorkspaceError);

  return (
    <div className={workbenchTabId ? "app-shell workbench" : "app-shell"}>
      <WorkspaceHeader
        target={target}
        wide={wide}
        pageChanged={pageChanged}
        canBind={canBind}
        captureBusy={captureBusy}
        mockBusy={mockBusy}
        connect={connect}
        toggleCapture={toggleCapture}
        toggleMock={toggleMock}
        onWorkspaceError={onWorkspaceError}
      />
      {runtimeNotice && activeTab && (
        <div className="runtime-band runtime-band-warning" role="status">
          {diagnosticText(runtimeNotice)}
        </div>
      )}

      {!loading && !!mockInfo.temporary?.length && (
        <section className="temporary-live">
          {mockInfo.temporary.map((item) => (
            <div key={item.id}>
              <strong>{item.mode === "patch" ? t("临时修改") : t("临时替换")}</strong>
              <span title={item.name}>{item.name}</span>
              <small>
                {item.remaining !== null
                  ? t("剩 {0} 次", item.remaining)
                  : item.expiresAt
                    ? t("{0} 前", new Date(item.expiresAt).toLocaleTimeString(currentLocale()))
                    : t("直到停止")}
              </small>
              <button type="button" className="link-button" onClick={() => endTemporary(item.id)}>
                {t("撤销")}
              </button>
            </div>
          ))}
          {mockInfo.temporary.length > 1 && (
            <button type="button" className="link-button" onClick={() => endTemporary()}>
              {t("全部撤销")}
            </button>
          )}
        </section>
      )}
      {!loading && activeTab !== null && !mockInfo.temporaryOnly && (
        <RuntimeStatus
          state={mockInfo}
          rules={rules}
          scenarios={scenarios}
          stats={ruleStats}
          pageOrigin={activeTab.origin}
          busy={mockBusy || !activeTab.debuggerAccess}
          onRecover={() => void toggleMock(true)}
          onRules={() => {
            setActiveView("rules");
            setSelectedRequestId(null);
          }}
          onInspect={() => {
            setActiveView("diagnostics");
            setSelectedRequestId(null);
          }}
          onApplyScene={loadScenario}
        />
      )}

      <div className="workspace-frame">
        <WorkspaceTabs
          wide={wide}
          active={activeView}
          counts={{
            requests: requests.length,
            rules: visibleRules.length,
            diagnostics: diagnostics.length,
            scenarios: scenarios.filter((scene) => scene.pageOrigin === activeTab?.origin).length,
          }}
          onChange={(view) => {
            setActiveView(view);
            setSelectedRequestId(null);
          }}
        />

        <div
          id="workspace"
          role="tabpanel"
          aria-labelledby={"tab-" + activeView}
          className={"work-area view-" + activeView + (split ? " split" : "")}
        >
          <div className="work-primary" id={split ? "request-list" : undefined}>
            {!loading && recentTrial && (activeView === "requests" || activeView === "rules") && (
              <div className="trial-draft">
                <span title={recentTrial.draft.match.url}>
                  {t("试用草稿 ·")} {recentTrial.draft.match.method}{" "}
                  {recentTrial.request?.displayUrl ?? recentTrial.draft.match.url}
                </span>
                <button
                  type="button"
                  className="link-button"
                  title={t("恢复上一次临时应用时的草稿，包括其他变体")}
                  onClick={() => {
                    const current = rules.find((item) => item.id === recentTrial.draft.id);
                    const unchanged = current?.revision === recentTrial.baseline.revision;
                    setEditor({ ...recentTrial, revision: unchanged ? ruleRevision : recentTrial.revision });
                    setRecentTrial(undefined);
                  }}
                >
                  {t("继续编辑")}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("丢弃试用草稿")}
                  title={t("丢弃草稿，不改变临时规则")}
                  onClick={() => setRecentTrial(undefined)}
                >
                  <X size={13} />
                </button>
              </div>
            )}
            {showTools && !inDetails && !loading && (
              <div className="workspace-toolbar">
                <SearchField
                  value={activeView === "requests" ? filters.query : ruleQuery}
                  placeholder={
                    activeView === "requests"
                      ? watching
                        ? t("搜索连接或类型")
                        : t("搜索 URL、请求或响应")
                      : t("搜索规则、URL")
                  }
                  onChange={
                    activeView === "requests" ? (query) => setFilters({ ...filters, query }) : setRuleQuery
                  }
                />
                {activeView === "rules" && (
                  <button
                    type="button"
                    className="primary-button compact-button new-rule"
                    disabled={!activeTab?.origin}
                    onClick={createManualRule}
                  >
                    <Plus size={14} />
                    {t("新建规则")}
                  </button>
                )}
                {activeView === "rules" && (
                  <select
                    className="origin-filter"
                    value={originFilter}
                    aria-label={t("Origin 过滤")}
                    onChange={(event) => setOriginFilter(event.target.value as OriginFilter)}
                  >
                    <option value="current">{t("当前页面规则")}</option>
                    <option value="all">{t("全部规则")}</option>
                  </select>
                )}
                {activeView === "rules" &&
                  activeTab?.origin &&
                  (rules.length > 0 || mockInfo.hasSnapshot) && (
                    <div className="apply-defaults">
                      <span>{t("开关仅更新规则库。应用后，当前 Tab 将使用本站全部已启用规则。")}</span>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={mockBusy || (!enabledCount && !mockInfo.hasSnapshot)}
                        onClick={() => void loadDefaults()}
                      >
                        {enabledCount ? t("应用 {0} 条", enabledCount) : t("清空运行规则")}
                      </button>
                    </div>
                  )}
                {activeView === "requests" && (
                  <>
                    <RequestToolbar
                      target={target}
                      filters={filters}
                      showFilters={showFilters}
                      watching={watching}
                      comparing={!!selection}
                      captureBusy={captureBusy}
                      onFilters={setFilters}
                      onShowFilters={setShowFilters}
                      onView={changeRequestView}
                      onCompare={() => {
                        setSelectedRequestId(null);
                        setSelection([]);
                      }}
                      onReload={() => void toggleCapture(true, true)}
                      onClear={clearRequests}
                      onRefresh={refreshList}
                      onOption={changeOption}
                    />
                    {historyMode && !watching && selection && activeTab?.origin && (
                      <HistoryActions
                        rows={visibleRequests}
                        selectedIds={selection}
                        onSelect={setSelection}
                        origin={activeTab.origin}
                        revision={ruleRevision}
                        onClose={() => setSelection(undefined)}
                        onSaved={(state) => {
                          acceptRuleState(state);
                          setSelection(undefined);
                          setActiveView("scenarios");
                          setSelectedRequestId(null);
                          setToast({ tone: "success", message: t("已保存回放场景，点击应用场景即可复现") });
                        }}
                      />
                    )}
                  </>
                )}
              </div>
            )}

            <main
              className="workspace-content"
              ref={workspace}
              key={inDetails ? currentRequest?.id : activeView}
              onScroll={(event) => {
                if (!inDetails) scrollPositions.current[activeView] = event.currentTarget.scrollTop;
              }}
            >
              {inDetails ? (
                detailPanel
              ) : loading ? (
                <div className="loading-state">{t("正在读取当前标签页...")}</div>
              ) : !activeTab?.debuggerAccess && activeView === "requests" ? (
                <div className="empty-state capture-disabled-state">
                  <ArrowRightLeft size={25} />
                  <span>{activeTab ? t("此页面不支持记录和 Mock") : t("连接当前网页")}</span>
                  <small>
                    {diagnosticText(
                      activeTab?.debuggerAccessReason ??
                        runtimeNotice ??
                        t("原标签页已关闭或移出本窗口。切到要调试的网页后，就可以继续记录。"),
                    )}
                  </small>
                  {!workbenchTabId && !pageChanged && (
                    <div className="start-actions">
                      <button
                        type="button"
                        className="primary-button"
                        disabled={!canBind}
                        onClick={() => void connect(true)}
                      >
                        {t("连接并记录")}
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!canBind}
                        onClick={() => void connect(false)}
                      >
                        {t("仅连接当前网页")}
                      </button>
                    </div>
                  )}
                </div>
              ) : activeView === "requests" && watching && activeTab ? (
                <ActivityList
                  key={activeTab.id}
                  tabId={activeTab.id}
                  query={filters.query.trim().toLowerCase()}
                />
              ) : activeView === "requests" ? (
                visibleRequests.length === 0 ? (
                  <RequestStart
                    onRefresh={!showTools && !captureEnabled ? refreshList : undefined}
                    filtered={filtered}
                    recording={captureEnabled}
                    busy={captureBusy || activeTab === null}
                    onReset={resetFilters}
                    onReload={() => void toggleCapture(true, true)}
                    onStart={() => void toggleCapture(true)}
                    onManual={createManualRule}
                  />
                ) : (
                  <RequestList
                    selection={historyMode ? selection : undefined}
                    onSelect={(id) =>
                      setSelection((current) =>
                        current?.includes(id)
                          ? current.filter((item) => item !== id)
                          : current && current.length < 50
                            ? [...current, id]
                            : current,
                      )
                    }
                    bookmarks={bookmarks}
                    onBookmark={updateBookmark}
                    historyMode={historyMode}
                    split={!!split}
                    selectedId={currentRequest?.id}
                    onTemporary={runTemporary}
                    pageOrigin={activeTab?.origin ?? null}
                    requests={visibleRequests}
                    rules={rules.filter((rule) => matchesPageScope(rule, activeTab?.origin ?? null))}
                    onCreateRule={createRule}
                    onEditRule={openEditor}
                    onOpenDetails={(request) => setSelectedRequestId(request.id)}
                    onCopyResponse={(request) => void copyResponse(request)}
                  />
                )
              ) : activeView === "rules" ? (
                <RuleList
                  rules={visibleRules}
                  stats={ruleStats}
                  loadedRules={mockInfo.loadedRules ?? {}}
                  onToggle={(rule, enabled) => {
                    void setRuleEnabled(rule.id, enabled, ruleRevision)
                      .then(acceptRuleState)
                      .catch((cause: unknown) => {
                        showError(cause, setToast);
                        void getRules().then(acceptRuleState).catch(onWorkspaceError);
                      });
                  }}
                  onEdit={openEditor}
                  onDuplicate={(rule) => {
                    void duplicateRule(rule.id, ruleRevision, t("{0} 副本", rule.name))
                      .then((state) => {
                        acceptRuleState(state);
                        setToast({ tone: "success", message: t("规则已复制") });
                      })
                      .catch((cause: unknown) => showError(cause, setToast));
                  }}
                  onDelete={(rule) =>
                    setDialog({
                      title: t("删除这条规则？"),
                      confirm: t("删除规则"),
                      destructive: true,
                      message: t(
                        "{0} {1}。已加载到标签页的规则会保留到下次应用。",
                        rule.match.method,
                        rule.match.url,
                      ),
                      onConfirm: () => {
                        void removeRule(rule.id, ruleRevision)
                          .then((state) => {
                            acceptRuleState(state);
                            setToast({ tone: "success", message: t("规则已删除") });
                          })
                          .catch(onWorkspaceError);
                      },
                    })
                  }
                />
              ) : activeView === "scenarios" && activeTab !== null ? (
                <ScenarioManager
                  key={`${activeTab.id}:${activeTab.origin}`}
                  rules={rules}
                  scenarios={scenarios}
                  revision={ruleRevision}
                  tabId={activeTab.id}
                  pageOrigin={activeTab.origin}
                  onState={acceptRuleState}
                />
              ) : (
                <div className="diagnostics-workspace">
                  {activeTab !== null && (
                    <CaptureCheck
                      requests={requests}
                      historyMode={historyMode}
                      connected={captureConnected}
                      enabled={captureEnabled}
                      options={captureOptions}
                      hidden={requests.length - visibleRequests.length}
                      onShow={(source) => {
                        setFilters({ ...initialFilters, source });
                        setShowFilters(source !== "all");
                        setSelectedRequestId(null);
                        setSelection(undefined);
                        setShowActivity(false);
                        scrollPositions.current.requests = 0;
                        setActiveView("requests");
                      }}
                    />
                  )}
                  {activeTab !== null && (
                    <RuntimeMatchInspector
                      key={`${activeTab.id}:${activeTab.origin}:${mockInfo.snapshotId}:${mockConnected}`}
                      tabId={activeTab.id}
                      pageOrigin={activeTab.origin}
                      snapshotId={mockInfo.snapshotId ?? null}
                    />
                  )}
                  <DiagnosticsPanel
                    diagnostics={diagnostics}
                    rules={rules}
                    onCopy={() => {
                      void navigator.clipboard
                        .writeText(JSON.stringify(diagnostics, null, 2))
                        .then(() => setToast({ tone: "success", message: t("诊断已复制") }))
                        .catch((cause: unknown) => showError(cause, setToast));
                    }}
                    onClear={clearDiagnostics}
                  />
                </div>
              )}
            </main>
          </div>
          {split && <ResizeHandle />}
          {split && (
            <aside className="work-detail">
              {detailPanel ?? (
                <div className="work-placeholder">
                  <Braces size={34} />
                  <h2>{t("选择接口查看响应")}</h2>
                  <p>{t("左侧选择一条请求，查看原始数据、对比修改结果，或从任意一次调用创建规则。")}</p>
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={!activeTab?.origin}
                    onClick={createManualRule}
                  >
                    <Plus size={15} />
                    {t("手动新建规则")}
                  </button>
                </div>
              )}
            </aside>
          )}
        </div>
      </div>

      {dialog && <ActionDialog action={dialog} onDismiss={() => setDialog(null)} />}
      {toast !== null && (
        <div className={`toast toast-${toast.tone}`} role="status">
          {diagnosticText(toast.message)}
        </div>
      )}
    </div>
  );
}

function matchesSearch(method: string, url: string, query: string): boolean {
  return query.length === 0 || method.toLowerCase().includes(query) || url.toLowerCase().includes(query);
}

function ruleMatchesOrigin(rule: MockRule, currentOrigin: string | null, filter: OriginFilter): boolean {
  return filter === "all" || matchesPageScope(rule, currentOrigin);
}

function showError(cause: unknown, setToast: (toast: Toast) => void): void {
  setToast({ tone: "error", message: cause instanceof Error ? cause.message : t("操作失败") });
}
