import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockRule, MockScenario, StoredRuleState } from "../shared/types";
import { TabOperationCoordinator } from "./tab-operation-coordinator";
import { TabLifecycleService } from "./tab-lifecycle-service";
import { TabRuntimeController, type RuntimePreference } from "./tab-runtime-controller";
import { TabScenarioStore } from "./tab-scenario-store";
import { RuleApplicationService } from "./rule-application-service";
import { FetchInterceptor } from "./fetch-interceptor";

const documents = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../storage/document-store", () => ({
  documentStore: {
    get: async (key: string) => structuredClone(documents.get(key)),
    put: async (key: string, value: unknown) => {
      documents.set(key, structuredClone(value));
    },
    remove: async (key: string) => {
      documents.delete(key);
    },
    keys: async () => [...documents.keys()],
  },
}));

let session: Record<string, unknown>;
beforeEach(() => {
  session = {};
  documents.clear();
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string | null) => (key === null ? { ...session } : { [key]: session[key] }),
        set: async (value: Record<string, unknown>) => {
          Object.assign(session, value);
        },
        remove: async (key: string) => {
          delete session[key];
        },
      },
    },
    debugger: { sendCommand: vi.fn(async () => ({})) },
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness() {
  const origins = new Map([
    [7, "https://a.test"],
    [8, "https://b.test"],
  ]);
  const active = new Set<number>();
  const operations = new TabOperationCoordinator();
  const snapshots = new TabScenarioStore();
  const rules: MockRule[] = ["a", "b", "c"].map((id) => ({
    id,
    name: id,
    enabled: false,
    pageOrigin: `https://${id}.test`,
    revision: 1,
    match: {
      method: "GET",
      url: "https://api.test/user",
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    },
    response: {
      statusCode: 200,
      headers: {},
      body: JSON.stringify({ scene: id }),
      bodyType: "json",
      bodySource: "manual",
    },
    source: { requestUrl: null, requestId: null },
    createdAt: 1,
    updatedAt: 1,
  }));
  const scenes: MockScenario[] = rules.map((rule) => ({
    id: rule.id,
    name: rule.id,
    pageOrigin: rule.pageOrigin!,
    selections: [{ ruleId: rule.id, variantId: "default" }],
    strict: false,
    updatedAt: 1,
  }));
  const state: StoredRuleState = { schemaVersion: 4, revision: 1, rules, scenarios: scenes };
  let persist: (tabId: number, preference: RuntimePreference) => Promise<void> = async () => {};
  let beforeInstall: (scene: MockScenario) => Promise<void> = async () => {};
  const capture = {
    markMocked: () => null,
    markFulfilled: () => {},
    markFulfillFailed: () => {},
  };
  const interceptor = new FetchInterceptor(capture, {
    isMockingEnabled: (tab) => active.has(tab),
    getPageOrigin: (tab) => origins.get(tab) ?? null,
    onHit: () => {},
    onFailure: () => {},
  });
  const runtime = new TabRuntimeController({
    driver: {
      isCaptureEnabled: () => false,
      isMockEnabled: (tab) => active.has(tab),
      enableCapture: async () => {},
      disableCapture: async () => {},
      enableMock: async (tab) => {
        const snapshot = snapshots.get(tab);
        if (snapshot !== undefined) interceptor.installTab(tab, snapshot.rules, snapshot.strict);
        active.add(tab);
      },
      disableMock: async (tab) => {
        active.delete(tab);
      },
      detach: async (tab) => {
        active.delete(tab);
      },
      synchronizeRules: async () => {},
    },
    readOrigin: async (tab) => origins.get(tab)!,
    describeError: async (cause) => String(cause),
    onChanged: () => {},
    persistDesired: (tab, preference) => persist(tab, preference),
  });
  const getState = vi.fn(async () => state);
  const start = vi.fn(async (tabId: number) => {
    await runtime.setMockEnabled(tabId, true);
    if (!active.has(tabId)) throw new Error("Mock stopped");
  });
  const application = new RuleApplicationService(
    { getState, save: vi.fn() },
    {
      synchronize: async () => {},
      publish: async () => {},
      readOrigin: async (tab) => origins.get(tab)!,
      start,
      installScenario: async (tabId, scene, selected, scope) => {
        await beforeInstall(scene);
        scope.assertCurrent();
        await snapshots.save(
          {
            tabId,
            pageOrigin: scene.pageOrigin,
            scenarioId: scene.id,
            scenarioName: scene.name,
            strict: scene.strict,
            rules: selected,
          },
          scope.assertCurrent,
        );
        scope.assertCurrent();
        interceptor.installTab(tabId, selected, scene.strict);
      },
    },
    operations,
  );
  const lifecycle = new TabLifecycleService(operations, {
    ready: async () => {},
    runtime,
    snapshots,
    release: (tab) => interceptor.releaseTab(tab),
    onNavigation: async () => {},
    onRemoved: async () => {},
  });
  return {
    origins,
    active,
    operations,
    snapshots,
    runtime,
    application,
    lifecycle,
    interceptor,
    getState,
    start,
    setPersist: (hook: typeof persist) => {
      persist = hook;
    },
    setBeforeInstall: (hook: typeof beforeInstall) => {
      beforeInstall = hook;
    },
  };
}

describe("Tab lifecycle and application integration", () => {
  it("waits for old navigation persistence and cleanup before installing a new scene", async () => {
    const h = harness();
    await h.application.applyScenario("a", 7, "https://a.test");
    const blocked = deferred(),
      entered = deferred();
    h.setPersist(async (tab, preference) => {
      if (tab === 7 && !preference.mockEnabled) {
        entered.resolve();
        await blocked.promise;
      }
    });
    h.origins.set(7, "https://b.test");
    const navigating = h.lifecycle.navigate(7, "https://b.test");
    await entered.promise;
    h.getState.mockClear();
    const applying = h.application.applyScenario("b", 7, "https://b.test");
    // Another Tab can still work while this Tab's storage is blocked.
    expect((await h.application.applyScenario("b", 8, "https://b.test")).applied).toBe(true);
    expect(h.getState).toHaveBeenCalledTimes(1);
    blocked.resolve();
    await navigating;
    expect((await applying).applied).toBe(true);
    expect(h.active.has(7)).toBe(true);
    expect(h.runtime.getDesired(7).mockEnabled).toBe(true);
    expect(h.snapshots.get(7)?.scenarioId).toBe("b");
    expect(h.interceptor.describeTab(7)).toEqual({ b: { revision: 1, variantId: "default" } });
  });

  it("cancels an in-flight installation on navigation, then accepts the new page", async () => {
    const h = harness();
    await h.application.applyScenario("a", 7, "https://a.test");
    const blocked = deferred(),
      entered = deferred();
    h.setBeforeInstall(async (scene) => {
      if (scene.id === "a") {
        entered.resolve();
        await blocked.promise;
      }
    });
    const oldApply = h.application.applyScenario("a", 7, "https://a.test");
    await entered.promise;
    h.origins.set(7, "https://b.test");
    const navigating = h.lifecycle.navigate(7, "https://b.test");
    const newApply = h.application.applyScenario("b", 7, "https://b.test");
    blocked.resolve();
    expect((await oldApply).applied).toBe(false);
    await navigating;
    expect((await newApply).applied).toBe(true);
    expect(h.interceptor.describeTab(7)).toHaveProperty("b");
    expect(h.start.mock.calls.filter(([tab]) => tab === 7)).toHaveLength(2);
  });

  it("keeps a stopped Tab off when an older apply finishes later", async () => {
    const h = harness();
    await h.application.applyScenario("a", 7, "https://a.test");
    const blocked = deferred(),
      entered = deferred();
    h.setBeforeInstall(async () => {
      entered.resolve();
      await blocked.promise;
    });
    const applying = h.application.applyScenario("a", 7, "https://a.test");
    await entered.promise;
    const stopped = h.lifecycle.stopMock(7);
    blocked.resolve();
    expect((await applying).applied).toBe(false);
    await stopped;
    expect(h.active.has(7)).toBe(false);
    expect(h.runtime.getDesired(7).mockEnabled).toBe(false);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("does not resurrect a closed Tab or its persisted snapshot", async () => {
    const h = harness();
    await h.application.applyScenario("a", 7, "https://a.test");
    const blocked = deferred(),
      entered = deferred();
    h.setBeforeInstall(async () => {
      entered.resolve();
      await blocked.promise;
    });
    const applying = h.application.applyScenario("a", 7, "https://a.test");
    await entered.promise;
    const removed = h.lifecycle.remove(7);
    blocked.resolve();
    expect((await applying).applied).toBe(false);
    await removed;
    expect(h.snapshots.get(7)).toBeUndefined();
    expect(session["tabScenario:7"]).toBeUndefined();
    expect(h.active.has(7)).toBe(false);
    await expect(h.application.applyScenario("a", 7, "https://a.test")).rejects.toThrow("旧操作已取消");
  });

  it("discards queued work for an intermediate page in A → B → C navigation", async () => {
    const h = harness();
    await h.application.applyScenario("a", 7, "https://a.test");
    const blocked = deferred(),
      entered = deferred();
    h.setPersist(async (_tab, preference) => {
      if (!preference.mockEnabled) {
        entered.resolve();
        await blocked.promise;
      }
    });
    h.origins.set(7, "https://b.test");
    const first = h.lifecycle.navigate(7, "https://b.test");
    await entered.promise;
    const stale = h.application.applyScenario("b", 7, "https://b.test");
    const rejected = expect(stale).rejects.toThrow("旧操作已取消");
    h.origins.set(7, "https://c.test");
    const second = h.lifecycle.navigate(7, "https://c.test");
    const last = h.application.applyScenario("c", 7, "https://c.test");
    blocked.resolve();
    await Promise.all([first, second, rejected]);
    expect((await last).applied).toBe(true);
    expect(h.active.has(7)).toBe(true);
    expect(h.interceptor.describeTab(7)).toHaveProperty("c");
  });
});
