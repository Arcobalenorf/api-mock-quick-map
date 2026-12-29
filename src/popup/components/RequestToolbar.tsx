import { ListFilter, ListRestart, RotateCw, SlidersHorizontal, Star, Trash2 } from "lucide-react";
import { t } from "../../i18n";
import { HTTP_METHODS, type CaptureOptions } from "../../shared/types";
import {
  countActiveFilters,
  hasRequestFilters,
  initialFilters,
  type RequestFilters,
} from "../request-filter";
import type { Workspace } from "../use-workspace";

export type RequestView = "aggregate" | "history" | "activity";
type ChangeOption = (key: keyof CaptureOptions, value: boolean) => void;

interface RequestToolbarProps {
  target: Pick<Workspace, "activeTab" | "capture" | "requests" | "historyMode">;
  filters: RequestFilters;
  showFilters: boolean;
  watching: boolean;
  comparing: boolean;
  captureBusy: boolean;
  onFilters: (filters: RequestFilters) => void;
  onShowFilters: (show: boolean) => void;
  onView: (view: RequestView) => void;
  onCompare: () => void;
  onReload: () => void;
  onClear: () => void;
  onRefresh: () => void;
  onOption: ChangeOption;
}

export function RequestToolbar({
  target,
  filters,
  showFilters,
  watching,
  comparing,
  captureBusy,
  onFilters,
  onShowFilters,
  onView,
  onCompare,
  onReload,
  onClear,
  onRefresh,
  onOption,
}: RequestToolbarProps) {
  const { activeTab, capture, requests, historyMode } = target;
  const { connected: captureConnected, options: captureOptions } = capture;
  const requestCount = requests.length;
  const { method: methodFilter, source: sourceFilter, status: statusFilter, pinned } = filters;
  const activeFilters = countActiveFilters(filters);
  const filtered = hasRequestFilters(filters);
  return (
    <>
      {!watching && (
        <button
          type="button"
          className="icon-button filter-toggle"
          title={showFilters ? t("收起筛选") : t("筛选方法、状态和来源")}
          aria-label={t("筛选请求")}
          aria-expanded={showFilters}
          aria-controls="request-filters"
          onClick={() => onShowFilters(!showFilters)}
        >
          <ListFilter size={17} />
          {activeFilters > 0 && <small>{activeFilters}</small>}
        </button>
      )}
      {requestCount > 0 && (
        <button
          className="icon-button"
          title={t("开启记录并刷新目标页面（忽略缓存）")}
          aria-label={t("刷新目标页面并记录")}
          disabled={!activeTab?.debuggerAccess || captureBusy}
          onClick={onReload}
        >
          <RotateCw size={16} />
        </button>
      )}
      <button
        type="button"
        className="icon-button danger-button"
        title={t("清空当前文档请求")}
        aria-label={t("清空当前文档请求")}
        disabled={activeTab === null || (!requestCount && !watching && !historyMode)}
        onClick={onClear}
      >
        <Trash2 size={15} />
      </button>
      {!watching && (
        <div className="filter-line" id="request-filters" hidden={!showFilters}>
          <select
            className={methodFilter === "all" ? "" : "active-filter"}
            aria-label={t("筛选 Method")}
            value={methodFilter}
            onChange={(event) => onFilters({ ...filters, method: event.target.value })}
          >
            <option value="all">{t("全部方法")}</option>
            {HTTP_METHODS.map((method) => (
              <option key={method}>{method}</option>
            ))}
          </select>
          <select
            className={statusFilter === "all" ? "" : "active-filter"}
            aria-label={t("筛选状态")}
            value={statusFilter}
            onChange={(event) => onFilters({ ...filters, status: event.target.value })}
          >
            <option value="all">{t("全部状态")}</option>
            <option value="failed">{t("所有异常")}</option>
            <option value="2">2xx</option>
            <option value="3">3xx</option>
            <option value="4">4xx</option>
            <option value="5">5xx</option>
            <option value="error">{t("网络错误")}</option>
          </select>
          <select
            className={sourceFilter === "all" ? "" : "active-filter"}
            value={sourceFilter}
            aria-label={t("筛选来源")}
            onChange={(event) => onFilters({ ...filters, source: event.target.value })}
          >
            <option value="all">{t("全部来源")}</option>
            <option value="network">LIVE</option>
            <option value="mock">MOCK</option>
            <option value="patch">PATCH</option>
            <option value="worker">Worker</option>
            <option value="iframe">iframe</option>
            <option value="cache">{t("HTTP 缓存")}</option>
            <option value="service-worker">Service Worker</option>
            <option value="unavailable">{t("无正文")}</option>
          </select>
          {filtered ? (
            <button className="link-button" onClick={() => onFilters(initialFilters)}>
              {t("重置")}
            </button>
          ) : (
            <small>{t("{0} 条", requestCount)}</small>
          )}
          <button
            type="button"
            className="icon-button"
            title={t("重新读取请求列表（不刷新网页）")}
            aria-label={t("刷新请求")}
            disabled={activeTab === null}
            onClick={onRefresh}
          >
            <ListRestart size={15} />
          </button>
        </div>
      )}
      {(requestCount > 0 || captureConnected || historyMode) && (
        <div className="request-views">
          <div className="segmented-control" aria-label={t("查看请求")}>
            <button
              type="button"
              className={!historyMode && !watching ? "segment-active" : ""}
              aria-pressed={!historyMode && !watching}
              onClick={() => onView("aggregate")}
            >
              {t("聚合")}
            </button>
            <button
              type="button"
              className={historyMode && !watching ? "segment-active" : ""}
              aria-pressed={historyMode && !watching}
              title={t("按请求时间查看独立调用，最多 250 次或 8 MiB")}
              onClick={() => onView("history")}
            >
              {t("流水")}
            </button>
            {captureConnected && (
              <button
                type="button"
                className={watching ? "segment-active" : ""}
                aria-pressed={watching}
                title={t("查看未完成请求、WebSocket 和 SSE 连接")}
                onClick={() => onView("activity")}
              >
                {t("进行中")}
              </button>
            )}
          </div>
          {!watching && (
            <button
              type="button"
              className="link-button favorites"
              aria-pressed={pinned}
              onClick={() => onFilters({ ...filters, pinned: !pinned })}
            >
              <Star size={13} fill={pinned ? "currentColor" : "none"} />
              {t("收藏")}
            </button>
          )}
          {historyMode && !watching && !comparing && (
            <button type="button" className="link-button choose-calls" onClick={onCompare}>
              {t("对比 / 回放")}
            </button>
          )}
          {captureConnected && captureOptions && (
            <CaptureSettings options={captureOptions} busy={captureBusy} onChange={onOption} />
          )}
        </div>
      )}
    </>
  );
}

interface CaptureSettingsProps {
  options: CaptureOptions;
  busy: boolean;
  onChange: ChangeOption;
}

function CaptureSettings({ options, busy, onChange }: CaptureSettingsProps) {
  return (
    <details className="capture-options">
      <summary>
        <SlidersHorizontal size={14} />
        <span className="option-label">{t("记录选项")}</span>
        {options.preserveLog && <span className="option-flag">{t("保留记录")}</span>}
        {options.disableCache && <span className="option-flag">{t("禁用缓存")}</span>}
        {options.bypassServiceWorker && <span className="option-flag">{t("绕过 SW")}</span>}
      </summary>
      <label>
        <input
          type="checkbox"
          checked={options.preserveLog}
          disabled={busy}
          onChange={(e) => void onChange("preserveLog", e.target.checked)}
        />
        {t("同源刷新时保留记录")}
      </label>
      <label>
        <input
          type="checkbox"
          checked={options.disableCache}
          disabled={busy}
          onChange={(e) => void onChange("disableCache", e.target.checked)}
        />
        {t("记录期间禁用 HTTP 缓存")}
      </label>
      <label>
        <input
          type="checkbox"
          checked={options.bypassServiceWorker}
          disabled={busy}
          onChange={(e) => void onChange("bypassServiceWorker", e.target.checked)}
        />
        {t("绕过 Service Worker")}
      </label>
      <p>
        {t(
          "禁用缓存可能增加网络请求。绕过 Service Worker 可能直达服务器，离线功能可能不可用。停止记录时重置选项。",
        )}
      </p>
      <p>{t("聚合保留 150 组、最多 3 MiB。流水在内存中保留最近 250 次、最多 8 MiB，后台重启后清空。")}</p>
    </details>
  );
}
