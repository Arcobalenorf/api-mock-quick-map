import type { MatchCheck } from "../../domain/rule-matcher";
import { t, uiLabel } from "../../i18n";

function fieldTitle(field: string) {
  if (field.startsWith("Header ")) return t("Header") + field.slice(6);
  if (field.startsWith("Body ")) return t("Body") + field.slice(4);
  return uiLabel(field);
}

function valueLabel(check: MatchCheck, side: "expected" | "actual") {
  const value = check[side];
  // Headers are raw user data. JSON strings are quoted by describeCondition.
  if (check.field.startsWith("Header ")) {
    return side === "actual" && check.missing ? t("（缺失或 Body 不可用）") : value;
  }
  if (check.field === "规则") return value === "启用" ? t("启用") : t("已禁用");
  if (check.field === "Query" && side === "expected") {
    const mode = value.split(" ", 1)[0];
    if (mode === "精确" || mode === "包含") {
      const params = value.slice(mode.length + 1);
      return t(mode) + " " + (params === "（空）" ? t("（空）") : params);
    }
  }
  return uiLabel(value);
}

export function MatchChecks({ checks }: { checks: MatchCheck[] }) {
  return (
    <div className="match-checks">
      {checks.map((check) => (
        <div key={check.field} className={check.matched ? "check-pass" : "check-fail"}>
          <strong>
            {check.matched ? "✓" : "×"} {fieldTitle(check.field)}
          </strong>
          <span>
            {t("期望：")}
            {valueLabel(check, "expected")}
          </span>
          <span>
            {t("实际：")}
            {valueLabel(check, "actual")}
          </span>
        </div>
      ))}
    </div>
  );
}
