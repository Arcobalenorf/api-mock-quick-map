import type { MockRule, MockScenario } from "./types";
import { resolveScenario } from "../domain/scenario";

export const MAX_RULE_DOCUMENT_BYTES = 32 * 1024 * 1024;
// Compact exports fit the document budget plus a small format envelope.
export const MAX_RULE_BUNDLE_BYTES = MAX_RULE_DOCUMENT_BYTES + 1024 * 1024;

export function serializeRuleBundle(rules: readonly MockRule[], scenarios: readonly MockScenario[]): string {
  return JSON.stringify({ format: "api-mock-bundle-v1", rules, scenarios });
}

export function serializeScenarioBundle(
  rules: readonly MockRule[],
  scenarios: readonly MockScenario[],
  selectedIds: readonly string[],
): string {
  const ids = new Set(selectedIds);
  if (ids.size === 0) throw new Error("请先选择要导出的场景");
  const selected = scenarios.filter((scene) => ids.has(scene.id));
  if (selected.length !== ids.size) throw new Error("部分场景已删除，请重新选择");
  const dependencies = new Set<string>();
  for (const scene of selected) {
    resolveScenario(scene, rules);
    for (const selection of scene.selections) dependencies.add(selection.ruleId);
  }
  return serializeRuleBundle(
    rules.filter((rule) => dependencies.has(rule.id)),
    selected,
  );
}

export async function readRuleBundleFile(file: Pick<File, "size" | "text">): Promise<unknown> {
  if (file.size > MAX_RULE_BUNDLE_BYTES)
    throw new Error("导入文件超过 33 MiB；规则库合并后的容量上限为 32 MiB");
  return JSON.parse(await file.text()) as unknown;
}
