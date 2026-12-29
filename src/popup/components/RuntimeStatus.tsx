import { diagnosticText } from "../../i18n/diagnostics";
import { t, currentLocale, uiLabel } from "../../i18n";
import type { MockRule, MockRuntimeState, MockScenario, RuleRuntimeStats } from "../../shared/types";
import { describeRuntimeChanges } from "../../domain/runtime-status";

export function RuntimeStatus({
  state,
  rules,
  scenarios,
  stats,
  pageOrigin,
  busy,
  onRecover,
  onRules,
  onInspect,
  onApplyScene,
}: {
  state: Partial<MockRuntimeState>;
  rules: MockRule[];
  scenarios: MockScenario[];
  stats: RuleRuntimeStats;
  pageOrigin: string | null;
  busy: boolean;
  onRecover: () => void;
  onRules: () => void;
  onInspect: () => void;
  onApplyScene: (id: string) => void;
}): React.JSX.Element | null {
  const { changed, notLoaded, sceneChanged, scene } = describeRuntimeChanges(
    state,
    rules,
    scenarios,
    pageOrigin,
  );
  const loaded = state.loadedRules ?? {};
  const lastHit = Object.entries(stats)
    .filter(([, stat]) => stat.lastHitAt !== null)
    .sort((a, b) => b[1].lastHitAt! - a[1].lastHitAt!)[0];
  const lastFailure = Object.entries(stats)
    .filter(([, stat]) => stat.lastFailedAt !== null)
    .sort((a, b) => b[1].lastFailedAt! - a[1].lastFailedAt!)[0];
  const pending = changed.length > 0 || sceneChanged;
  const transitioning =
    state.phase === "connecting" || state.phase === "restoring" || state.phase === "stopping";
  const scenarioName = state.scenarioId ? state.scenarioName : uiLabel(state.scenarioName ?? "当前规则");
  const heading =
    state.phase === "connecting"
      ? t("正在连接 Mock…")
      : state.phase === "restoring"
        ? t("正在恢复场景…")
        : state.phase === "stopping"
          ? t("正在停止 Mock…")
          : state.connected
            ? t("运行中 · {0}", scenarioName)
            : state.phase === "failed"
              ? t("Mock 连接中断")
              : t("Mock 未运行");
  if (!state.enabled && !state.connected && !state.hasSnapshot && !transitioning && state.phase !== "failed")
    return null;
  return (
    <section
      className={`runtime-summary ${state.connected ? "runtime-running" : ""} ${pending ? "runtime-summary-pending" : ""}`}
      aria-label={t("当前 Tab 运行状态")}
    >
      <div className="runtime-summary-heading">
        <button className="link-button" onClick={onInspect} aria-label={t("诊断运行快照")}>
          {t("诊断")}
        </button>
        <strong>{heading}</strong>
        <span>{t("{0} 条生效规则", Object.keys(loaded).length)}</span>
      </div>
      {state.connected && (
        <p className={!pending && Object.keys(loaded).length > 0 ? "synced" : ""}>
          {pending
            ? t(
                "{0} 条规则有变化{1}；重新应用后生效",
                changed.length,
                sceneChanged ? t("，场景配置已变化") : "",
              )
            : Object.keys(loaded).length === 0
              ? t("当前快照没有规则，请先应用规则或场景")
              : t("已加载规则与保存版本一致")}
        </p>
      )}
      {!state.connected && state.hasSnapshot && (
        <p>{t("已保留场景「{0}」。恢复后继续使用上次快照，顺序响应从第一步开始。", scenarioName)}</p>
      )}

      {state.phase === "failed" && <p>{t("若打开了 DevTools 或其他调试器，请先关闭，再恢复 Mock。")}</p>}
      {state.connected && lastHit && (
        <p
          className="latest-hit"
          title={state.loadedRuleNames?.[lastHit[0]] ?? rules.find((rule) => rule.id === lastHit[0])?.name}
        >
          {t("最近命中 ·")}{" "}
          {state.loadedRuleNames?.[lastHit[0]] ??
            rules.find((rule) => rule.id === lastHit[0])?.name ??
            lastHit[0]}{" "}
          · v{lastHit[1].lastHitRevision ?? "?"} · {lastHit[1].lastHitVariantId ?? "default"} ·{" "}
          {new Date(lastHit[1].lastHitAt!).toLocaleTimeString(currentLocale())}
        </p>
      )}
      {lastFailure && (
        <details>
          <summary>
            {t("最近执行失败 ·")} {new Date(lastFailure[1].lastFailedAt!).toLocaleTimeString(currentLocale())}
          </summary>
          <p>{diagnosticText(lastFailure[1].lastError ?? "")}</p>
        </details>
      )}
      {state.connected && (changed.length > 0 || notLoaded.length > 0) && (
        <details>
          <summary>{t("规则变化与未加载项")}</summary>
          <ul>
            {changed.map((rule) => (
              <li key={rule.id}>
                {rule.name}
                {t("：")}
                {rule.removed ? t("已从规则库删除，旧快照仍在运行") : t("有新保存版本待应用")}
              </li>
            ))}
            {notLoaded.map((rule) => (
              <li key={rule.id}>
                {rule.name}
                {t("：已默认启用，未包含在当前运行快照")}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="runtime-summary-actions">
        {!state.connected && state.hasSnapshot && (
          <button className="secondary-button" disabled={busy || transitioning} onClick={onRecover}>
            {t("恢复上次场景")}
          </button>
        )}
        {pending && scene && (
          <button
            className="secondary-button"
            disabled={busy || transitioning}
            onClick={() => onApplyScene(scene.id)}
          >
            {t("应用场景最新版本")}
          </button>
        )}
        {pending && !scene && (
          <button className="secondary-button" onClick={onRules}>
            {t("查看规则")}
          </button>
        )}
      </div>
    </section>
  );
}
