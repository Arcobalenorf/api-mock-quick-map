import { describe, expect, it, vi } from "vitest";
import {
  MAX_RULE_BUNDLE_BYTES,
  readRuleBundleFile,
  serializeRuleBundle,
  serializeScenarioBundle,
} from "./rule-bundle";
import type { MockRule } from "./types";
import { MockRuleRepository } from "../storage/rule-repository";

describe("portable rule bundle limits", () => {
  it("exports only selected scenes and deduplicated dependencies, and refuses broken selections", () => {
    const rule: MockRule = {
      id: "shared",
      name: "Shared",
      enabled: false,
      match: {
        method: "GET",
        url: "https://example.com/api",
        type: "exact",
        originMode: "exact",
        queryMode: "exact",
      },
      response: { statusCode: 200, headers: {}, body: "{}", bodyType: "json", bodySource: "manual" },
      source: { requestUrl: null, requestId: null },
      createdAt: 1,
      updatedAt: 1,
    };
    const scenes = ["one", "two", "excluded"].map((id) => ({
      id,
      name: id,
      pageOrigin: "https://example.com",
      strict: false,
      selections: [{ ruleId: "shared", variantId: "default" }],
      updatedAt: 1,
    }));
    const result = JSON.parse(
      serializeScenarioBundle([rule, { ...rule, id: "unused" }], scenes, ["one", "two"]),
    );
    expect(result.rules.map((item: MockRule) => item.id)).toEqual(["shared"]);
    expect(result.scenarios.map((item: { id: string }) => item.id)).toEqual(["one", "two"]);
    expect(() => serializeScenarioBundle([rule], scenes, [])).toThrow("选择");
    expect(() => serializeScenarioBundle([rule], scenes, ["missing"])).toThrow("删除");
    expect(() => serializeScenarioBundle([], scenes, ["one"])).toThrow("不存在");
  });
  it("round-trips a valid export larger than the former 8 MiB limit", async () => {
    let stored: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: stored[key] }),
          set: async (value: Record<string, unknown>) => {
            Object.assign(stored, value);
          },
        },
      },
    });
    const response: MockRule["response"] = {
      statusCode: 200,
      headers: {},
      body: "x".repeat(1_900_000),
      bodyType: "text",
      bodySource: "manual",
    };
    const rule: MockRule = {
      id: "large",
      name: "Large",
      enabled: false,
      match: {
        method: "GET",
        url: "https://example.com/api",
        type: "exact",
        originMode: "exact",
        queryMode: "exact",
      },
      response,
      variants: Array.from({ length: 4 }, (_, i) => ({ id: `v${i}`, name: `Variant ${i}`, response })),
      source: { requestUrl: null, requestId: null },
      createdAt: 1,
      updatedAt: 1,
    };
    const saved = await new MockRuleRepository().save(rule, 0);
    const file = new File([serializeRuleBundle(saved.rules, [])], "rules.json");
    expect(file.size).toBeGreaterThan(8 * 1024 * 1024);
    const bundle = await readRuleBundleFile(file);
    stored = {};
    const imported = await new MockRuleRepository().importBundle(bundle, 0);
    expect(imported.rules[0]?.variants).toEqual(saved.rules[0]?.variants);
    expect(imported.rules[0]?.response).toEqual(saved.rules[0]?.response);
    expect(imported.rules[0]?.enabled).toBe(false);
  });
  it("rejects oversized input before reading its body", async () => {
    const text = vi.fn(async () => "{}");
    await expect(readRuleBundleFile({ size: MAX_RULE_BUNDLE_BYTES + 1, text })).rejects.toThrow("33 MiB");
    expect(text).not.toHaveBeenCalled();
  });
});
