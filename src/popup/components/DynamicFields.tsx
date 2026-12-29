import { diagnosticText } from "../../i18n/diagnostics";
import { uiLabel, t } from "../../i18n";
import { useMemo, useState } from "react";
import {
  dynamicSources,
  dynamicTargets,
  renderDynamicJson,
  type DynamicSource,
} from "../../domain/dynamic-json";
import { applyEdits } from "../../domain/json-patch";
import { formatJsonIfFits } from "../../shared/format-json";
import type { DiscoveredRequest, MockResponse } from "../../shared/types";
import { requestFields } from "./RequestConditions";

export function DynamicFields({
  response,
  request,
  url,
  onChange,
}: {
  response: MockResponse;
  request?: DiscoveredRequest;
  url: string;
  onChange: (response: MockResponse) => void;
}) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<DynamicSource>("timestamp");
  const [path, setPath] = useState<string>();
  const [key, setKey] = useState("");
  const [preview, setPreview] = useState<{ body: string; result: string; url: string }>();
  const [error, setError] = useState("");
  const parsed = useMemo(() => {
    if (!open) return { fields: [] };
    try {
      return { fields: dynamicTargets(response.body) };
    } catch (cause) {
      return { fields: [], error: (cause as Error).message };
    }
  }, [response.body, open]);
  const selected = parsed.fields.some(([name]) => name === path) ? path : parsed.fields[0]?.[0];
  const parameter = source === "query" || source === "body";
  const suggestions = useMemo(() => {
    if (!open) return [];
    if (source === "body") return requestFields(request?.requestBody).map(([name]) => name);
    if (source !== "query") return [];
    try {
      return [...new Set(new URL(url, "https://example.invalid").searchParams.keys())];
    } catch {
      return [];
    }
  }, [request?.requestBody, open, source, url]);
  const token = "{{" + source + (parameter ? ":" + key : "") + "}}";
  const assign = () => {
    try {
      if (selected === undefined) throw new Error(t("请先添加可替换的字段"));
      if (parameter && (!key || /[{}]/.test(key) || (source === "body" && !key.startsWith("/"))))
        throw new Error(t("请填写参数名或有效的 JSON Pointer"));
      const body = formatJsonIfFits(
        applyEdits(response.body, [{ path: selected, op: "replace", value: JSON.stringify(token) }]),
      );
      onChange({ ...response, body, dynamic: true, bodySource: "manual" });
      setError("");
      setPreview(undefined);
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const inspect = () => {
    try {
      const result = renderDynamicJson(response.body, {
        url,
        body: request?.requestBody,
        count: 1,
        now: Date.now(),
        uuid: () => crypto.randomUUID(),
      });
      setPreview({ body: response.body, url, result: formatJsonIfFits(result) });
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  return (
    <details
      className="inspector-disclosure dynamic-fields"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {t("动态字段 · 时间 / UUID / 请求参数")} {response.dynamic && <b>{t("已开启")}</b>}
      </summary>
      {open && (
        <div>
          <label>
            {t("响应字段")}
            <select
              aria-label={t("动态响应字段")}
              disabled={!parsed.fields.length}
              value={selected ?? ""}
              onChange={(event) => setPath(event.target.value)}
            >
              {parsed.fields.map(([name, raw]) => (
                <option key={name} value={name}>
                  {name || t("根节点")} · {raw}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("值来源")}
            <select
              aria-label={t("动态值来源")}
              value={source}
              onChange={(event) => {
                setSource(event.target.value as DynamicSource);
                setKey("");
              }}
            >
              {Object.entries(dynamicSources).map(([id, name]) => (
                <option key={id} value={id}>
                  {uiLabel(name)}
                </option>
              ))}
            </select>
          </label>
          {parameter && (
            <label>
              {source === "query" ? t("参数名") : t("字段路径")}
              <input
                aria-label={t("动态参数")}
                list="dynamic-options"
                value={key}
                maxLength={1024}
                placeholder={source === "query" ? "page" : "/user/id"}
                onChange={(event) => setKey(event.target.value)}
              />
              <datalist id="dynamic-options">
                {suggestions.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
            </label>
          )}
          <div>
            <code>{token}</code>
            <button
              type="button"
              className="secondary-button"
              disabled={selected === undefined}
              onClick={assign}
            >
              {t("设为动态值")}
            </button>
          </div>
          <p>{t("只替换独立字符串值。缺少的参数或非标量字段返回 null。只选可以公开给页面的数据。")}</p>
          <div>
            <label>
              <input
                type="checkbox"
                checked={!!response.dynamic}
                onChange={(event) => onChange({ ...response, dynamic: event.target.checked })}
              />
              {t("启用动态替换")}
            </label>
            <button type="button" className="link-button" disabled={!response.dynamic} onClick={inspect}>
              {t("预览第一次响应")}
            </button>
          </div>
          {(error || parsed.error) && (
            <small role="alert" className="notice-error">
              {diagnosticText(error || parsed.error || "")}
            </small>
          )}
          {response.dynamic && preview?.body === response.body && preview.url === url && (
            <pre>{preview.result}</pre>
          )}
        </div>
      )}
    </details>
  );
}
