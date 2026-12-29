import { ArrowRightLeft, ExternalLink, Globe, RefreshCw } from "lucide-react";
import { t } from "../../i18n";
import type { RuntimePhase } from "../../shared/types";
import { workbenchTabId, type Workspace } from "../use-workspace";
import { Appearance } from "./Appearance";
import { Toggle } from "./Toggle";

const extensionVersion = chrome.runtime.getManifest().version;

interface WorkspaceHeaderProps {
  target: Pick<Workspace, "activeTab" | "capture" | "mockInfo" | "binding" | "loading">;
  wide: boolean;
  pageChanged: boolean;
  canBind: boolean;
  captureBusy: boolean;
  mockBusy: boolean;
  connect: (record: boolean) => void;
  toggleCapture: (enabled: boolean) => void;
  toggleMock: (enabled: boolean) => void;
  onWorkspaceError: (error: unknown) => void;
}

export function WorkspaceHeader({
  target,
  wide,
  pageChanged,
  canBind,
  captureBusy,
  mockBusy,
  connect,
  toggleCapture,
  toggleMock,
  onWorkspaceError,
}: WorkspaceHeaderProps) {
  const { activeTab, capture, mockInfo, binding, loading } = target;
  const { enabled: captureEnabled, connected: captureConnected, phase: capturePhase = "off" } = capture;
  const { enabled: mockEnabled, connected: mockConnected, phase: mockPhase = "off" } = mockInfo;
  const site = activeTab
    ? activeTab.label === "当前标签页"
      ? t("当前标签页")
      : activeTab.label
    : loading
      ? t("正在连接…")
      : t("未连接网页");
  const captureLabel = getCaptureLabel(captureEnabled, captureConnected, captureBusy, capturePhase);
  const mockLabel = getMockLabel(
    mockEnabled,
    mockConnected,
    mockBusy,
    mockPhase,
    Object.keys(mockInfo.loadedRules ?? {}).length + (mockInfo.temporary?.length ?? 0),
  );
  return (
    <>
      <header className="app-header">
        <img className="brand-mark" src="/icons/mark.svg" width="32" height="32" alt="" />
        <div className="brand-copy">
          <h1>
            API Mock{wide && <span>{t("工作台")}</span>}
            {!workbenchTabId && (
              <button
                className="target-refresh"
                type="button"
                disabled={!canBind}
                aria-label={t("刷新绑定到当前网页")}
                title={t("重新连接当前窗口的活动网页，不刷新页面")}
                onClick={() => void connect(false)}
              >
                <RefreshCw size={13} />
              </button>
            )}
          </h1>
          <span className="target-site" title={`${activeTab?.url ?? t("当前标签页")} · v${extensionVersion}`}>
            {wide && <Globe size={14} />}
            {site}
          </span>
        </div>
        {workbenchTabId && (
          <button
            className="link-button return-to-page"
            type="button"
            title={t("返回目标网页")}
            aria-label={t("返回目标网页")}
            onClick={() => void chrome.tabs.update(workbenchTabId, { active: true }).catch(onWorkspaceError)}
          >
            <ExternalLink size={15} />
            {wide && t("返回目标网页")}
          </button>
        )}
        <div className="runtime-controls">
          <label className="global-toggle">
            <span className="full-label">{captureLabel}</span>
            <span className="short-label" title={captureLabel}>
              {t("记录")}
            </span>
            <Toggle
              checked={captureEnabled}
              disabled={loading || binding || captureBusy || activeTab === null || !activeTab.debuggerAccess}
              label={captureEnabled ? t("停止记录当前标签页") : t("开始记录当前标签页")}
              onChange={(enabled) => void toggleCapture(enabled)}
            />
          </label>
          <label className="global-toggle">
            <span className="full-label">{mockLabel}</span>
            <span className="short-label" title={mockLabel}>
              {t("Mock")}
            </span>
            <Toggle
              checked={mockEnabled}
              disabled={loading || binding || mockBusy || activeTab === null || !activeTab.debuggerAccess}
              label={mockEnabled ? t("停止当前标签页 Mock") : t("运行当前标签页 Mock")}
              onChange={(enabled) => void toggleMock(enabled)}
            />
          </label>
        </div>
        <div className="app-actions">
          {!workbenchTabId && activeTab?.origin && (
            <button
              type="button"
              className="icon-button pop-out"
              title={t("在新标签页打开独立工作台")}
              aria-label={t("打开独立工作台")}
              onClick={() =>
                void chrome.tabs
                  .create({ url: chrome.runtime.getURL("sidepanel.html?tabId=" + activeTab.id) })
                  .catch(onWorkspaceError)
              }
            >
              <ExternalLink size={16} />
            </button>
          )}
          <Appearance />
        </div>
      </header>

      {pageChanged && !loading && (
        <section className="switch-target" aria-label={t("切换目标网页")}>
          <ArrowRightLeft size={16} />
          <div role="status">
            <strong>{t("已切换标签页")}</strong>
            <small>
              {captureEnabled && mockEnabled
                ? t("原页仍在记录和 Mock")
                : captureEnabled
                  ? t("原页仍在记录")
                  : mockEnabled
                    ? t("原页的 Mock 仍在运行")
                    : t("侧栏仍显示原页")}
            </small>
          </div>
          <button
            type="button"
            className="link-button"
            disabled={!canBind}
            onClick={() => void connect(false)}
          >
            {t("仅切换")}
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canBind}
            onClick={() => void connect(true)}
            title={t("连接当前网页并开始记录，不刷新网页")}
          >
            {t("切换并记录")}
          </button>
        </section>
      )}
    </>
  );
}

function getMockLabel(
  enabled: boolean,
  connected: boolean,
  busy: boolean,
  phase: RuntimePhase,
  loadedRuleCount: number,
): string {
  if (busy) return enabled ? t("Mock 停止中") : t("Mock 启动中");
  if (enabled && connected) {
    return loadedRuleCount > 0 ? t("Mock 中") : t("Mock 空闲");
  }
  if (enabled) return t("Mock 恢复中");
  if (phase === "failed") return t("Mock 失败");
  return t("Mock");
}

function getCaptureLabel(enabled: boolean, connected: boolean, busy: boolean, phase: RuntimePhase): string {
  if (busy) return t("记录处理中");
  if (enabled && connected) return t("记录中");
  if (enabled) return t("记录恢复中");
  if (phase === "failed") return t("记录失败");
  return t("记录");
}
