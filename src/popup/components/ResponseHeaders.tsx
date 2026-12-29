import { Plus, Trash2 } from "lucide-react";
import { t } from "../../i18n";
import type { HeaderMap } from "../../shared/types";
import { nextHeaderName } from "../editor-model";

interface ResponseHeadersProps {
  headers: HeaderMap;
  onChange: (headers: HeaderMap) => void;
  onError: (message: string) => void;
}

export function ResponseHeaders({ headers, onChange, onError }: ResponseHeadersProps) {
  const entries = Object.entries(headers);

  const update = (index: number, name: string, value: string) => {
    const key = name.trim().toLowerCase();
    // A duplicate key, including a second blank row, would overwrite a value
    // before the user has a chance to finish typing and save.
    if (entries.some(([existing], i) => i !== index && existing.trim().toLowerCase() === key)) {
      onError(key ? t("Header 名称重复：{0}", name.trim()) : t("Header 名称不能为空"));
      return;
    }
    onChange(Object.fromEntries(entries.map((entry, i) => (i === index ? [name, value] : entry))));
  };

  return (
    <details className="headers-editor" aria-label={t("响应 Headers")}>
      <summary>{t("Response Headers")}</summary>
      <div className="headers-title">
        <strong>{t("Response Headers")}</strong>
        <button
          type="button"
          className="icon-button"
          title={t("添加 Header")}
          aria-label={t("添加 Header")}
          onClick={() => onChange({ ...headers, [nextHeaderName(headers)]: "" })}
        >
          <Plus size={14} />
        </button>
      </div>
      <div className="header-rows">
        {entries.map(([name, value], index) => (
          <div className="header-row" key={index}>
            <input
              aria-label={t("Header {0} 名称", index + 1)}
              value={name}
              spellCheck={false}
              onChange={(event) => update(index, event.target.value, value)}
            />
            <input
              aria-label={t("Header {0} 值", index + 1)}
              value={value}
              spellCheck={false}
              onChange={(event) => update(index, name, event.target.value)}
            />
            <button
              type="button"
              className="icon-button danger-button"
              title={t("删除 Header")}
              aria-label={t("删除 Header {0}", index + 1)}
              onClick={() => onChange(Object.fromEntries(entries.filter((_, i) => i !== index)))}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}
