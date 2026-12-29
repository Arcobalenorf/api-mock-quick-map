import { t, currentLocale, formatDecimal } from "../../i18n";
import { useState } from "react";
import { QuickMock } from "./QuickMock";
import { bookmarkKey, type Bookmark } from "../use-bookmarks";
import { ClipboardCopy, Pencil, Plus, Star, Zap } from "lucide-react";
import { getOriginalResponse, getAssociatedRule } from "../../shared/rule-utils";
import type { DiscoveredRequest, MockRule, TemporaryDuration } from "../../shared/types";
import { MethodBadge } from "./MethodBadge";

interface RequestListProps {
  requests: DiscoveredRequest[];
  rules: MockRule[];
  pageOrigin: string | null;
  onCreateRule: (request: DiscoveredRequest) => void;
  onEditRule: (rule: MockRule, request: DiscoveredRequest) => void;
  selection?: string[];
  onSelect?: (id: string) => void;
  historyMode: boolean;
  split?: boolean;
  selectedId?: string;
  bookmarks: Record<string, Bookmark>;
  onBookmark: (request: DiscoveredRequest, updates: Partial<Bookmark>) => void;
  onTemporary: (rule: MockRule, duration: TemporaryDuration) => Promise<void>;
  onOpenDetails: (request: DiscoveredRequest) => void;
  onCopyResponse: (request: DiscoveredRequest) => void;
}

export function RequestList({
  requests,
  historyMode,
  split,
  selection,
  onSelect,
  selectedId,
  bookmarks = {},
  onBookmark,
  onTemporary,
  rules,
  pageOrigin,
  onCreateRule,
  onEditRule,
  onOpenDetails,
  onCopyResponse,
}: RequestListProps): React.JSX.Element {
  const [quick, setQuick] = useState<string | null>(null);
  if (requests.length === 0) {
    return (
      <div className="empty-state">
        <span>{t("暂无 API 请求")}</span>
        <small>{t("刷新当前页面后，请求会自动出现在这里")}</small>
      </div>
    );
  }

  return (
    <div
      className="data-list"
      role="list"
      aria-label={t("已记录的请求")}
      onKeyDown={(event) => {
        if (
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          !(event.target instanceof HTMLElement) ||
          !event.target.matches(".request-address-button")
        )
          return;
        const buttons = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>(".request-address-button"),
        ];
        const index = buttons.findIndex((button) => button === event.target);
        const next =
          event.key === "ArrowDown"
            ? Math.min(index + 1, buttons.length - 1)
            : event.key === "ArrowUp"
              ? Math.max(index - 1, 0)
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : -1;
        if (next < 0 || !requests[next]) return;
        event.preventDefault();
        const target = buttons[next];
        target?.focus({ preventScroll: true });
        target?.closest(".request-row")?.scrollIntoView({ block: "nearest" });
        if (split && !selection) onOpenDetails(requests[next]!);
      }}
    >
      {requests.map((request) => {
        const mark = bookmarks[bookmarkKey(pageOrigin, request)];
        const host = getOrigin(request.url);
        const elapsed =
          request.completedAt === null
            ? null
            : Math.max(0, Math.round(request.completedAt - request.startedAt));
        const associatedRule = getAssociatedRule(rules, request, pageOrigin) ?? undefined;
        return (
          <div
            className={
              "request-row" +
              (historyMode ? " history-row" : "") +
              (request.id === selectedId ? " selected-row" : "")
            }
            role="listitem"
            key={request.id}
          >
            <div className="row-main">
              {selection && (
                <input
                  type="checkbox"
                  aria-label={t("选择调用 ") + request.displayUrl}
                  checked={selection.includes(request.id)}
                  disabled={selection.length >= 50 && !selection.includes(request.id)}
                  onChange={() => onSelect?.(request.id)}
                />
              )}
              <button
                type="button"
                className="request-address request-address-button"
                title={t("查看 {0}", request.url)}
                data-request-id={request.id}
                aria-current={request.id === selectedId || undefined}
                onClick={() => (selection ? onSelect?.(request.id) : onOpenDetails(request))}
              >
                <MethodBadge method={request.method} />
                <strong>
                  {mark?.name && <em>{mark.name} · </em>}
                  {request.operationName && <em>{request.operationName} · </em>}
                  <DisplayPath path={request.displayUrl} />
                </strong>
              </button>
              <div className="row-tools">
                <button
                  type="button"
                  className={`icon-button response-copy-button ${hasOriginalBody(request) ? "response-captured" : ""}`}
                  title={
                    hasOriginalBody(request) ? t("复制原始 Response") : t("复制响应元数据（原始正文未捕获）")
                  }
                  aria-label={hasOriginalBody(request) ? t("复制原始 Response") : t("复制响应元数据")}
                  onClick={() => onCopyResponse(request)}
                >
                  <ClipboardCopy size={15} />
                </button>
                <button
                  className="icon-button pin-request"
                  type="button"
                  title={mark?.pinned ? t("取消收藏") : t("收藏并置顶")}
                  aria-label={mark?.pinned ? t("取消收藏") : t("收藏并置顶")}
                  aria-pressed={!!mark?.pinned}
                  onClick={() => onBookmark(request, { pinned: !mark?.pinned })}
                >
                  <Star size={14} fill={mark?.pinned ? "currentColor" : "none"} />
                </button>
              </div>
              <span
                className={`status-code ${request.error !== null || (request.statusCode ?? 0) >= 400 ? "status-error" : (request.statusCode ?? 0) >= 300 ? "status-redirect" : "status-success"}`}
                title={request.error ?? t("HTTP 状态码")}
              >
                {request.error === null ? (request.statusCode ?? "--") : "ERR"}
              </span>
            </div>
            <div className="row-footer">
              <div className="row-metadata">
                <span
                  className={`response-source ${request.patched ? "response-source-patch" : request.responseSource === "mock" ? "response-source-mock" : ""}`}
                  title={
                    request.patched
                      ? t("来自服务器，已局部修改")
                      : request.responseSource === "mock"
                        ? t("该响应来自 Mock")
                        : t("该响应来自真实网络")
                  }
                >
                  {request.patched ? "PATCH" : request.responseSource === "mock" ? "MOCK" : "LIVE"}
                </span>
                {historyMode ? (
                  <time>
                    {new Date(request.startedAt).toLocaleTimeString(currentLocale(), {
                      hour12: false,
                      fractionalSecondDigits: 3,
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    })}
                  </time>
                ) : (
                  <span className="request-host" title={host}>
                    {host}
                  </span>
                )}
                {elapsed !== null && (
                  <span className={elapsed >= 1000 ? "duration seconds" : "duration"} title={elapsed + " ms"}>
                    {elapsed >= 1000 ? formatDecimal(elapsed / 1000, 2) + " s" : elapsed + " ms"}
                  </span>
                )}
                {request.occurrenceCount > 1 && (
                  <span className="occurrence" title={t("共调用 {0} 次", request.occurrenceCount)}>
                    ×{request.occurrenceCount}
                  </span>
                )}
                <span className="transport">
                  {request.context === "worker"
                    ? "Worker"
                    : request.context === "iframe"
                      ? "iframe"
                      : request.cacheSource === "service-worker"
                        ? "SW"
                        : request.cacheSource
                          ? t("缓存")
                          : request.transport}
                </span>
              </div>
              <div className="row-actions">
                <button
                  type="button"
                  className="icon-button quick-toggle"
                  title={t("快速模拟和接口别名")}
                  aria-label={t("快速模拟和接口别名")}
                  aria-expanded={quick === request.id}
                  onClick={() => setQuick(quick === request.id ? null : request.id)}
                >
                  <Zap size={15} />
                </button>
                <button
                  type="button"
                  className={
                    "primary-button compact-button row-mock" + (associatedRule ? " existing-mock" : "")
                  }
                  title={associatedRule ? t("编辑 Mock") : t("创建 Mock")}
                  aria-label={associatedRule ? t("编辑 Mock") : t("创建 Mock")}
                  onClick={() =>
                    associatedRule === undefined ? onCreateRule(request) : onEditRule(associatedRule, request)
                  }
                >
                  {associatedRule === undefined ? <Plus size={13} /> : <Pencil size={13} />}
                  <span>{t("Mock")}</span>
                </button>
              </div>
            </div>
            {quick === request.id && (
              <QuickMock
                request={request}
                pageOrigin={pageOrigin}
                bookmark={mark}
                onBookmark={(changes) => onBookmark(request, changes)}
                onRun={onTemporary}
                onClose={() => setQuick(null)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function DisplayPath({ path }: { path: string }) {
  const index = path.indexOf("?");
  return index < 0 ? (
    path
  ) : (
    <>
      {path.slice(0, index)}
      <span className="query-string">{path.slice(index)}</span>
    </>
  );
}

function hasOriginalBody(request: DiscoveredRequest): boolean {
  return getOriginalResponse(request)?.responseBody.available === true;
}

function getOrigin(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
