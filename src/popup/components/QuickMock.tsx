import { diagnosticText } from "../../i18n/diagnostics";
import { uiLabel, t } from "../../i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { X, Zap } from "lucide-react";
import type { DiscoveredRequest, MockRule, TemporaryDuration } from "../../shared/types";
import { createRuleFromRequest } from "../../shared/rule-utils";
import { durations, presetResponse, presets } from "../../shared/response-presets";
import type { Bookmark } from "../use-bookmarks";

export function QuickMock({
  request,
  bookmark,
  pageOrigin,
  onBookmark,
  onRun,
  onClose,
}: {
  request: DiscoveredRequest;
  bookmark?: Bookmark;
  pageOrigin: string | null;
  onBookmark: (value: Partial<Bookmark>) => void;
  onRun: (rule: MockRule, duration: TemporaryDuration) => Promise<void>;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = panel.current?.closest(".request-row");
    const list = row?.closest(".workspace-content");
    if (!row || !list) return;
    row.scrollIntoView({ block: row.clientHeight > list.clientHeight ? "start" : "nearest" });
  }, []);
  const [duration, setDuration] = useState<TemporaryDuration>("once");
  const [name, setName] = useState(bookmark?.name ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (preset: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const rule = createRuleFromRequest(request, undefined, pageOrigin);
      const response = presetResponse(rule.response, preset);
      const label = uiLabel(presets[preset as keyof typeof presets]);
      await onRun({ ...rule, name: label + " · " + (bookmark?.name || rule.name), response }, duration);
      onClose();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () => onBookmark({ name: name.trim() });
  const dismiss = () => {
    const trigger = panel.current?.closest(".request-row")?.querySelector<HTMLButtonElement>(".quick-toggle");
    onClose();
    trigger?.focus({ preventScroll: true });
  };
  return (
    <div
      ref={panel}
      className="quick-mock"
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing && event.key === "Escape") dismiss();
      }}
    >
      <div className="quick-heading">
        <Zap size={15} />
        <strong>{t("快速模拟")}</strong>
        <select
          aria-label={t("快速模拟范围")}
          value={duration}
          onChange={(event) => setDuration(event.target.value as TemporaryDuration)}
        >
          {Object.entries(durations).map(([id, label]) => (
            <option key={id} value={id}>
              {uiLabel(label)}
            </option>
          ))}
        </select>
        <button type="button" className="icon-button" onClick={dismiss} aria-label={t("关闭快速模拟")}>
          <X size={14} />
        </button>
      </div>
      <p>
        {t("点击即生效，匹配此方法、完整 URL")}
        {request.operationName ? t(" 和当前 GraphQL 操作") : ""}
        {t("。不请求服务器，结束后自动恢复。")}
      </p>
      {[
        { group: t("空数据"), items: ["list", "object", "null", "empty"] },
        { group: t("HTTP 异常"), items: ["401", "403", "404", "429", "500", "503"] },
        { group: t("网络"), items: ["delay", "timeout", "offline"] },
      ].map(({ group, items }) => (
        <div className="quick-presets" role="group" data-group={items[0]} aria-label={group} key={items[0]}>
          <small>{group}</small>
          {items.map((id) => {
            const disabled = id === "delay" && !request.lastLiveResponse?.responseBody.available;
            return (
              <button
                type="button"
                disabled={busy || disabled}
                title={
                  disabled ? t("需先捕获真实响应") : id === "delay" ? t("延迟返回此前捕获的响应") : undefined
                }
                key={id}
                onClick={() => void run(id)}
              >
                {uiLabel(presets[id as keyof typeof presets])}
              </button>
            );
          })}
        </div>
      ))}
      <div className="quick-name">
        <input
          aria-label={t("接口别名")}
          placeholder={t("给这个接口起个别名")}
          value={name}
          maxLength={60}
          onKeyDown={(event) => {
            if (!event.nativeEvent.isComposing && event.key === "Enter") save();
          }}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="button"
          className="link-button"
          disabled={name.trim() === (bookmark?.name ?? "")}
          onClick={save}
        >
          {t("保存别名")}
        </button>
      </div>
      {error && (
        <div className="notice-error" role="alert">
          {diagnosticText(error)}
        </div>
      )}
    </div>
  );
}
