import type { MockRule, MockScenario } from "../shared/types";
import { matchesPageScope, rulesOverlap } from "./rule-matcher";

export function normalizeScenario(value: unknown): MockScenario {
  if (typeof value !== "object" || value === null) throw new Error("场景无效");
  const scene = value as Partial<MockScenario>;
  if (
    typeof scene.id !== "string" ||
    !scene.id ||
    typeof scene.name !== "string" ||
    !scene.name.trim() ||
    typeof scene.pageOrigin !== "string" ||
    !Array.isArray(scene.selections) ||
    scene.selections.length > 500 ||
    typeof scene.strict !== "boolean" ||
    typeof scene.updatedAt !== "number" ||
    !Number.isFinite(scene.updatedAt)
  )
    throw new Error("场景字段无效");
  const url = new URL(scene.pageOrigin);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== scene.pageOrigin)
    throw new Error("场景页面域名无效");
  const ids = new Set<string>();
  const selections = scene.selections.map((selection: unknown) => {
    if (typeof selection !== "object" || selection === null) throw new Error("场景选择无效");
    const item = selection as { ruleId?: unknown; variantId?: unknown };
    if (typeof item.ruleId !== "string" || typeof item.variantId !== "string" || ids.has(item.ruleId))
      throw new Error("场景规则无效或重复");
    ids.add(item.ruleId);
    return { ruleId: item.ruleId, variantId: item.variantId };
  });
  return {
    id: scene.id,
    name: scene.name.trim(),
    pageOrigin: scene.pageOrigin,
    selections,
    strict: scene.strict,
    updatedAt: scene.updatedAt,
  };
}

export function resolveScenario(scene: MockScenario, rules: readonly MockRule[]): MockRule[] {
  const selected: MockRule[] = [];
  for (const item of scene.selections) {
    const rule = rules.find((rule) => rule.id === item.ruleId);
    if (rule === undefined) throw new Error(`场景「${scene.name}」引用的规则不存在`);
    if (!matchesPageScope(rule, scene.pageOrigin)) throw new Error(`规则「${rule.name}」不适用于场景页面`);
    if (item.variantId !== "default" && !rule.variants?.some((variant) => variant.id === item.variantId))
      throw new Error(`规则「${rule.name}」的响应变体不存在`);
    const configured = {
      ...rule,
      enabled: true,
      pageOrigin: scene.pageOrigin,
      activeVariantId: item.variantId,
    };
    if (selected.some((other) => rulesOverlap(configured, other)))
      throw new Error(`场景中存在匹配范围重叠的规则：${rule.name}`);
    selected.push(configured);
  }
  return structuredClone(selected);
}
