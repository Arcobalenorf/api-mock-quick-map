import { t } from "../../i18n";
import { useLayoutEffect, useRef, useState } from "react";
import type { MockRule } from "../../shared/types";

const EMPTY_CONDITIONS = Object.freeze({});

export function AdvancedMatchFields({
  match,
  onChange,
  resetVersion = 0,
}: {
  match: MockRule["match"];
  onChange: (match: MockRule["match"]) => void;
  resetVersion?: number;
}): React.JSX.Element {
  return (
    <details className="inspector-disclosure">
      <summary>{t("更多匹配条件")}</summary>
      <div className="advanced-match-fields">
        <label>
          {t("路径匹配")}
          <select
            value={match.type}
            onChange={(event) =>
              onChange({ ...match, type: event.target.value as MockRule["match"]["type"] })
            }
          >
            <option value="exact">{t("精确路径")}</option>
            <option value="pattern">{t("路径参数，如 /users/:id")}</option>
          </select>
        </label>
        <label>
          {t("忽略的 Query 参数（逗号分隔）")}
          <input
            value={(match.ignoredQueryKeys ?? []).join(", ")}
            onChange={(event) =>
              onChange({ ...match, ignoredQueryKeys: event.target.value.split(",").map((key) => key.trim()) })
            }
          />
        </label>
        <JsonConditions
          key={`headers:${resetVersion}`}
          label={t("Request Headers 条件")}
          value={match.headers ?? EMPTY_CONDITIONS}
          onChange={(value) => onChange({ ...match, headers: value as Record<string, string> })}
        />
        <JsonConditions
          key={`body:${resetVersion}`}
          label={t("JSON Body 条件")}
          value={match.bodyFields ?? EMPTY_CONDITIONS}
          onChange={(value) =>
            onChange({ ...match, bodyFields: value as NonNullable<MockRule["match"]["bodyFields"]> })
          }
        />
        <small>
          {t("Body 示例：")}
          {`{"/operationName":"GetUser","/variables/id":7}`}
          {t("。使用 JSON Pointer 精确匹配指定字段。")}
        </small>
      </div>
    </details>
  );
}

function JsonConditions({
  label,
  value,
  onChange,
}: {
  label: string;
  value: object;
  onChange: (value: object) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<{ value: object; text: string; error: "请修正 JSON 后再保存" | null }>(
    () => ({ value, text: JSON.stringify(value, null, 2), error: null }),
  );
  const input = useRef<HTMLTextAreaElement>(null);
  if (draft.value !== value) {
    setDraft({ value, text: JSON.stringify(value, null, 2), error: null });
  }
  const validationMessage = draft.error ? t(draft.error) : "";
  useLayoutEffect(() => {
    input.current?.setCustomValidity(validationMessage);
  }, [validationMessage]);
  return (
    <label>
      {label}
      <textarea
        ref={input}
        aria-label={label}
        value={draft.text}
        onChange={(event) => {
          const next = event.target.value;
          try {
            const parsed: unknown = JSON.parse(next);
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
              throw new Error(t("条件必须是对象"));
            setDraft({ value: parsed, text: next, error: null });
            onChange(parsed);
          } catch {
            setDraft({ value, text: next, error: "请修正 JSON 后再保存" });
          }
        }}
      />
      {draft.error !== null && <small className="notice-error">{validationMessage}</small>}
    </label>
  );
}
