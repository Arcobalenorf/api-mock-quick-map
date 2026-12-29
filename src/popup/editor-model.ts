import { activeResponse } from "../shared/rule-utils";
import { normalizeHeaders } from "../shared/rule-validation";
import type { HeaderMap, MockResponse, MockRule } from "../shared/types";

export type EditorAction = "save" | "apply" | "temporary";
export type ResponseUpdate = (response: MockResponse) => MockResponse;

export function updateActiveResponse(rule: MockRule, update: ResponseUpdate): MockRule {
  const id = rule.activeVariantId ?? "default";
  if (id === "default") return { ...rule, response: update(rule.response) };
  const variants = rule.variants?.map((variant) =>
    variant.id === id ? { ...variant, response: update(variant.response) } : variant,
  );
  return { ...rule, variants };
}

export function removeActiveVariant(rule: MockRule): MockRule {
  const id = rule.activeVariantId;
  if (!id || id === "default") return rule;
  return {
    ...rule,
    activeVariantId: "default",
    variants: rule.variants?.filter((variant) => variant.id !== id),
    sequence: rule.sequence?.filter((step) => step !== id),
  };
}

// A temporary run contains only what is visible in the editor. Keep the
// original draft intact so that returning from a trial restores the sequence.
export function prepareSubmission(draft: MockRule, action: EditorAction, now: number): MockRule {
  const url = draft.match.url.trim();
  const rule = {
    ...draft,
    enabled: action !== "save" || draft.enabled,
    name: [draft.match.method, url, draft.match.bodyFields?.["/operationName"]].filter(Boolean).join(" "),
    match: { ...draft.match, url },
    updatedAt: now,
  };
  const normalize = (response: MockResponse) => ({
    ...response,
    headers: normalizeHeaders(response.headers),
  });
  if (action === "temporary") {
    return {
      ...rule,
      response: normalize(activeResponse(rule)),
      variants: [],
      activeVariantId: "default",
      sequence: [],
    };
  }
  return updateActiveResponse(rule, normalize);
}

export function nextHeaderName(headers: HeaderMap): string {
  const base = "X-Mock-Header";
  const names = new Set(Object.keys(headers).map((name) => name.trim().toLowerCase()));
  let candidate = base;
  let index = 1;
  while (names.has(candidate.toLowerCase())) {
    index += 1;
    candidate = base + "-" + index;
  }
  return candidate;
}

export function updateContentType(headers: HeaderMap, bodyType: MockResponse["bodyType"]): HeaderMap {
  const name =
    Object.keys(headers).find((key) => key.trim().toLowerCase() === "content-type") ?? "Content-Type";
  return { ...headers, [name]: bodyType === "json" ? "application/json" : "text/plain" };
}
