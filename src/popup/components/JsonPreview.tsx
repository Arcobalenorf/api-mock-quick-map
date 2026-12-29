import { t, useLanguage } from "../../i18n";
import { Fragment, memo } from "react";
import { formatJsonSource } from "../../shared/format-json";

// Treat response data as text throughout. Keep the original string/number tokens, even for 64-bit IDs.
function highlight(line: string) {
  const parts: React.ReactNode[] = [];
  let start = 0;
  for (const match of line.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g)) {
    const token = match[0];
    const end = match.index + token.length;
    const kind =
      token[0] === '"' ? (line[end] === ":" ? "key" : "string") : /^[a-z]/.test(token) ? "atom" : "number";
    parts.push(
      line.slice(start, match.index),
      <span className={"syntax-" + kind} key={match.index}>
        {token}
      </span>,
    );
    start = end;
  }
  parts.push(line.slice(start));
  return parts;
}

export const JsonPreview = memo(function JsonPreview({ value }: { value: string }) {
  useLanguage();
  if (!value) return <div className="details-empty">{t("（空正文）")}</div>;
  if (value.length > 200_000) return <pre>{value}</pre>;
  let source: string;
  try {
    source = formatJsonSource(value);
  } catch {
    return <pre>{value}</pre>;
  }
  if (source.length > 120_000) return <pre>{source}</pre>;
  const lines = source.split("\n");
  if (lines.length > 1600) return <pre>{source}</pre>;
  return (
    <pre className="syntax-code">
      {lines.map((line, index) => (
        <Fragment key={index}>
          {index > 0 && "\n"}
          <span className="code-line" data-line={index + 1}>
            {highlight(line)}
          </span>
        </Fragment>
      ))}
    </pre>
  );
});
