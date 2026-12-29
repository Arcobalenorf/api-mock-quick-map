import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TabScenarioState } from "../shared/types";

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
import { TabScenarioStore } from "./tab-scenario-store";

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
  });
});

function scene(): TabScenarioState {
  return {
    tabId: 7,
    pageOrigin: "https://example.com",
    scenarioId: "empty",
    scenarioName: "Empty",
    strict: true,
    rules: [
      {
        id: "rule",
        name: "Rule",
        enabled: true,
        revision: 3,
        pageOrigin: "https://example.com",
        match: {
          method: "GET",
          url: "https://api.example.com/users",
          type: "exact",
          originMode: "exact",
          queryMode: "exact",
        },
        response: { statusCode: 200, headers: {}, body: "[]", bodyType: "json", bodySource: "manual" },
        source: { requestId: null, requestUrl: null },
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

describe("durable Tab snapshot references", () => {
  it("rolls back a reference if the operation is cancelled during publication", async () => {
    const store = new TabScenarioStore();
    await store.save(scene());
    const reference = session["tabScenario:7"];
    const originalSet = chrome.storage.session.set;
    let cancelled = false;
    vi.spyOn(chrome.storage.session, "set").mockImplementationOnce(async (value) => {
      await originalSet(value);
      cancelled = true;
    });
    await expect(
      store.save({ ...scene(), scenarioName: "Cancelled" }, () => {
        if (cancelled) throw new Error("superseded");
      }),
    ).rejects.toThrow("superseded");
    expect(session["tabScenario:7"]).toBe(reference);
    expect(store.get(7)?.scenarioName).toBe("Empty");
    expect(documents.size).toBe(1);
    const restarted = new TabScenarioStore();
    await restarted.restore();
    expect(restarted.get(7)?.scenarioName).toBe("Empty");
  });

  it("retains the old selection when deleting its session reference fails", async () => {
    const store = new TabScenarioStore();
    await store.save(scene());
    vi.spyOn(chrome.storage.session, "remove").mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(store.remove(7)).rejects.toThrow("storage unavailable");
    expect(store.get(7)?.scenarioId).toBe("empty");
    expect(session["tabScenario:7"]).toBeDefined();
  });
  it("clears stale page selections even without an active runtime and preserves other Tabs", async () => {
    const store = new TabScenarioStore();
    await store.save(scene());
    await store.save({ ...scene(), tabId: 8 });
    expect(await store.removeOutsideOrigin(7, "https://example.com/another-path")).toBe(false);
    expect(await store.removeOutsideOrigin(7, "https://other.example.com/")).toBe(true);
    expect(store.get(7)).toBeUndefined();
    expect(session["tabScenario:7"]).toBeUndefined();
    expect(store.get(8)).toBeDefined();
    const restarted = new TabScenarioStore();
    await restarted.restore();
    expect(restarted.get(7)).toBeUndefined();
    expect(restarted.get(8)).toBeDefined();
  });
  it("serializes cleanup behind a pending save and rejects unsupported destinations", async () => {
    const store = new TabScenarioStore();
    const saving = store.save(scene());
    const navigating = store.removeOutsideOrigin(7, "chrome://newtab");
    await saving;
    expect(await navigating).toBe(true);
    expect(store.get(7)).toBeUndefined();
    expect(documents.size).toBe(0);
  });
  it("restores the selected version in a new worker instance", async () => {
    const original = scene();
    await new TabScenarioStore().save(original);
    original.rules[0]!.response.body = "{}";
    const restarted = new TabScenarioStore();
    await restarted.restore();
    expect(restarted.get(7)).toMatchObject({
      scenarioId: "empty",
      strict: true,
      rules: [{ revision: 3, response: { body: "[]" } }],
    });
    expect(typeof session["tabScenario:7"]).toBe("string");
  });
  it("collects replaced and orphaned snapshots without deleting rule data", async () => {
    const store = new TabScenarioStore();
    await store.save(scene());
    await store.save({ ...scene(), scenarioName: "Updated" });
    expect(documents.size).toBe(1);
    documents.set("rules", { rules: [] });
    session = {};
    await new TabScenarioStore().restore();
    expect([...documents.keys()]).toEqual(["rules"]);
  });
});
