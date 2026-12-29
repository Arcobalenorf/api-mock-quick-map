import type { MockRule, MockRuntimeState, MockScenario } from "../shared/types";
import { matchesPageScope } from "./rule-matcher";

export function describeRuntimeChanges(
  state: Partial<MockRuntimeState>,
  rules: readonly MockRule[],
  scenarios: readonly MockScenario[],
  pageOrigin: string | null,
) {
  const loaded = state.loadedRules ?? {};
  const saved = new Map(rules.map((rule) => [rule.id, rule]));
  const changed = Object.entries(loaded).flatMap(([id, item]) => {
    const rule = saved.get(id);
    if (rule === undefined) return [{ id, name: state.loadedRuleNames?.[id] ?? id, removed: true }];
    return (rule.revision ?? 0) === item.revision ? [] : [{ id, name: rule.name, removed: false }];
  });
  const notLoaded = rules.filter(
    (rule) => rule.enabled && matchesPageScope(rule, pageOrigin) && !Object.hasOwn(loaded, rule.id),
  );
  const scene = scenarios.find((item) => item.id === state.scenarioId);
  const sceneChanged =
    state.connected === true &&
    state.scenarioId != null &&
    (scene === undefined ||
      scene.name !== state.scenarioName ||
      scene.strict !== state.strict ||
      scene.selections.length !== Object.keys(loaded).length ||
      scene.selections.some((selection) => loaded[selection.ruleId]?.variantId !== selection.variantId));
  return { changed, notLoaded, sceneChanged, scene };
}
