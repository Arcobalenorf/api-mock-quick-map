import { diagnosticText } from "../../i18n/diagnostics";
import { t, currentLocale } from "../../i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { diffBody, generateResponseType } from "../../domain/json-tools";
import { JsonTree } from "./JsonTree";
import { JsonPreview } from "./JsonPreview";
import {
  ArrowLeft,
  ClipboardCopy,
  Clock3,
  CodeXml,
  ListTree,
  Pencil,
  Plus,
  SquarePen,
  Timer,
  X,
} from "lucide-react";
import { getOriginalResponse } from "../../shared/rule-utils";
import type { DiscoveredRequest, DiscoveredResponseSnapshot, HeaderMap, MockRule } from "../../shared/types";
import { MethodBadge } from "./MethodBadge";
import { MatchInspector } from "./MatchInspector";
import { RuntimeMatchInspector } from "./RuntimeMatchInspector";

interface RequestDetailsProps {
  tabId: number;
  runtimeKey: string;
  snapshotId: string | null;
  request: DiscoveredRequest;
  split?: boolean;
  associatedRule: MockRule | null;
  rules: MockRule[];
  pageOrigin: string | null;
  onBack: () => void;
  onCreateRule: (request: DiscoveredRequest, patch?: boolean) => void;
  onEditRule: (rule: MockRule) => void;
  onCopyResponse: (request: DiscoveredRequest) => void;
}

export function RequestDetails({
  tabId,
  runtimeKey,
  snapshotId,
  split,
  request,
  associatedRule,
  rules,
  pageOrigin,
  onBack,
  onCreateRule,
  onEditRule,
  onCopyResponse,
}: RequestDetailsProps): React.JSX.Element {
  const [urlNotice, setUrlNotice] = useState<"复制 URL" | "已复制" | "复制失败">("复制 URL");
  const [section, setSection] = useState("response");
  const scroll = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!split) back.current?.focus({ preventScroll: true });
  }, [split]);
  const live = getOriginalResponse(request);
  const mocked = request.lastMockResponse;
  return (
    <div
      className="details-view"
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          !(event.target instanceof Element && event.target.closest("input,select,textarea"))
        )
          onBack();
      }}
    >
      <header className="details-header">
        <button
          ref={back}
          type="button"
          className="icon-button"
          title={t("返回请求列表")}
          aria-label={t("返回请求列表")}
          onClick={onBack}
        >
          {split ? <X size={17} /> : <ArrowLeft size={18} />}
        </button>
        <MethodBadge method={request.method} />
        <div className="details-title" title={request.url}>
          <strong>{request.displayUrl}</strong>
          <span>{getOrigin(request.url)}</span>
        </div>
        <button
          type="button"
          className="primary-button compact-button"
          onClick={() => (associatedRule === null ? onCreateRule(request) : onEditRule(associatedRule))}
        >
          {associatedRule === null ? <Plus size={15} /> : <Pencil size={15} />}
          {associatedRule === null ? t("创建 Mock") : t("编辑 Mock")}
        </button>
      </header>

      <div className="details-nav">
        <div className="detail-switcher" role="group" aria-label={t("请求详情视图")}>
          {(
            [
              ["response", t("响应")],
              ["request", t("请求信息")],
              ["checks", t("匹配检查")],
            ] as const
          ).map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={value === section}
              onClick={() => {
                setSection(value);
                scroll.current?.scrollTo(0, 0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="details-timing" title={new Date(request.startedAt).toLocaleString(currentLocale())}>
          <span>{request.transport || request.resourceType}</span>
          {request.completedAt !== null && (
            <span>
              <Timer size={13} />
              {Math.max(0, Math.round(request.completedAt - request.startedAt))} ms
            </span>
          )}
          {request.occurrenceCount > 1 && (
            <span>
              <Clock3 size={13} />
              {t("{0} 次", request.occurrenceCount)}
            </span>
          )}
          <button
            type="button"
            className="icon-button"
            title={t("复制原始响应（含状态码和响应头）")}
            aria-label={t("复制原始响应")}
            onClick={() => onCopyResponse(request)}
          >
            <ClipboardCopy size={15} />
          </button>
        </div>
      </div>
      <div className="details-scroll" ref={scroll}>
        <div className="detail-pane" hidden={section !== "response"}>
          {request.appliedRule && (
            <div className="applied-rule">
              <strong>
                {request.appliedRule.temporary
                  ? t("命中临时规则")
                  : t("命中 v") + request.appliedRule.revision}
              </strong>
              <span title={request.appliedRule.name}>{request.appliedRule.name}</span>
              <small>
                {request.appliedRule.variant}
                {request.appliedRule.changes > 0 && t(" · 修改 {0} 项", request.appliedRule.changes)}
              </small>
            </div>
          )}
          {request.error && <div className="request-error">{request.error}</div>}
          {request.responseSource === "mock" && (
            <ResponseSnapshot
              title={request.patched ? t("PATCH Response") : t("MOCK Response")}
              snapshot={mocked}
            />
          )}
          {request.patched && live?.responseBody.available && mocked?.responseBody.available && (
            <ActualChanges before={live.responseBody.value} after={mocked.responseBody.value} />
          )}
          <ResponseSnapshot
            title={t("LIVE Response")}
            snapshot={live}
            onEdit={() => onCreateRule(request, true)}
          />
          {request.responseSource !== "mock" && mocked && (
            <ResponseSnapshot title={t("MOCK Response")} snapshot={mocked} />
          )}
        </div>
        <div className="detail-pane" hidden={section !== "request"}>
          <section className="details-section">
            <div className="details-section-title">
              <h3>{t("Request")}</h3>
              <button
                className="link-button"
                onClick={() => {
                  void navigator.clipboard.writeText(request.url).then(
                    () => setUrlNotice("已复制"),
                    () => setUrlNotice("复制失败"),
                  );
                  window.setTimeout(() => setUrlNotice("复制 URL"), 1800);
                }}
              >
                <ClipboardCopy size={13} />
                {t(urlNotice)}
              </button>
            </div>
            <dl className="metadata-grid">
              <div>
                <dt>URL</dt>
                <dd>{request.url}</dd>
              </div>
              <div>
                <dt>{t("调用次数")}</dt>
                <dd>{request.occurrenceCount}</dd>
              </div>
              <div>
                <dt>{t("最近发生")}</dt>
                <dd>{new Date(request.lastSeenAt).toLocaleString(currentLocale())}</dd>
              </div>
              <div>
                <dt>{t("请求来源")}</dt>
                <dd>
                  {[request.transport ?? request.resourceType, request.context, request.cacheSource]
                    .filter(Boolean)
                    .join(" · ")}
                </dd>
              </div>
            </dl>
            <HeaderTable headers={request.requestHeaders} emptyText={t("没有可显示的 Request Headers")} />
            {request.requestBodyOmitted && (
              <p>{t("请求正文未提供或超出存储预算，无法还原 Body 匹配条件。")}</p>
            )}
            {request.requestBody != null && (
              <details>
                <summary>{t("Request Body")}</summary>
                <div className="response-body-preview" tabIndex={0} role="region" aria-label={t("请求正文")}>
                  <JsonPreview value={request.requestBody} />
                </div>
              </details>
            )}
          </section>
          {!!request.recentOccurrences?.length && (
            <section className="details-section">
              <h3>{t("最近 10 次调用")}</h3>
              {(request.recentOccurrences ?? []).map((item) => (
                <div className="occurrence-record" key={item.requestId}>
                  <span>{new Date(item.startedAt).toLocaleTimeString(currentLocale())}</span>
                  <strong>{item.error !== null ? "ERR" : (item.statusCode ?? "--")}</strong>
                  <span>{item.source === "mock" ? "MOCK" : "LIVE"}</span>
                  <span>
                    {item.completedAt === null
                      ? "--"
                      : `${Math.max(0, Math.round(item.completedAt - item.startedAt))} ms`}
                  </span>
                </div>
              ))}
            </section>
          )}
        </div>
        <div className="detail-pane" hidden={section !== "checks"}>
          <details className="inspector-disclosure" open>
            <summary>{t("用运行快照诊断")}</summary>
            <RuntimeMatchInspector
              key={runtimeKey}
              tabId={tabId}
              pageOrigin={pageOrigin}
              snapshotId={snapshotId}
              request={request}
            />
          </details>
          <details className="inspector-disclosure">
            <summary>{t("用当前规则试匹配")}</summary>
            <MatchInspector
              key={request.id}
              rules={rules}
              pageOrigin={pageOrigin}
              initialMethod={request.method}
              initialUrl={request.url}
              initialBody={request.requestBody ?? ""}
              initialHeaders={request.requestHeaders}
            />
          </details>
        </div>
      </div>
    </div>
  );
}

function ActualChanges({ before, after }: { before: string; after: string }) {
  const missing = t("（不存在）");
  const changes = useMemo(() => diffBody(before, after, 200, missing), [before, after, missing]);
  return (
    <details className="inspector-disclosure actual-changes">
      <summary>
        {t("本次实际修改 · {0} 处差异", changes.changes.length + (changes.truncated ? "+" : ""))}
      </summary>
      {changes.changes.map((change) => (
        <div className="diff-change" key={change.path}>
          <strong>{change.path}</strong>
          <pre className="diff-before">− {change.before}</pre>
          <pre className="diff-after">+ {change.after}</pre>
        </div>
      ))}
    </details>
  );
}

function ResponseSnapshot({
  title,
  snapshot,
  onEdit,
}: {
  onEdit?: () => void;
  title: string;
  snapshot: DiscoveredResponseSnapshot | null;
}): React.JSX.Element {
  const [tree, setTree] = useState(false);
  const [typeNotice, setTypeNotice] = useState("");
  const copyType = async (body: string) => {
    try {
      await navigator.clipboard.writeText(generateResponseType(body));
      setTypeNotice(t("已复制 TypeScript 类型，请根据真实接口检查可选字段"));
    } catch (cause) {
      setTypeNotice((cause as Error).message);
    }
    window.setTimeout(() => setTypeNotice(""), 3500);
  };
  const [copied, setCopied] = useState<"已复制" | "复制失败" | null>(null);
  const body = snapshot?.responseBody.available ? snapshot.responseBody.value : null;
  return (
    <section className="details-section response-details-section">
      <div className="details-section-title">
        <h3>{title}</h3>
        {snapshot !== null && (
          <span
            className={
              "http-status " +
              ((snapshot.statusCode ?? 0) >= 400
                ? "is-error"
                : (snapshot.statusCode ?? 0) >= 300
                  ? "is-redirect"
                  : "")
            }
          >
            {snapshot.statusCode ?? "--"}
          </span>
        )}
        <div className="preview-tools">
          {body !== null && /^\s*[[{]/.test(body) && (
            <button className="link-button" onClick={() => setTree((active) => !active)}>
              {tree ? <CodeXml size={14} /> : <ListTree size={14} />}
              {tree ? t("代码") : t("树形")}
            </button>
          )}
          {body !== null && /^\s*[[{]/.test(body) && (
            <button
              className="link-button"
              title={t("从样例生成并复制 TypeScript 类型")}
              aria-label={t("复制 TS 类型（TypeScript）")}
              onClick={() => void copyType(body)}
            >
              TS
            </button>
          )}
          {body !== null && (
            <button
              className="link-button"
              onClick={() => {
                void navigator.clipboard.writeText(body).then(
                  () => setCopied("已复制"),
                  () => setCopied("复制失败"),
                );
                window.setTimeout(() => setCopied(null), 1800);
              }}
            >
              <ClipboardCopy size={13} />
              {t(copied ?? "复制正文")}
            </button>
          )}
        </div>
      </div>
      {typeNotice && <small role="status">{diagnosticText(typeNotice)}</small>}
      {snapshot === null ? (
        <div className="details-empty">{t("尚无此类响应")}</div>
      ) : (
        <>
          <div className="response-body-preview" tabIndex={0} role="region" aria-label={title + t(" 正文")}>
            {snapshot.responseBody.available ? (
              tree ? (
                <JsonTree source={snapshot.responseBody.value} />
              ) : (
                <JsonPreview value={snapshot.responseBody.value} />
              )
            ) : (
              <span>{getUnavailableReason(snapshot.responseBody.reason)}</span>
            )}
          </div>
          <div className="snapshot-footer">
            {onEdit && body !== null && /^\s*[[{]/.test(body) && (
              <button type="button" className="link-button patch-direct" onClick={onEdit}>
                <SquarePen size={14} />
                {t("从真实响应局部修改")}
              </button>
            )}
            {body !== null && (
              <small>{new TextEncoder().encode(body).length.toLocaleString(currentLocale())} B</small>
            )}
          </div>
          <details>
            <summary>{t("Response Headers")}</summary>
            <HeaderTable headers={snapshot.responseHeaders} emptyText={t("没有 Response Headers")} />
          </details>
        </>
      )}
    </section>
  );
}

function HeaderTable({ headers, emptyText }: { headers: HeaderMap; emptyText: string }): React.JSX.Element {
  const entries = Object.entries(headers);
  if (entries.length === 0) return <div className="details-empty">{emptyText}</div>;
  return (
    <div className="headers-table">
      {entries.map(([name, value]) => (
        <div key={name}>
          <strong>{name}</strong>
          <span>{value}</span>
        </div>
      ))}
    </div>
  );
}

function getOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function getUnavailableReason(reason: string): string {
  if (reason === "recording-disabled") return t("记录关闭时未捕获正文");
  if (reason === "response-body-too-large") return t("正文超过存储预算");
  if (reason === "binary-response-unsupported") return t("二进制正文不支持编辑");
  return t("Chrome 未提供响应正文");
}
