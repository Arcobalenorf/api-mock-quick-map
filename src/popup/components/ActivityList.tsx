import { diagnosticText } from "../../i18n/diagnostics";
import { t, formatDecimal } from "../../i18n";
import { useEffect, useState } from "react";
import { Radio } from "lucide-react";
import type { NetworkActivity } from "../../shared/types";
import { getNetworkActivity } from "../extension-api";

export function ActivityList({ tabId, query }: { tabId: number; query: string }) {
  const [data, setData] = useState<{ rows: NetworkActivity[]; now: number }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer: number;
    const update = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const rows = await getNetworkActivity(tabId);
          if (!active) return;
          setData({ rows, now: Date.now() });
          setError("");
        } catch (cause) {
          if (active) setError((cause as Error).message);
        }
      }
      if (active) timer = window.setTimeout(() => void update(), 800);
    };
    void update();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [tabId]);
  const rows =
    data?.rows.filter((row) =>
      [row.method, row.url, row.transport, row.context].join(" ").toLowerCase().includes(query),
    ) ?? [];
  return (
    <section className="activity-list">
      <p>
        <Radio size={14} />{" "}
        {t(
          "查看未完成的请求及最近的长连接。仅观察连接状态和计数，不保存 WebSocket 和 EventSource 消息内容。",
        )}
      </p>
      {error && (
        <div role="alert" className="notice-error">
          {diagnosticText(error)}
        </div>
      )}
      {data && !rows.length && (
        <div className="empty-state compact-empty">
          <span>{query ? t("没有匹配的连接") : t("暂无进行中的请求")}</span>
          <small>{t("普通接口完成后会出现在聚合与流水中")}</small>
        </div>
      )}
      {data &&
        rows.map((item) => {
          const duration = Math.max(0, (item.endedAt ?? data.now) - item.startedAt) / 1000;
          return (
            <article className="activity-row" key={item.id}>
              <div>
                <b>{item.transport}</b> {item.method} · {item.context}
                <span className={item.failed ? "notice-error" : ""}>
                  {item.failed
                    ? t("已中断")
                    : item.endedAt
                      ? t("已关闭")
                      : item.statusCode != null
                        ? t("接收中")
                        : t("等待响应")}{" "}
                  {item.statusCode}
                </span>
              </div>
              <strong>{item.url}</strong>
              <div>
                {formatDecimal(duration)} {t("秒")}
                {item.transport === "WebSocket" ? (
                  <span>{t("发送 {0} 帧 · 接收 {1} 帧", item.sent, item.received)}</span>
                ) : (
                  <span>
                    {item.transport === "SSE" && t("{0} 条消息", item.received) + " · "}
                    {formatDecimal(item.bytes / 1024)} KiB
                  </span>
                )}
              </div>
            </article>
          );
        })}
    </section>
  );
}
