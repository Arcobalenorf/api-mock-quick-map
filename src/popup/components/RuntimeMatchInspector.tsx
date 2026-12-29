import { MatchChecks } from "./MatchChecks";
import { diagnosticText } from "../../i18n/diagnostics";
import { t, currentLocale } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import { HTTP_METHODS, type DiscoveredRequest } from "../../shared/types";
import type { RuntimeInspection } from "../../domain/runtime-inspection";
import { inspectRuntimeMatch } from "../extension-api";

export function RuntimeMatchInspector({
  tabId,
  pageOrigin,
  snapshotId,
  request,
}: {
  tabId: number;
  pageOrigin: string | null;
  snapshotId: string | null;
  request?: DiscoveredRequest;
}): React.JSX.Element {
  const [method, setMethod] = useState(request?.method ?? "GET");
  const [url, setUrl] = useState(request?.url ?? "");
  const [body, setBody] = useState(request?.requestBody ?? "");
  const [headers, setHeaders] = useState(JSON.stringify(request?.requestHeaders ?? {}, null, 2));
  const [result, setResult] = useState<RuntimeInspection | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  const invalidate = (): void => {
    generation.current += 1;
    setResult(null);
    setError("");
    setBusy(false);
  };
  const check = async (): Promise<void> => {
    const version = ++generation.current;
    setBusy(true);
    setResult(null);
    setError("");
    try {
      const parsed: unknown = JSON.parse(headers);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        !Object.values(parsed).every((value) => typeof value === "string")
      )
        throw new Error(t("Headers 必须是字符串值的 JSON 对象"));
      const inspected = await inspectRuntimeMatch(tabId, {
        method,
        url,
        body,
        headers: parsed as Record<string, string>,
      });
      if (generation.current !== version) return;
      if ((inspected.connected && inspected.pageOrigin !== pageOrigin) || inspected.snapshotId !== snapshotId)
        throw new Error(t("运行场景已变化，请重新检查"));
      setResult(inspected);
    } catch (cause: unknown) {
      if (generation.current === version) setError(cause instanceof Error ? cause.message : t("检查失败"));
    } finally {
      if (generation.current === version) setBusy(false);
    }
  };
  const matches = result?.rules.filter((rule) => rule.explanation.matched && !rule.shadowed) ?? [];
  return (
    <section className="runtime-inspector" aria-label={t("运行快照诊断")}>
      {!request && <h3 className="inspector-heading">{t("运行快照诊断")}</h3>}
      <p>{t("读取当前 Tab 正在执行的规则。检查不会发送请求或推进顺序响应。")}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void check();
        }}
      >
        <div className="match-inputs">
          <select
            aria-label={t("运行诊断 Method")}
            value={method}
            onChange={(event) => {
              invalidate();
              setMethod(event.target.value as typeof method);
            }}
          >
            {HTTP_METHODS.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <input
            type="url"
            required
            aria-label={t("运行诊断 URL")}
            placeholder="https://api.example.com/users"
            value={url}
            onChange={(event) => {
              invalidate();
              setUrl(event.target.value);
            }}
          />
        </div>
        <details>
          <summary>{t("请求 Header / Body")}</summary>
          <label>
            {t("Headers（JSON）")}
            <textarea
              aria-label={t("运行诊断 Headers")}
              value={headers}
              onChange={(event) => {
                invalidate();
                setHeaders(event.target.value);
              }}
            />
          </label>
          <label>
            {t("Body")}
            <textarea
              aria-label={t("运行诊断 Body")}
              value={body}
              onChange={(event) => {
                invalidate();
                setBody(event.target.value);
              }}
            />
          </label>
          <small>{t("捕获时已脱敏的 Header 不能还原鉴权条件；可在此手动填写用于本次检查。")}</small>
        </details>
        <button className="secondary-button" disabled={busy || pageOrigin === null}>
          {busy ? t("正在检查…") : t("检查运行快照")}
        </button>
      </form>
      {error && <p role="alert">{diagnosticText(error)}</p>}
      {result !== null && (
        <div aria-live="polite">
          <p className="runtime-match-result">
            {!result.connected
              ? t("Mock 未运行，当前没有生效规则")
              : matches.length === 1
                ? t(
                    "匹配运行规则：{0} · v{1} · 下一响应 {2}",
                    matches[0]!.name,
                    matches[0]!.revision,
                    matches[0]!.variantId,
                  )
                : matches.length > 1
                  ? t("运行规则存在歧义，请求将放行真实网络")
                  : t("运行快照未匹配，请求将放行真实网络")}
          </p>
          <small>
            {t("检查时间")} {new Date(result.checkedAt).toLocaleTimeString(currentLocale())} ·{" "}
            {result.strict ? t("Mock 执行失败时终止请求") : t("Mock 执行失败时尝试回退真实网络")}
            {t("。实际结果请查看命中记录。")}
          </small>
          {result.rules.map((rule) => (
            <details key={rule.id} className="runtime-rule-check" open={rule.explanation.matched}>
              <summary>
                {rule.explanation.matched ? "✓" : "×"} {rule.name} ·{" "}
                {rule.temporary ? t("临时规则") : "v" + rule.revision}
                {rule.shadowed ? t(" · 临时规则优先") : ""}
              </summary>
              <MatchChecks checks={rule.explanation.checks} />
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
