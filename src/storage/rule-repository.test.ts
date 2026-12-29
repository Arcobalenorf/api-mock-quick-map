import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockRule } from "../shared/types";
import { MockRuleRepository, parseStoredRuleState, RuleRevisionConflictError } from "./rule-repository";

let localState: Record<string, unknown>;

beforeEach(() => {
  localState = {};
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: localState[key] }),
        set: async (value: Record<string, unknown>) => {
          Object.assign(localState, value);
        },
      },
    },
  });
});

const legacyRule = {
  id: "legacy-rule",
  name: "GET /api/user?detail=1",
  enabled: true,
  match: {
    method: "GET",
    url: "/api/user?detail=1",
    type: "exact",
    query: null,
  },
  response: {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: "{}",
    bodyType: "json",
    bodySource: "captured",
  },
  source: {
    requestUrl: "https://example.com/api/user?detail=1",
    requestId: "request-1",
  },
  createdAt: 1,
  updatedAt: 2,
};

describe("rule storage migration", () => {
  it("copies a scene with independent selections and revision protection without duplicating rules", async () => {
    const repository = new MockRuleRepository();
    await repository.save({ ...createV2Rule("first", "exact", 1), pageOrigin: "https://example.com" }, 0);
    const scene = {
      id: "scene",
      name: "Scene",
      pageOrigin: "https://example.com",
      strict: true,
      selections: [{ ruleId: "first", variantId: "default" }],
      updatedAt: 1,
    };
    await repository.saveScenario(scene, 1);
    const copied = await repository.duplicateScenario(scene.id, 2);
    expect(copied.rules).toHaveLength(1);
    expect(copied.scenarios).toHaveLength(2);
    const copy = copied.scenarios![1]!;
    expect(copy.id).not.toBe(scene.id);
    expect(copy.selections).toEqual(scene.selections);
    await repository.saveScenario({ ...copy, selections: [] }, 3);
    expect((await repository.getState()).scenarios![0]?.selections).toEqual(scene.selections);
    await expect(repository.duplicateScenario(scene.id, 2)).rejects.toThrow(RuleRevisionConflictError);
    await expect(repository.duplicateScenario("missing", 4)).rejects.toThrow("不存在");
    expect((await repository.getState()).revision).toBe(4);
  });
  it("preserves legal special Header names as own data properties", async () => {
    const repository = new MockRuleRepository();
    const rule = createV2Rule("special-header", "exact", 1);
    const headers = Object.fromEntries([["__proto__", "required"]]);
    const saved = await repository.save(
      { ...rule, match: { ...rule.match, headers }, response: { ...rule.response, headers } },
      0,
    );
    const result = saved.rules[0]!;
    expect(Object.hasOwn(result.match.headers!, "__proto__")).toBe(true);
    expect(Object.hasOwn(result.response.headers, "__proto__")).toBe(true);
    expect(result.match.headers?.["__proto__"]).toBe("required");
    expect(Object.getPrototypeOf(result.match.headers)).toBe(Object.prototype);
  });
  it("rejects deleting a rule used by a saved scenario without changing storage", async () => {
    const repository = new MockRuleRepository();
    await repository.save({ ...createV2Rule("first", "exact", 1), pageOrigin: "https://example.com" }, 0);
    await repository.saveScenario(
      {
        id: "scene",
        name: "Scene",
        pageOrigin: "https://example.com",
        strict: false,
        selections: [{ ruleId: "first", variantId: "default" }],
        updatedAt: 1,
      },
      1,
    );
    await expect(repository.remove("first", 2)).rejects.toThrow("引用的规则不存在");
    expect((await repository.getState()).revision).toBe(2);
  });
  it("imports portable scenarios with new IDs and disabled rules", async () => {
    const repository = new MockRuleRepository();
    const state = await repository.importBundle(
      {
        format: "api-mock-bundle-v1",
        rules: [createV2Rule("first", "exact", 1)],
        scenarios: [
          {
            id: "scene",
            name: "Scene",
            pageOrigin: "https://example.com",
            strict: true,
            selections: [{ ruleId: "first", variantId: "default" }],
            updatedAt: 1,
          },
        ],
      },
      0,
    );
    expect(state.rules[0]?.id).not.toBe("first");
    expect(state.rules[0]?.enabled).toBe(false);
    expect(state.scenarios?.[0]?.selections[0]?.ruleId).toBe(state.rules[0]?.id);
  });
  it("rejects missing variants, malformed delay and invalid body conditions", async () => {
    const repository = new MockRuleRepository();
    const rule = createV2Rule("first", "exact", 1);
    await expect(repository.save({ ...rule, activeVariantId: "missing" }, 0)).rejects.toThrow("变体不存在");
    await expect(
      repository.save({ ...rule, response: { ...rule.response, delayMs: -1 } }, 0),
    ).rejects.toThrow("延迟");
    await expect(
      repository.save({ ...rule, match: { ...rule.match, bodyFields: { badPath: 1 } } }, 0),
    ).rejects.toThrow("JSON Pointer");
    expect((await repository.getState()).rules).toHaveLength(0);
  });
  it("migrates v3 without guessing the page Origin from the API host", () => {
    const state = parseStoredRuleState({
      schemaVersion: 3,
      revision: 9,
      rules: [createV2Rule("existing", "exact", 1)],
    });
    expect(state).toMatchObject({
      schemaVersion: 4,
      revision: 9,
      rules: [{ pageOrigin: null, revision: 0 }],
    });
  });

  it("preserves the original capture and increments rule versions on save", async () => {
    const repository = new MockRuleRepository();
    const original = {
      networkRequestId: "live",
      statusCode: 200,
      contentType: "application/json",
      responseHeaders: {},
      responseBody: { available: true as const, value: '{"name":"Ada"}', encoding: "utf8" as const },
      completedAt: 1,
      error: null,
    };
    const first = await repository.save(
      {
        ...createV2Rule("test", "exact", 1),
        source: { requestUrl: null, requestId: "live", originalResponse: original },
      },
      0,
    );
    const saved = first.rules[0]!;
    const second = await repository.save(
      {
        ...saved,
        response: { ...saved.response, body: '{"name":"Grace"}' },
        source: { ...saved.source, originalResponse: null },
      },
      first.revision,
    );
    expect(second.rules[0]?.source.originalResponse).toEqual(original);
    expect(second.rules[0]?.revision).toBe(2);
  });

  it("allows scoped rules for the same API on different pages", async () => {
    const repository = new MockRuleRepository();
    await repository.save({ ...createV2Rule("first", "exact", 1), pageOrigin: "https://one.example.com" }, 0);
    const result = await repository.save(
      { ...createV2Rule("second", "exact", 1), pageOrigin: "https://two.example.com" },
      1,
    );
    expect(result.rules.filter((rule) => rule.enabled)).toHaveLength(2);
  });

  it("migrates v1 rules to origin-safe v4 matches", () => {
    const state = parseStoredRuleState({ schemaVersion: 1, rules: [legacyRule] });
    expect(state.schemaVersion).toBe(4);
    expect(state.revision).toBe(0);
    expect(state.rules[0]?.match).toEqual({
      method: "GET",
      url: "https://example.com/api/user?detail=1",
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    });
  });

  it("drops malformed rules instead of trusting the stored array", () => {
    const state = parseStoredRuleState({
      schemaVersion: 2,
      rules: [legacyRule, { id: "broken", enabled: true }],
    });
    expect(state.rules).toEqual([]);
  });

  it("disables older stored rules whose match ranges overlap", () => {
    const broad = createV2Rule("broad", "ignore", 20);
    const exact = createV2Rule("exact", "exact", 10);
    const state = parseStoredRuleState({ schemaVersion: 2, rules: [exact, broad] });

    expect(state.rules.find((rule) => rule.id === "broad")?.enabled).toBe(true);
    expect(state.rules.find((rule) => rule.id === "exact")?.enabled).toBe(false);
  });

  it("rejects enabling a rule that overlaps an existing enabled rule", async () => {
    const broad = createV2Rule("broad", "ignore", 20);
    localState.mockRuleState = { schemaVersion: 2, rules: [broad] };
    const repository = new MockRuleRepository();

    await expect(repository.save(createV2Rule("exact", "exact", 30), 0)).rejects.toThrow(
      "存在匹配范围重叠的启用规则",
    );
  });

  it("rejects a stale writer instead of overwriting a newer rule state", async () => {
    const repository = new MockRuleRepository();
    await repository.save({ ...createV2Rule("first", "exact", 10), enabled: false }, 0);

    await expect(
      repository.save({ ...createV2Rule("stale", "exact", 20), enabled: false }, 0),
    ).rejects.toBeInstanceOf(RuleRevisionConflictError);
    expect((await repository.getState()).rules.map((rule) => rule.id)).toEqual(["first"]);
  });

  it("rejects future schemas instead of overwriting unknown rule data", () => {
    expect(() => parseStoredRuleState({ schemaVersion: 99, revision: 1, rules: [] })).toThrow("高于当前支持");
  });

  it("rejects response bodies above the per-rule storage budget", async () => {
    const repository = new MockRuleRepository();
    const oversized = {
      ...createV2Rule("large", "exact", 10),
      enabled: false,
      response: {
        ...createV2Rule("large", "exact", 10).response,
        body: JSON.stringify("x".repeat(2_000_000)),
      },
    };

    await expect(repository.save(oversized, 0)).rejects.toThrow("超过");
  });
});

function createV2Rule(id: string, queryMode: MockRule["match"]["queryMode"], updatedAt: number): MockRule {
  return {
    ...legacyRule,
    id,
    name: `${id} rule`,
    match: {
      method: "GET",
      url: "https://example.com/api/user?detail=1",
      type: "exact",
      originMode: "exact",
      queryMode,
    },
    response: {
      ...legacyRule.response,
      bodyType: "json",
      bodySource: "captured",
    },
    source: { requestUrl: "https://example.com/api/user?detail=1", requestId: id },
    updatedAt,
  };
}
