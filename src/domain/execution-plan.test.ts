import { describe, expect, it, vi } from "vitest";
import { fixtureRule } from "../test/fixtures";
import { RuleSnapshot } from "./execution-plan";
import { explainRuleMatch, findAssociatedRule, rulesOverlap } from "./rule-matcher";

describe("execution decisions", () => {
  it("inspects frozen conditions and the next variant without advancing or exposing Bodies", () => {
    const rule = fixtureRule();
    rule.variants = [{ id: "error", name: "Error", response: { ...rule.response, statusCode: 503 } }];
    rule.sequence = ["error", "default"];
    const snapshot = new RuleSnapshot([rule]);
    const request = { method: "GET", url: rule.match.url, pageOrigin: rule.pageOrigin! };
    rule.match.url = "https://api.example.com/changed";
    rule.revision = 99;
    for (let i = 0; i < 3; i++) {
      const inspection = snapshot.inspect(request);
      expect(inspection[0]).toMatchObject({
        revision: 3,
        variantId: "error",
        explanation: { matched: true },
      });
      expect(JSON.stringify(inspection)).not.toContain("Ada");
    }
    expect(snapshot.plan(request)).toMatchObject({ kind: "respond", variantId: "error" });
    expect(snapshot.inspect(request)[0]?.variantId).toBe("default");
    expect(snapshot.plan(request)).toMatchObject({ kind: "respond", variantId: "default" });
  });
  it("treats deeply nested non-scalar Body fields as mismatches without throwing", () => {
    const rule = fixtureRule();
    rule.match.bodyFields = { "/id": 1 };
    const request = {
      method: "GET",
      url: rule.match.url,
      pageOrigin: rule.pageOrigin!,
      body: '{"id":' + "[".repeat(20_000) + "0" + "]".repeat(20_000) + "}",
    };
    expect(() => new RuleSnapshot([rule]).plan(request)).not.toThrow();
    expect(explainRuleMatch(rule, request).matched).toBe(false);
  });
  it("parses a request Body only once when checking many rules", () => {
    const rules = Array.from({ length: 100 }, (_, id) => {
      const rule = fixtureRule({ id: String(id) });
      rule.match.bodyFields = { "/id": id };
      return rule;
    });
    const snapshot = new RuleSnapshot(rules);
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect(
        snapshot.plan({
          method: "GET",
          url: rules[0]!.match.url,
          pageOrigin: rules[0]!.pageOrigin!,
          body: '{"id":42}',
        }),
      ).toMatchObject({ kind: "respond", rule: { id: "42" } });
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }
  });
  it("associates editing with the full request, including disabled rules", () => {
    const rules = ["GetUser", "GetOrder"].map((operationName) => {
      const rule = fixtureRule({ id: operationName, enabled: false });
      return {
        ...rule,
        match: {
          ...rule.match,
          method: "POST" as const,
          headers: { "X-Mode": "test" },
          bodyFields: { "/operationName": operationName },
        },
      };
    });
    const context = {
      method: "POST",
      url: rules[0]!.match.url,
      pageOrigin: "https://app.example.com",
      headers: { "x-mode": "test" },
      body: '{"operationName":"GetOrder"}',
    };
    expect(findAssociatedRule(rules, context)?.id).toBe("GetOrder");
    expect(findAssociatedRule(rules, { ...context, headers: {} })).toBeNull();
    expect(findAssociatedRule(rules, { ...context, body: undefined })).toBeNull();
    expect(findAssociatedRule(rules, { ...context, pageOrigin: "https://other.example.com" })).toBeNull();
    expect(findAssociatedRule([...rules, { ...rules[1]!, id: "copy" }], context)).toBeNull();
  });
  const request = {
    method: "GET",
    url: "https://api.example.com/user?page=1",
    pageOrigin: "https://app.example.com",
  };
  it("matches cross-origin APIs only within their page scope", () => {
    const snapshot = new RuleSnapshot([fixtureRule()]);
    expect(snapshot.plan(request).kind).toBe("respond");
    expect(snapshot.plan({ ...request, pageOrigin: "https://other.example.com" }).kind).toBe("continue");
    expect(snapshot.plan({ ...request, pageOrigin: null }).kind).toBe("continue");
  });
  it("keeps the response and revision bound to the snapshot during edits", () => {
    const rule = fixtureRule();
    const snapshot = new RuleSnapshot([rule]);
    rule.response.body = "{}";
    rule.revision = 4;
    const result = snapshot.plan(request);
    expect(result.kind).toBe("respond");
    if (result.kind !== "respond") throw new Error("Expected response");
    expect(result.rule.response.body).toBe('{"name":"Ada"}');
    expect(result.ruleRevision).toBe(3);
  });
  it("explains a query mismatch without claiming the path was wrong", () => {
    const result = explainRuleMatch(fixtureRule(), {
      ...request,
      url: "https://api.example.com/user?page=2",
    });
    expect(result.matched).toBe(false);
    expect(result.checks.filter((check) => !check.matched).map((check) => check.field)).toEqual(["Query"]);
  });
  it("rejects ambiguity independently of input ordering", () => {
    expect(new RuleSnapshot([fixtureRule(), fixtureRule({ id: "second" })]).plan(request)).toMatchObject({
      kind: "continue",
      reason: "ambiguous",
    });
  });
  it("allows the same API in different page scopes", () => {
    expect(rulesOverlap(fixtureRule(), fixtureRule({ pageOrigin: "https://other.example.com" }))).toBe(false);
    expect(rulesOverlap(fixtureRule(), fixtureRule({ pageOrigin: null }))).toBe(true);
  });
  it("matches path parameters, headers and GraphQL-style body fields", () => {
    const rule = fixtureRule();
    rule.match = {
      ...rule.match,
      method: "POST",
      type: "pattern",
      url: "https://api.example.com/users/:id?nonce=1",
      ignoredQueryKeys: ["nonce"],
      headers: { "X-Mode": "test" },
      bodyFields: { "/operationName": "GetUser", "/variables/id": 7 },
    };
    const context = {
      ...request,
      method: "POST",
      url: "https://api.example.com/users/42?nonce=999",
      headers: { "x-mode": "test" },
      body: '{"operationName":"GetUser","variables":{"id":7}}',
    };
    expect(new RuleSnapshot([rule]).plan(context).kind).toBe("respond");
    expect(
      new RuleSnapshot([rule]).plan({
        ...context,
        body: '{"operationName":"GetUser","variables":{"id":"7"}}',
      }).kind,
    ).toBe("continue");
    expect(new RuleSnapshot([rule]).canPreflight({ ...context, body: undefined, headers: undefined })).toBe(
      true,
    );
  });
  it("advances response sequences without consuming a step for preflight or unmatched requests", () => {
    const rule = fixtureRule();
    rule.variants = [{ id: "failed", name: "失败", response: { ...rule.response, statusCode: 503 } }];
    rule.sequence = ["failed", "default"];
    const snapshot = new RuleSnapshot([rule]);
    snapshot.canPreflight(request);
    snapshot.plan({ ...request, method: "POST" });
    expect(snapshot.plan(request)).toMatchObject({
      kind: "respond",
      variantId: "failed",
      rule: { response: { statusCode: 503 } },
    });
    expect(snapshot.plan(request)).toMatchObject({ kind: "respond", variantId: "default" });
    expect(snapshot.plan(request)).toMatchObject({ kind: "respond", variantId: "default" });
  });
});
