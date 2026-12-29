import { describe, expect, it } from "vitest";
import { activeResponse } from "../shared/rule-utils";
import { normalizeHeaders } from "../shared/rule-validation";
import { fixtureRule } from "../test/fixtures";
import {
  nextHeaderName,
  prepareSubmission,
  removeActiveVariant,
  updateActiveResponse,
  updateContentType,
} from "./editor-model";

function draftWithVariants() {
  const rule = fixtureRule({ enabled: false });
  rule.variants = [
    {
      id: "retry",
      name: "Retry",
      response: { ...rule.response, statusCode: 503, headers: { " Retry-After ": "1" } },
    },
    { id: "empty", name: "Empty", response: { ...rule.response, body: "[]" } },
  ];
  rule.activeVariantId = "retry";
  rule.sequence = ["retry", "default", "retry", "empty"];
  return rule;
}

describe("editing response variants", () => {
  it("updates the selected response without changing the original, default or sibling", () => {
    const draft = draftWithVariants();
    const changed = updateActiveResponse(draft, (response) => ({ ...response, body: "null" }));
    expect(activeResponse(changed).body).toBe("null");
    expect(activeResponse(draft).body).toBe(draft.response.body);
    expect(changed.response).toBe(draft.response);
    expect(changed.variants?.[1]).toBe(draft.variants?.[1]);
  });

  it("keeps save, apply and one-off trials distinct", () => {
    const draft = draftWithVariants();
    const saved = prepareSubmission(draft, "save", 2);
    const applied = prepareSubmission(draft, "apply", 3);
    const trial = prepareSubmission(draft, "temporary", 4);
    expect(saved.enabled).toBe(false);
    expect(applied.enabled).toBe(true);
    expect(applied.sequence).toEqual(draft.sequence);
    expect(activeResponse(saved).headers).toEqual({ "Retry-After": "1" });
    expect(trial).toMatchObject({
      enabled: true,
      variants: [],
      sequence: [],
      activeVariantId: "default",
      updatedAt: 4,
    });
    expect(trial.response).toEqual(activeResponse(applied));
    expect(draft).toEqual(draftWithVariants());
  });

  it("removes all references to a deleted variant without removing the default", () => {
    const draft = draftWithVariants();
    const next = removeActiveVariant(draft);
    expect(next.activeVariantId).toBe("default");
    expect(next.variants?.map((variant) => variant.id)).toEqual(["empty"]);
    expect(next.sequence).toEqual(["default", "empty"]);
    expect(removeActiveVariant(next)).toBe(next);
  });
});

describe("header editing and validation", () => {
  it("uses case-insensitive names and preserves the existing content-type key", () => {
    expect(nextHeaderName({ " x-mock-header ": "", "X-MOCK-HEADER-2": "" })).toBe("X-Mock-Header-3");
    expect(updateContentType({ "content-TYPE": "text/plain", "X-Test": "a" }, "json")).toEqual({
      "content-TYPE": "application/json",
      "X-Test": "a",
    });
    expect(normalizeHeaders({ " X-Test ": "a\tb" })).toEqual({ "X-Test": "a\tb" });
  });

  it("rejects blank names, case variants, non-string values and control characters", () => {
    for (const headers of [
      { "  ": "" },
      { "X-Mode": "a", "x-mode": "b" },
      { Test: 1 },
      { Test: "line\nbreak" },
      [],
    ]) {
      expect(() => normalizeHeaders(headers)).toThrow();
    }
  });
});
