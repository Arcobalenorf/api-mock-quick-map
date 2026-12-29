import type { TabScenarioState } from "../shared/types";
import { normalizeMockRule } from "../shared/rule-validation";
import { documentStore } from "../storage/document-store";

const PREFIX = "tabScenario:";

/** Body snapshots live in IndexedDB; session references control their lifetime. */
export class TabScenarioStore {
  private readonly states = new Map<number, TabScenarioState>();
  private queue: Promise<unknown> = Promise.resolve();

  get(tabId: number): TabScenarioState | undefined {
    return this.states.get(tabId);
  }

  async restore(): Promise<TabScenarioState[]> {
    const references = await chrome.storage.session.get(null);
    const active = new Set<string>();
    for (const [key, reference] of Object.entries(references)) {
      if (!key.startsWith(PREFIX) || typeof reference !== "string") continue;
      const value = await documentStore.get(reference);
      if (typeof value !== "object" || value === null) continue;
      const state = value as TabScenarioState;
      if (String(state.tabId) !== key.slice(PREFIX.length) || !Array.isArray(state.rules)) continue;
      state.rules = state.rules.map(normalizeMockRule);
      this.states.set(state.tabId, state);
      active.add(reference);
    }
    for (const key of await documentStore.keys()) {
      if (typeof key === "string" && key.startsWith(PREFIX) && !active.has(key))
        await documentStore.remove(key);
    }
    return [...this.states.values()];
  }

  async save(state: TabScenarioState, assertCurrent: () => void = () => {}): Promise<void> {
    const copy = structuredClone(state);
    return this.serialize(() => this.persist(copy, assertCurrent));
  }

  async remove(tabId: number): Promise<void> {
    return this.serialize(() => this.delete(tabId));
  }

  async removeOutsideOrigin(tabId: number, url: string): Promise<boolean> {
    return this.serialize(async () => {
      let origin: string | null = null;
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") origin = parsed.origin;
      } catch {
        /* Unsupported destinations also invalidate the page scope. */
      }
      const current = this.states.get(tabId);
      if (current === undefined || current.pageOrigin === origin) return false;
      await this.delete(tabId);
      return true;
    });
  }

  private async persist(state: TabScenarioState, assertCurrent: () => void): Promise<void> {
    assertCurrent();
    const copy = structuredClone(state);
    copy.rules = copy.rules.map((rule) => ({
      ...normalizeMockRule(rule),
      source: { requestUrl: null, requestId: null },
    }));
    const key = `${PREFIX}${state.tabId}`;
    const previous = (await chrome.storage.session.get(key))[key] as unknown;
    const reference = `${key}:${crypto.randomUUID()}`;
    let published = false;
    try {
      await documentStore.put(reference, copy);
      assertCurrent();
      await chrome.storage.session.set({ [key]: reference });
      published = true;
      assertCurrent();
    } catch (cause: unknown) {
      // A lifecycle change may arrive while publishing the reference. Restore
      // the previous selection before another queued operation may use it.
      if (published) {
        if (typeof previous === "string") await chrome.storage.session.set({ [key]: previous });
        else await chrome.storage.session.remove(key);
      }
      await documentStore.remove(reference).catch(() => undefined);
      throw cause;
    }
    this.states.set(state.tabId, copy);
    if (typeof previous === "string")
      await documentStore
        .remove(previous)
        .catch((cause: unknown) => console.warn("Snapshot garbage collection deferred", cause));
  }

  private async delete(tabId: number): Promise<void> {
    const key = `${PREFIX}${tabId}`;
    const reference = (await chrome.storage.session.get(key))[key] as unknown;
    await chrome.storage.session.remove(key);
    this.states.delete(tabId);
    if (typeof reference === "string")
      await documentStore
        .remove(reference)
        .catch((cause: unknown) => console.warn("Snapshot garbage collection deferred", cause));
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(operation);
    this.queue = pending.catch(() => undefined);
    return pending;
  }
}
