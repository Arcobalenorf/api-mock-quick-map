import { describe, expect, it } from "vitest";
import { describeRuntimeChanges } from "./runtime-status";
import type { MockRule, MockRuntimeState, MockScenario } from "../shared/types";

describe("runtime version status", () => {
  const rule: MockRule = {
    id: "user",
    name: "User",
    revision: 2,
    enabled: true,
    pageOrigin: "https://page.test",
    match: {
      method: "GET",
      url: "https://api.test/user",
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    },
    response: { statusCode: 200, body: "{}", bodyType: "json", bodySource: "manual", headers: {} },
    source: { requestUrl: null, requestId: null },
    createdAt: 1,
    updatedAt: 1,
  };
  const state: Partial<MockRuntimeState> = {
    connected: true,
    scenarioId: "scene",
    scenarioName: "Scene",
    strict: true,
    loadedRules: { user: { revision: 1, variantId: "default" } },
    loadedRuleNames: { user: "Old user" },
  };
  const scene: MockScenario = {
    id: "scene",
    name: "Scene",
    strict: true,
    pageOrigin: "https://page.test",
    selections: [{ ruleId: "user", variantId: "default" }],
    updatedAt: 1,
  };
  it("separates changed, deleted, and enabled but unloaded rules", () => {
    const result = describeRuntimeChanges(
      state,
      [rule, { ...rule, id: "extra" }, { ...rule, id: "other-page", pageOrigin: "https://other.test" }],
      [scene],
      rule.pageOrigin!,
    );
    expect(result.changed).toEqual([{ id: "user", name: "User", removed: false }]);
    expect(result.notLoaded.map((item) => item.id)).toEqual(["extra"]);
    expect(result.sceneChanged).toBe(false);
    expect(describeRuntimeChanges(state, [], [], rule.pageOrigin!).changed[0]).toMatchObject({
      name: "Old user",
      removed: true,
    });
  });
  it("detects scene membership, variant and strict-policy changes", () => {
    for (const changed of [
      { ...scene, selections: [] },
      { ...scene, strict: false },
      { ...scene, selections: [{ ruleId: "user", variantId: "error" }] },
    ]) {
      expect(describeRuntimeChanges(state, [rule], [changed], rule.pageOrigin!).sceneChanged).toBe(true);
    }
    expect(
      describeRuntimeChanges(
        { ...state, connected: false, loadedRules: {} },
        [rule],
        [scene],
        rule.pageOrigin!,
      ).sceneChanged,
    ).toBe(false);
  });
});
