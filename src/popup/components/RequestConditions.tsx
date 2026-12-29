import { t } from "../../i18n";
import { useMemo } from "react";
import type { DiscoveredRequest, JsonPrimitive, MockRule } from "../../shared/types";
import { pointer } from "../../domain/json-patch";

const sensitive = /auth|cookie|token|password|secret|signature|api[-_]?key|session|csrf|jwt/i;

export function requestFields(body: string | null | undefined) {
  const fields: [string, JsonPrimitive][] = [];
  if (!body) return fields;
  function visit(path: string, value: unknown, depth: number) {
    if (depth > 10 || fields.length >= 100) return;
    if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (!sensitive.test(key)) visit(path + pointer(key), child, depth + 1);
        if (fields.length >= 100) break;
      }
    } else if (
      path &&
      (value === null ||
        typeof value === "boolean" ||
        (typeof value === "number" &&
          Number.isFinite(value) &&
          (!Number.isInteger(value) || Number.isSafeInteger(value))) ||
        (typeof value === "string" && value.length <= 500))
    )
      fields.push([path, value]);
  }
  try {
    visit("", JSON.parse(body), 0);
  } catch {
    /* Plain text or absent body. */
  }
  return fields;
}

export function RequestConditions({
  request,
  match,
  onChange,
}: {
  request?: DiscoveredRequest;
  match: MockRule["match"];
  onChange: (match: MockRule["match"]) => void;
}) {
  const fields = useMemo(() => requestFields(request?.requestBody), [request?.requestBody]);
  const headers = Object.entries(request?.requestHeaders ?? {}).filter(
    ([key, value]) =>
      !sensitive.test(key) &&
      value !== "[redacted]" &&
      !/^(?:sec-|:|content-length|user-agent|host|connection)/i.test(key) &&
      value.length <= 500,
  );
  let params: URLSearchParams;
  try {
    params = new URL(match.url, "https://example.invalid").searchParams;
  } catch {
    params = new URLSearchParams();
  }
  const keys = [...new Set(params.keys())];
  const selected = keys.filter(
    (key) => match.queryMode !== "ignore" && !match.ignoredQueryKeys?.includes(key),
  );
  if (!fields.length && !keys.length && !headers.length) return null;
  const setQuery = (list: string[]) => {
    onChange({
      ...match,
      queryMode: !list.length ? "ignore" : "subset",
      ignoredQueryKeys: keys.filter((key) => !list.includes(key)),
    });
  };
  const toggle = (key: string, value: JsonPrimitive, checked: boolean, header: boolean) => {
    if (header) {
      const next = Object.fromEntries(
        Object.entries(match.headers ?? {}).filter(([name]) => name.toLowerCase() !== key.toLowerCase()),
      );
      if (checked) Object.defineProperty(next, key, { value: String(value), enumerable: true });
      onChange({ ...match, headers: next });
    } else {
      const next = { ...match.bodyFields, [key]: value };
      if (!checked) delete next[key];
      onChange({ ...match, bodyFields: next });
    }
  };
  const count =
    selected.length + Object.keys(match.bodyFields ?? {}).length + Object.keys(match.headers ?? {}).length;
  return (
    <details className="inspector-disclosure request-conditions">
      <summary>
        {t("勾选请求条件")} <span>{count ? t("已选 ") + count : t("不限参数")}</span>
      </summary>
      <div className="condition-picker">
        {!!keys.length && (
          <>
            <div>
              <strong>{t("Query")}</strong>
              <button
                className="link-button"
                type="button"
                onClick={() =>
                  setQuery(
                    keys.filter(
                      (key) => !/^(?:_+|t|ts|timestamp|nonce|cachebust|cachebuster|random|_t)$/i.test(key),
                    ),
                  )
                }
              >
                {t("忽略时间戳等")}
              </button>
              <button className="link-button" type="button" onClick={() => setQuery([])}>
                {t("全不选")}
              </button>
            </div>
            {keys.map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  aria-label={t("Query") + " " + key}
                  checked={selected.includes(key)}
                  onChange={(event) =>
                    setQuery(
                      event.target.checked ? [...selected, key] : selected.filter((item) => item !== key),
                    )
                  }
                />
                <code>{key}</code>
                <span>{sensitive.test(key) ? "••••" : params.getAll(key).join(" · ")}</span>
              </label>
            ))}
            <small>
              {match.queryMode === "exact"
                ? t("精确匹配全部未忽略的参数")
                : match.queryMode === "subset"
                  ? t("仅要求包含已勾选的参数和值，允许其他参数")
                  : t("忽略全部 Query 参数")}
            </small>
          </>
        )}
        {!!fields.length && <strong>{t("JSON Body")}</strong>}
        {fields.map(([key, value]) => (
          <label key={key}>
            <input
              type="checkbox"
              aria-label={t("Body") + " " + key}
              checked={match.bodyFields?.[key] === value}
              onChange={(event) => toggle(key, value, event.target.checked, false)}
            />
            <code>{key}</code>
            <span>{JSON.stringify(value)}</span>
          </label>
        ))}
        {!!headers.length && <strong>{t("Request Headers")}</strong>}
        {headers.map(([key, value]) => (
          <label key={key}>
            <input
              type="checkbox"
              aria-label={t("Header") + " " + key}
              checked={Object.entries(match.headers ?? {}).some(
                ([name, expected]) => name.toLowerCase() === key.toLowerCase() && expected === value,
              )}
              onChange={(event) => toggle(key, value, event.target.checked, true)}
            />
            <code>{key}</code>
            <span>{value}</span>
          </label>
        ))}
        <small>{t("只展示可直接匹配的常用字段。保存前请检查是否包含私密信息。")}</small>
      </div>
    </details>
  );
}
