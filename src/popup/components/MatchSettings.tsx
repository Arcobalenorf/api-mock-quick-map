import { SlidersHorizontal } from "lucide-react";
import { t } from "../../i18n";
import type { DiscoveredRequest, MockRule } from "../../shared/types";
import { AdvancedMatchFields } from "./AdvancedMatchFields";
import { MatchInspector } from "./MatchInspector";
import { RequestConditions } from "./RequestConditions";

type Match = MockRule["match"];

interface MatchSettingsProps {
  draft: MockRule;
  request?: DiscoveredRequest;
  pageOrigin: string | null;
  initialUrl: string;
  resetVersion: number;
  onChange: (match: Match) => void;
}

export function MatchSettings({
  draft,
  request,
  pageOrigin,
  initialUrl,
  resetVersion,
  onChange,
}: MatchSettingsProps) {
  const { match } = draft;
  return (
    <section className="setting-section">
      <h3>
        <SlidersHorizontal size={15} />
        {t("请求匹配")}
      </h3>
      <section className="match-modes">
        <label className="field origin-mode-field">
          <span>{t("API Origin")}</span>
          <select
            value={match.originMode}
            onChange={(event) =>
              onChange({ ...match, originMode: event.target.value as Match["originMode"] })
            }
          >
            <option value="exact">{t("精确")}</option>
            <option value="ignore">{t("忽略")}</option>
          </select>
        </label>
        <label className="field query-mode-field">
          <span>{t("Query")}</span>
          <select
            value={match.queryMode}
            onChange={(event) => onChange({ ...match, queryMode: event.target.value as Match["queryMode"] })}
          >
            <option value="ignore">{t("忽略")}</option>
            <option value="exact">{t("精确")}</option>
            <option value="subset">{t("包含")}</option>
          </select>
        </label>
      </section>
      <RequestConditions request={request} match={match} onChange={onChange} />
      <AdvancedMatchFields resetVersion={resetVersion} match={match} onChange={onChange} />
      <details className="inspector-disclosure">
        <summary>{t("试匹配请求（按启用后的草稿预览）")}</summary>
        <MatchInspector
          rules={[{ ...draft, enabled: true, pageOrigin }]}
          pageOrigin={pageOrigin}
          initialMethod={match.method}
          initialUrl={initialUrl}
          initialBody={request?.requestBody ?? ""}
          initialHeaders={request?.requestHeaders}
        />
      </details>
    </section>
  );
}
