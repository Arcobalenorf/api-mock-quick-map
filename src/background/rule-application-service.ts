import type { MockRule, MockScenario, StoredRuleState } from "../shared/types";
import { matchesPageScope } from "../domain/rule-matcher";
import { resolveScenario } from "../domain/scenario";
import type { MockRuleRepository } from "../storage/rule-repository";
import { TabOperationCoordinator, type TabOperationScope } from "./tab-operation-coordinator";

export interface ApplyRuleResult {
  ruleState: StoredRuleState;
  applied: boolean;
  error: string | null;
}

interface ApplicationPorts {
  ready?: () => Promise<void>;
  synchronize: (rules: readonly MockRule[], revision: number) => Promise<void>;
  publish: (state: StoredRuleState) => Promise<void>;
  readOrigin: (tabId: number) => Promise<string>;
  start: (tabId: number) => Promise<void>;
  installDefaults?: (
    tabId: number,
    pageOrigin: string,
    rules: MockRule[],
    scope: TabOperationScope,
  ) => Promise<void>;
  installRule?: (
    tabId: number,
    pageOrigin: string,
    rule: MockRule,
    scope: TabOperationScope,
  ) => Promise<void>;
  installScenario?: (
    tabId: number,
    scenario: MockScenario,
    rules: MockRule[],
    scope: TabOperationScope,
  ) => Promise<void>;
}

/** Serialize persistence and publication together so an old snapshot cannot win. */
export class RuleApplicationService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly repository: Pick<MockRuleRepository, "save" | "getState">,
    private readonly ports: ApplicationPorts,
    private readonly tabs = new TabOperationCoordinator(),
  ) {}

  commit(mutate: () => Promise<StoredRuleState>): Promise<StoredRuleState> {
    return this.serialize(async () => this.install(await mutate()));
  }

  applyDefaults(tabId: number, expectedOrigin: string, expectedRevision: number): Promise<StoredRuleState> {
    return this.tabs.run(tabId, async (scope) => {
      await this.ports.ready?.();
      await this.assertOrigin(tabId, expectedOrigin, scope);
      const state = await this.repository.getState();
      if (state.revision !== expectedRevision) throw new Error("规则已变化，请检查后重新应用");
      const rules = state.rules.filter((rule) => rule.enabled && matchesPageScope(rule, expectedOrigin));
      if (!this.ports.installDefaults) throw new Error("当前引擎不支持批量应用");
      scope.assertCurrent();
      await this.ports.installDefaults(tabId, expectedOrigin, rules, scope);
      await this.assertOrigin(tabId, expectedOrigin, scope);
      await this.ports.start(tabId);
      await this.assertOrigin(tabId, expectedOrigin, scope);
      return state;
    });
  }

  applyScenario(id: string, tabId: number, expectedOrigin: string): Promise<ApplyRuleResult> {
    return this.tabs.run(tabId, async (scope) => {
      await this.ports.ready?.();
      await this.assertOrigin(tabId, expectedOrigin, scope);
      const state = await this.repository.getState();
      const scene = state.scenarios?.find((scene) => scene.id === id);
      if (scene === undefined || scene.pageOrigin !== expectedOrigin)
        throw new Error("场景不存在或不适用于当前页面");
      const rules = resolveScenario(scene, state.rules);
      if (this.ports.installScenario === undefined) throw new Error("当前引擎不支持场景");
      try {
        scope.assertCurrent();
        await this.ports.installScenario(tabId, scene, rules, scope);
        await this.assertOrigin(tabId, expectedOrigin, scope);
        await this.ports.start(tabId);
        await this.assertOrigin(tabId, expectedOrigin, scope);
        return { ruleState: state, applied: true, error: null };
      } catch (cause: unknown) {
        return {
          ruleState: state,
          applied: false,
          error: cause instanceof Error ? cause.message : "无法应用场景",
        };
      }
    });
  }

  apply(
    rule: MockRule,
    expectedRevision: number,
    tabId: number,
    expectedOrigin: string,
  ): Promise<ApplyRuleResult> {
    return this.tabs.run(tabId, async (scope) => {
      await this.ports.ready?.();
      await this.assertOrigin(tabId, expectedOrigin, scope);
      let persisted: StoredRuleState | null = null;
      try {
        const state = await this.commit(async () => {
          scope.assertCurrent();
          const saved = await this.repository.save(
            { ...rule, enabled: true, pageOrigin: expectedOrigin },
            expectedRevision,
          );
          persisted = saved;
          return saved;
        });
        await this.assertOrigin(tabId, expectedOrigin, scope);
        await this.ports.installRule?.(
          tabId,
          expectedOrigin,
          state.rules.find((candidate) => candidate.id === rule.id)!,
          scope,
        );
        await this.assertOrigin(tabId, expectedOrigin, scope);
        await this.ports.start(tabId);
        await this.assertOrigin(tabId, expectedOrigin, scope);
        return { ruleState: state, applied: true, error: null };
      } catch (cause: unknown) {
        // Saving may succeed before installation/connection fails.
        if (persisted === null) throw cause;
        return {
          ruleState: persisted,
          applied: false,
          error: cause instanceof Error ? cause.message : "无法应用 Mock",
        };
      }
    });
  }

  private async install(state: StoredRuleState): Promise<StoredRuleState> {
    await this.ports.synchronize(state.rules, state.revision);
    await this.ports.publish(state);
    return state;
  }

  private async assertOrigin(tabId: number, expectedOrigin: string, scope: TabOperationScope): Promise<void> {
    scope.assertCurrent();
    if ((await this.ports.readOrigin(tabId)) !== expectedOrigin) {
      throw new Error("目标页面已跨域导航，请确认新网站后重新选择规则");
    }
    scope.assertCurrent();
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(operation);
    this.queue = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }
}
