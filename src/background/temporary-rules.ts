import { RuleSnapshot, type ExecutionPlan } from "../domain/execution-plan";
import type { RequestContext } from "../domain/rule-matcher";
import { activeResponse } from "../shared/rule-utils";
import { measureSerializedBytes } from "../shared/storage-budgets";
import type { MockRule, TemporaryDuration, TemporaryInfo } from "../shared/types";

interface Entry {
  info: TemporaryInfo;
  snapshot: RuleSnapshot;
  target: string;
  bytes: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Newest matching override wins. A reservation happens before the first await. */
export class TemporaryRules {
  private readonly entries = new Map<number, Entry[]>();

  constructor(private readonly changed: (tabId: number) => void) {}

  install(tabId: number, rule: MockRule, duration: TemporaryDuration) {
    const target = JSON.stringify(rule.match);
    const current = this.forTab(tabId);
    const previous = current.find((item) => item.target === target);
    if (!previous && current.length >= 12) throw new Error("最多同时使用 12 条临时规则");
    const id = "temporary-" + crypto.randomUUID();
    const active = activeResponse(rule);
    // A temporary run uses only the variant visible in the editor.
    const temporary = {
      ...rule,
      id,
      enabled: true,
      response: active.edits ? { ...active, body: "{}", headers: {} } : active,
      variants: [],
      sequence: [],
      activeVariantId: "default",
      source: { requestId: null, requestUrl: null },
    };
    if (new TextEncoder().encode(temporary.response.body).length > 2_000_000)
      throw new Error("临时响应正文超过 2 MB");
    const bytes = measureSerializedBytes(temporary);
    const kept = current.filter((item) => item !== previous);
    if (kept.reduce((sum, item) => sum + item.bytes, bytes) > 8 * 1024 * 1024) {
      throw new Error("临时规则合计超过 8 MiB，请先撤销部分规则");
    }
    const entry: Entry = {
      snapshot: new RuleSnapshot([temporary]),
      target,
      bytes,
      info: {
        id,
        name: rule.name.slice(0, 150),
        mode: active.edits ? "patch" : "replace",
        remaining: duration === "once" ? 1 : duration === "five" ? 5 : null,
        expiresAt: duration === "tenMinutes" ? Date.now() + 600_000 : null,
      },
    };
    if (previous) clearTimeout(previous.timer);
    if (entry.info.expiresAt !== null) entry.timer = setTimeout(() => this.clear(tabId, id), 600_000);
    this.entries.set(tabId, [entry, ...kept]);
    this.changed(tabId);
    return id;
  }

  clear(tabId: number, id?: string) {
    const current = this.entries.get(tabId);
    if (!current) return;
    const kept = current.filter((entry) => {
      if (id && entry.info.id !== id) return true;
      clearTimeout(entry.timer);
      return false;
    });
    if (kept.length === current.length) return;
    if (kept.length) this.entries.set(tabId, kept);
    else this.entries.delete(tabId);
    this.changed(tabId);
  }

  describe(tabId: number): TemporaryInfo[] {
    return this.forTab(tabId).map((entry) => ({ ...entry.info }));
  }

  inspect(tabId: number, request: RequestContext) {
    return this.forTab(tabId).map((entry) => ({ ...entry.snapshot.inspect(request)[0]!, temporary: true }));
  }

  preflight(tabId: number, request: RequestContext) {
    let eligible = false;
    for (const entry of this.forTab(tabId)) {
      const decision = entry.snapshot.preflightDecision(request);
      if (decision === "network") return "network";
      if (decision === "mock") eligible = true;
    }
    return eligible ? "mock" : "unmatched";
  }

  take(tabId: number, request: RequestContext): Extract<ExecutionPlan, { kind: "respond" }> | null {
    for (const entry of this.forTab(tabId)) {
      const plan = entry.snapshot.plan(request);
      if (plan.kind !== "respond") continue;
      if (entry.info.remaining !== null) {
        if (--entry.info.remaining === 0) this.clear(tabId, entry.info.id);
        else this.changed(tabId);
      }
      return plan;
    }
    return null;
  }

  private forTab(tabId: number) {
    const current = this.entries.get(tabId) ?? [];
    // Timers can fire late after system sleep.
    for (const entry of current) {
      if (entry.info.expiresAt !== null && entry.info.expiresAt <= Date.now())
        this.clear(tabId, entry.info.id);
    }
    return this.entries.get(tabId) ?? [];
  }
}
