import { t } from "../../i18n";
import { useMemo, useState } from "react";
import { diffBody } from "../../domain/json-tools";
import { diffJson } from "../../domain/response-diff";
import type { DiscoveredResponseSnapshot, MockResponse } from "../../shared/types";

export function ResponseDiff({
  original,
  response,
  previewBody,
}: {
  original: DiscoveredResponseSnapshot | null;
  response: MockResponse;
  previewBody: string;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const missing = t("（不存在）");
  const diff = useMemo(() => {
    if (!open || !original?.responseBody.available) return null;
    // Live edits ignore saved sample headers and status. Only show changes
    // the user can control. Compare JSON tokens without rounding large IDs.
    const meta = response.edits
      ? { changes: [], truncated: false }
      : diffJson(
          { status: original.statusCode, headers: normalizeHeaders(original.responseHeaders) },
          { status: response.statusCode, headers: normalizeHeaders(response.headers) },
          200,
          missing,
        );
    const limit = 200 - meta.changes.length;
    const before = original.responseBody.value;
    const body =
      response.bodyType === "json"
        ? diffBody(before, previewBody, limit, missing)
        : diffJson(before, previewBody, limit, missing);
    return {
      changes: [
        ...meta.changes,
        ...body.changes.map((item) => ({
          ...item,
          path: "/body" + (item.path === "/" ? "" : item.path),
        })),
      ],
      truncated: meta.truncated || body.truncated,
    };
  }, [open, original, response, previewBody, missing]);
  return (
    <details className="inspector-disclosure" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("与创建时的真实响应对比")}</summary>
      {open &&
        (!diff ? (
          <div className="diff-empty">{t("缺少创建时快照，可从真实请求重新创建。")}</div>
        ) : (
          <div className="response-diff">
            {response.edits && <p>{t("仅预览样例中的正文变化。实际结果以本次服务器响应为准。")}</p>}
            {diff.changes.length === 0 ? (
              <p>{t("与原始响应一致")}</p>
            ) : (
              diff.changes.map((change) => (
                <div className="diff-change" key={change.path}>
                  <strong>{change.path}</strong>
                  <pre className="diff-before">− {change.before}</pre>
                  <pre className="diff-after">+ {change.after}</pre>
                </div>
              ))
            )}
            {diff.truncated && <p>{t("仅展示前 200 项变化。完整内容可在编辑器中查看。")}</p>}
          </div>
        ))}
    </details>
  );
}

function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
}
