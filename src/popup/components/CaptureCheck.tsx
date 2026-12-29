import { t } from "../../i18n";
import { Activity } from "lucide-react";
import type { CaptureOptions, DiscoveredRequest } from "../../shared/types";
import { matchesSource } from "../request-filter";

export function CaptureCheck({
  requests,
  historyMode,
  enabled,
  connected,
  options,
  hidden,
  onShow,
}: {
  requests: DiscoveredRequest[];
  historyMode: boolean;
  enabled: boolean;
  connected: boolean;
  options?: CaptureOptions;
  hidden: number;
  onShow: (source: string) => void;
}) {
  const count = (source: string) => requests.filter((item) => matchesSource(item, source)).length;
  const cached = count("cache");
  const sw = count("service-worker");
  const unavailable = count("unavailable");
  const metric = (label: string, source: string, value: number) => (
    <button
      type="button"
      onClick={() => onShow(source)}
      disabled={!value}
      title={value ? t("查看对应记录") : undefined}
    >
      <strong>{value}</strong>
      {label}
    </button>
  );
  return (
    <section className="capture-check" aria-label={t("记录检查")}>
      <div className="inspector-heading">
        <Activity size={16} />
        <strong>{t("记录检查")}</strong>
        <small>
          {connected ? t("已连接") : enabled ? t("等待连接") : t("记录已关闭")} ·{" "}
          {historyMode ? t("流水") : t("聚合")}
        </small>
      </div>
      <div className="capture-metrics">
        {metric(historyMode ? t("已保留调用") : t("接口组"), "all", requests.length)}
        {metric(t("HTTP 缓存"), "cache", cached)}
        {metric("Service Worker", "service-worker", sw)}
        {metric(t("正文不可用"), "unavailable", unavailable)}
      </div>
      {hidden > 0 && (
        <button type="button" className="link-button" onClick={() => onShow("all")}>
          {t("当前筛选隐藏了 {0} 条记录，清除筛选并查看", hidden)}
        </button>
      )}
      {!connected && <p>{t("连接前的请求无法补录。可在「请求」开启记录后重新触发。")}</p>}
      {connected && !!(sw || cached) && (
        <p>
          {t("在「请求 → 记录选项」可临时")}
          {cached > 0 && (options?.disableCache ? t("禁用 HTTP 缓存（已开启）") : t("禁用 HTTP 缓存"))}
          {cached > 0 && sw > 0 && t("或")}
          {sw > 0 &&
            (options?.bypassServiceWorker ? t("绕过 Service Worker（已开启）") : t("绕过 Service Worker"))}
          {t("，再触发接口。")}
        </p>
      )}
      {unavailable > 0 && (
        <p>
          {t("正文不可用的原因见请求详情。")}
          {!historyMode && t("聚合列表超出预算时，可以在流水中查找最近的原文。")}
        </p>
      )}
      <details>
        <summary>{t("仍然找不到接口？")}</summary>
        <ul>
          <li>{t("确认左上角绑定的是目标网页。首屏接口可在开启记录后刷新网页。")}</li>
          <li>{t("同一地址可能合并成一组。用「流水」逐次查看，用「进行中」查看长连接和未结束的请求。")}</li>
          <li>
            {t(
              "应用从内存或本地数据库取数时可能没有网络请求。页面资源、自动预检、共享 Worker 和 Service Worker 的内部请求不单列。",
            )}
          </li>
        </ul>
      </details>
      <small>
        {t("仅统计当前保留的")}
        {historyMode ? t("调用") : t("各组最近一次响应")}
        {t("，同一条记录可属于多个类别。")}
      </small>
    </section>
  );
}
