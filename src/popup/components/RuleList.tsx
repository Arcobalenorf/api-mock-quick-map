import { diagnosticText } from "../../i18n/diagnostics";
import { t, currentLocale } from "../../i18n";
import { Braces, Copy, Pencil, Trash2 } from "lucide-react";
import type { MockRule, RuleRuntimeStats } from "../../shared/types";
import { getDisplayUrl } from "../../shared/network-utils";
import { MethodBadge } from "./MethodBadge";
import { Toggle } from "./Toggle";

interface RuleListProps {
  rules: MockRule[];
  stats: RuleRuntimeStats;
  loadedRules: Record<string, { revision: number; variantId: string }>;
  onToggle: (rule: MockRule, enabled: boolean) => void;
  onEdit: (rule: MockRule) => void;
  onDuplicate: (rule: MockRule) => void;
  onDelete: (rule: MockRule) => void;
}

export function RuleList({
  rules,
  stats,
  loadedRules,
  onToggle,
  onEdit,
  onDuplicate,
  onDelete,
}: RuleListProps): React.JSX.Element {
  if (rules.length === 0) {
    return (
      <div className="empty-state compact-empty">
        <Braces size={26} />
        <span>{t("没有匹配的规则")}</span>
        <small>{t("可手动新建规则，也可以从请求列表导入真实响应。")}</small>
      </div>
    );
  }

  return (
    <div className="data-list" role="list">
      {rules.map((rule) => (
        <div
          className={`rule-row ${rule.enabled || loadedRules[rule.id] !== undefined ? "" : "row-disabled"}`}
          role="listitem"
          key={rule.id}
        >
          <div className="row-main">
            <MethodBadge method={rule.match.method} />
            <div className="rule-address" title={rule.match.url}>
              <button type="button" className="rule-url" onClick={() => onEdit(rule)}>
                {getDisplayUrl(rule.match.url)}
              </button>
              <small>
                {URL.canParse(rule.match.url) ? new URL(rule.match.url).host : t("任意域名")} ·{" "}
                {getMatchSummary(rule)}
              </small>
              {typeof rule.match.bodyFields?.["/operationName"] === "string" && (
                <small>GraphQL · {rule.match.bodyFields["/operationName"]}</small>
              )}
              <details className="rule-scope">
                <summary
                  className={
                    !loadedRules[rule.id]
                      ? ""
                      : loadedRules[rule.id]?.revision === rule.revision
                        ? "is-loaded"
                        : "is-stale"
                  }
                >
                  {loadedRules[rule.id] === undefined
                    ? t("未加载到当前 Tab")
                    : t(
                        "已加载 v{0} · {1}",
                        loadedRules[rule.id]!.revision,
                        loadedRules[rule.id]!.revision === rule.revision
                          ? t("与保存版本一致")
                          : t("有新修改待应用"),
                      )}
                </summary>
                <small>
                  {t("页面 ·")} {rule.pageOrigin ?? t("所有页面（旧规则）")} · v{rule.revision ?? 0}
                </small>
                <small>{rule.name}</small>
              </details>
            </div>
            <span
              className={
                "status-code " +
                (rule.response.edits
                  ? "status-patch"
                  : rule.response.failure || rule.response.statusCode >= 400
                    ? "status-error"
                    : "status-success")
              }
              title={rule.response.edits ? t("跟随真实响应，仅修改字段") : undefined}
            >
              {rule.response.edits ? "PATCH" : rule.response.failure ? "ERR" : rule.response.statusCode}
            </span>
          </div>
          <div className="row-footer">
            <small className="rule-evidence">
              {stats[rule.id]?.lastHitAt != null
                ? t(
                    "最近命中 v{0} · {1} · {2}",
                    stats[rule.id]?.lastHitRevision ?? "?",
                    stats[rule.id]?.lastHitVariantId === "default"
                      ? t("默认响应")
                      : (rule.variants?.find((variant) => variant.id === stats[rule.id]?.lastHitVariantId)
                          ?.name ?? t("响应")),
                    new Date(stats[rule.id]!.lastHitAt!).toLocaleTimeString(currentLocale()),
                  )
                : t("等待首次命中")}
            </small>
            <span
              className={`hit-count ${(stats[rule.id]?.failureCount ?? 0) > 0 ? "status-error" : ""}`}
              title={getHitTitle(stats[rule.id])}
            >
              {(stats[rule.id]?.failureCount ?? 0) > 0
                ? `!${stats[rule.id]?.failureCount ?? 0}`
                : `x${stats[rule.id]?.hitCount ?? 0}`}
            </span>
            <div className="row-actions">
              <Toggle
                checked={rule.enabled}
                label={rule.enabled ? t("禁用规则") : t("启用规则")}
                onChange={(enabled) => onToggle(rule, enabled)}
              />
              <button
                type="button"
                className="icon-button"
                title={t("编辑规则")}
                aria-label={t("编辑规则")}
                onClick={() => onEdit(rule)}
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                className="icon-button"
                title={t("复制规则")}
                aria-label={t("复制规则")}
                onClick={() => onDuplicate(rule)}
              >
                <Copy size={15} />
              </button>
              <button
                type="button"
                className="icon-button danger-button"
                title={t("删除规则")}
                aria-label={t("删除规则")}
                onClick={() => onDelete(rule)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function getMatchSummary(rule: MockRule): string {
  const origin = rule.match.originMode === "exact" ? t("Origin 精确") : t("Origin 忽略");
  const query =
    rule.match.queryMode === "exact"
      ? t("Query 精确")
      : rule.match.queryMode === "subset"
        ? t("Query 包含")
        : t("Query 忽略");
  return `${origin} · ${query}`;
}

function getHitTitle(stat: RuleRuntimeStats[string] | undefined): string {
  if (stat !== undefined && stat.failureCount > 0) {
    return t("拦截失败 {0} 次：{1}", stat.failureCount, diagnosticText(stat.lastError ?? t("未知错误")));
  }
  if (stat?.lastHitAt === null || stat === undefined) {
    return t("本次运行尚未命中");
  }
  return t(
    "本次运行命中 {0} 次，最后命中 {1}",
    stat.hitCount,
    new Date(stat.lastHitAt).toLocaleTimeString(currentLocale()),
  );
}
