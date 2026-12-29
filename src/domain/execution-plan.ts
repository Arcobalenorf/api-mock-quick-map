import type { MockRule } from "../shared/types";
import {
  explainRuleMatch,
  matchesRequest,
  matchesPageScope,
  matchesRuleTarget,
  type RequestContext,
} from "./rule-matcher";
import type { InspectedRule } from "./runtime-inspection";

export type ExecutionPlan =
  | { kind: "continue"; reason: "unmatched" | "ambiguous"; ruleIds: string[] }
  | { kind: "respond"; rule: Readonly<MockRule>; ruleRevision: number; variantId: string; count: number };

/** Compiled on configuration changes, never on the request hot path. */
export class RuleSnapshot {
  private readonly rules: readonly MockRule[];
  private readonly cursors = new Map<string, number>();

  constructor(rules: readonly MockRule[]) {
    this.rules = structuredClone([...rules]);
  }

  canPreflight(request: RequestContext): boolean {
    return this.preflightDecision(request) === "mock";
  }

  preflightDecision(request: RequestContext): "mock" | "network" | "unmatched" {
    const candidates = this.rules.filter(
      (rule) =>
        rule.enabled &&
        matchesPageScope(rule, request.pageOrigin) &&
        matchesRuleTarget(rule, request.method, request.url),
    );
    if (!candidates.length) return "unmatched";
    return candidates.every((rule) => {
      const id = this.nextVariant(rule);
      const response =
        id === "default" ? rule.response : rule.variants?.find((item) => item.id === id)?.response;
      return response && !response.edits;
    })
      ? "mock"
      : "network";
  }

  describe(): Record<string, { revision: number; variantId: string }> {
    return Object.fromEntries(
      this.rules
        .filter((rule) => rule.enabled)
        .map((rule) => [
          rule.id,
          { revision: rule.revision ?? 0, variantId: rule.activeVariantId ?? "default" },
        ]),
    );
  }

  names(): Record<string, string> {
    return Object.fromEntries(this.rules.filter((rule) => rule.enabled).map((rule) => [rule.id, rule.name]));
  }

  /** Read the next response without consuming a sequence step or returning Bodies. */
  inspect(request: RequestContext): InspectedRule[] {
    return this.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      revision: rule.revision ?? 0,
      variantId: this.nextVariant(rule),
      explanation: explainRuleMatch(rule, request),
    }));
  }

  private nextVariant(rule: MockRule): string {
    const sequence = rule.sequence ?? [];
    const cursor = this.cursors.get(rule.id) ?? 0;
    return sequence.length > 0
      ? sequence[Math.min(cursor, sequence.length - 1)]!
      : (rule.activeVariantId ?? "default");
  }

  plan(request: RequestContext): ExecutionPlan {
    const candidates = this.rules.filter((rule) => matchesRequest(rule, request));
    if (candidates.length !== 1) {
      return {
        kind: "continue",
        reason: candidates.length === 0 ? "unmatched" : "ambiguous",
        ruleIds: candidates.map((rule) => rule.id),
      };
    }
    const rule = candidates[0]!;
    const cursor = this.cursors.get(rule.id) ?? 0;
    const variantId = this.nextVariant(rule);
    this.cursors.set(rule.id, cursor + 1);
    const response =
      variantId === "default"
        ? rule.response
        : rule.variants?.find((variant) => variant.id === variantId)?.response;
    if (response === undefined) return { kind: "continue", reason: "unmatched", ruleIds: [rule.id] };
    return {
      kind: "respond",
      rule: { ...rule, response },
      ruleRevision: rule.revision ?? 0,
      variantId,
      count: cursor + 1,
    };
  }
}
