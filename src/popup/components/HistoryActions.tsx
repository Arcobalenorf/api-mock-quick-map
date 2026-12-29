import { diagnosticText } from "../../i18n/diagnostics";
import { t, currentLocale } from "../../i18n";
import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { createReplay } from "../../domain/replay";
import { diffBody } from "../../domain/json-tools";
import type { DiscoveredRequest, StoredRuleState } from "../../shared/types";
import { importBundle } from "../extension-api";

function replayVariantName(step: number, status: string | number) {
  return t("第 {0} 次 · {1}", step, status);
}

export function HistoryActions({
  rows,
  selectedIds,
  onSelect,
  origin,
  revision,
  onSaved,
  onClose,
}: {
  rows: DiscoveredRequest[];
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  origin: string;
  revision: number;
  onSaved: (state: StoredRuleState) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"choose" | "diff" | "replay">("choose");
  const [name, setName] = useState(t("接口回放"));
  const [timing, setTiming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const selected = rows.filter((item) => selectedIds.includes(item.id));
  const [after, before] = selected;
  const unavailable = selected.length !== selectedIds.length;
  const saveReplay = async () => {
    if (busy || unavailable) return;
    setBusy(true);
    try {
      const bundle = createReplay(selected, {
        pageOrigin: origin,
        name,
        timing,
        variantName: replayVariantName,
      });
      onSaved(await importBundle(bundle, revision));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="history-actions">
      <div className="history-heading">
        <strong>{t("已选 {0} 次", selected.length)}</strong>
        {mode === "choose" ? (
          <>
            <button
              type="button"
              disabled={busy}
              className="link-button"
              onClick={() => onSelect(selected.length ? [] : rows.slice(0, 50).map((item) => item.id))}
            >
              {selected.length ? t("清空") : rows.length > 50 ? t("前 50 次") : t("全选")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={selected.length !== 2 || unavailable}
              onClick={() => setMode("diff")}
            >
              {t("对比")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={!selected.length || unavailable}
              onClick={() => {
                setError("");
                setMode("replay");
              }}
            >
              {t("存为场景")}
            </button>
          </>
        ) : (
          <button type="button" className="link-button" disabled={busy} onClick={() => setMode("choose")}>
            {t("重新选择")}
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={t("退出选择")}
          disabled={busy}
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </div>
      {unavailable && <p className="notice-error">{t("有记录已被筛掉或移出流水，请重新选择")}</p>}
      {mode === "diff" && selected.length === 2 && before && after && (
        <CallDiff before={before} after={after} />
      )}
      {mode === "replay" && (
        <div className="replay-options">
          <input
            aria-label={t("回放场景名称")}
            value={name}
            maxLength={80}
            placeholder={t("场景名称")}
            onChange={(event) => setName(event.target.value)}
          />
          <label>
            <input type="checkbox" checked={timing} onChange={(event) => setTiming(event.target.checked)} />
            {t("模拟原耗时（最长 30 秒）")}
          </label>
          <p>
            {t(
              "将完整 URL 和页面收到的响应保存在本地。请先检查私密数据。相同方法、URL 和 GraphQL 操作按时间顺序返回，最后一次重复。其他请求体字段不参与匹配。",
            )}
          </p>
          <button
            type="button"
            className="primary-button compact-button"
            disabled={busy || !selected.length || unavailable || !name.trim()}
            onClick={saveReplay}
          >
            {t("保存回放场景")}
          </button>
          {error && (
            <p role="alert" className="notice-error">
              {diagnosticText(error)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function CallDiff({ before, after }: { before: DiscoveredRequest; after: DiscoveredRequest }) {
  const [includeRequest, setIncludeRequest] = useState(false);
  const value = (row: DiscoveredRequest) =>
    includeRequest
      ? row.requestBodyOmitted
        ? null
        : (row.requestBody ?? "")
      : row.responseBody.available
        ? row.responseBody.value
        : null;
  const left = value(before);
  const right = value(after);
  const missing = t("（不存在）");
  const diff = useMemo(
    () => (left !== null && right !== null ? diffBody(left, right, 100, missing) : null),
    [left, right, missing],
  );
  const title = (r: DiscoveredRequest) =>
    (r.error || r.statusCode) + " · " + new Date(r.startedAt).toLocaleTimeString(currentLocale());
  return (
    <div className="call-diff">
      <p>
        {title(before)} → {title(after)}
      </p>
      <div className="segmented-control">
        <button
          type="button"
          className={!includeRequest ? "segment-active" : ""}
          onClick={() => setIncludeRequest(false)}
        >
          {t("响应正文")}
        </button>
        <button
          type="button"
          className={includeRequest ? "segment-active" : ""}
          onClick={() => setIncludeRequest(true)}
        >
          {t("请求正文")}
        </button>
      </div>
      {!diff ? (
        <p>{t("有一侧没有可用正文")}</p>
      ) : !diff.changes.length ? (
        <p>{t("两次正文一致")}</p>
      ) : (
        diff.changes.map((change) => (
          <div className="diff-change" key={change.path}>
            <strong>{change.path}</strong>
            <pre className="diff-before">− {change.before}</pre>
            <pre className="diff-after">+ {change.after}</pre>
          </div>
        ))
      )}
      {diff?.truncated && <p>{t("最多显示 100 处差异")}</p>}
    </div>
  );
}
