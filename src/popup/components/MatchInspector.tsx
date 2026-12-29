import { MatchChecks } from "./MatchChecks";
import { t } from "../../i18n";
import { useMemo, useState } from "react";
import { explainRuleMatch } from "../../domain/rule-matcher";
import { HTTP_METHODS, type MockRule } from "../../shared/types";

export function MatchInspector({
  rules,
  pageOrigin,
  initialMethod,
  initialUrl,
  initialBody = "",
  initialHeaders = {},
}: {
  rules: MockRule[];
  pageOrigin: string | null;
  initialMethod: string;
  initialUrl: string;
  initialBody?: string;
  initialHeaders?: Record<string, string>;
}): React.JSX.Element {
  const [method, setMethod] = useState(initialMethod);
  const [url, setUrl] = useState(initialUrl);
  const [body, setBody] = useState(initialBody);
  const [selectedId, setSelectedId] = useState("");
  const results = useMemo(() => {
    const request = { method, url, pageOrigin, body, headers: initialHeaders };
    return rules
      .map((rule) => ({ rule, explanation: explainRuleMatch(rule, request) }))
      .sort(
        (a, b) =>
          b.explanation.checks.filter((c) => c.matched).length -
          a.explanation.checks.filter((c) => c.matched).length,
      );
  }, [rules, method, url, pageOrigin, body, initialHeaders]);
  const selected = results.find((item) => item.rule.id === selectedId) ?? results[0];
  const matches = results.filter((item) => item.explanation.matched);
  return (
    <div className="match-inspector">
      <div className="match-inputs">
        <select
          aria-label={t("试匹配 Method")}
          value={method}
          onChange={(event) => setMethod(event.target.value)}
        >
          {HTTP_METHODS.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
        <input
          aria-label={t("试匹配 URL")}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          spellCheck={false}
        />
      </div>
      <textarea
        aria-label={t("试匹配 Body")}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder={t("可选：JSON 请求体")}
      />
      <p role="status">
        {matches.length === 1
          ? t("匹配：{0}", matches[0]!.rule.name)
          : matches.length > 1
            ? t("规则存在歧义，将放行真实网络")
            : t("没有匹配规则，将放行真实网络")}
      </p>
      <small>{t("此处只检查当前规则条件；实际执行结果请查看命中记录和运行状态。")}</small>
      {selected !== undefined && (
        <>
          <select
            aria-label={t("检查规则")}
            value={selected.rule.id}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            {results.map(({ rule }) => (
              <option key={rule.id} value={rule.id}>
                {rule.name}
              </option>
            ))}
          </select>
          <MatchChecks checks={selected.explanation.checks} />
        </>
      )}
    </div>
  );
}
