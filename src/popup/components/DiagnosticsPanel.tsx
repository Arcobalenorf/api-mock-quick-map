import { diagnosticText } from "../../i18n/diagnostics";
import { t, currentLocale } from "../../i18n";
import { CircleCheck, ClipboardCopy, Trash2 } from "lucide-react";
import type { MockRule, RuntimeDiagnostic } from "../../shared/types";

interface DiagnosticsPanelProps {
  diagnostics: RuntimeDiagnostic[];
  rules: MockRule[];
  onCopy: () => void;
  onClear: () => void;
}

export function DiagnosticsPanel({
  diagnostics,
  rules,
  onCopy,
  onClear,
}: DiagnosticsPanelProps): React.JSX.Element {
  if (diagnostics.length === 0) {
    return (
      <div className="empty-state">
        <CircleCheck size={23} />
        <span>{t("暂无运行诊断")}</span>
        <small>{t("调试器断开或响应替换失败时会记录在这里")}</small>
      </div>
    );
  }
  return (
    <div className="diagnostics-panel">
      <div className="diagnostics-actions">
        <h3>{t("运行诊断")}</h3>
        <button type="button" className="secondary-button" onClick={onCopy}>
          <ClipboardCopy size={15} />
          {t("复制")}
        </button>
        <button type="button" className="secondary-button danger-button" onClick={onClear}>
          <Trash2 size={15} />
          {t("清空")}
        </button>
      </div>
      <div className="diagnostic-list">
        {diagnostics.map((diagnostic) => (
          <article className={`diagnostic-row diagnostic-${diagnostic.level}`} key={diagnostic.id}>
            <div className="diagnostic-meta">
              <code>{diagnostic.code}</code>
              <time>{new Date(diagnostic.occurredAt).toLocaleString(currentLocale())}</time>
            </div>
            <p>{diagnosticText(diagnostic.message)}</p>
            {diagnostic.ruleId !== null && (
              <small>
                {t("规则")}
                {t("：")}
                {rules.find((rule) => rule.id === diagnostic.ruleId)?.name ?? diagnostic.ruleId}
              </small>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
