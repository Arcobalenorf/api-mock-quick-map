import { beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeDiagnosticsStore } from "./runtime-diagnostics-store";

let sessionState: Record<string, unknown>;

beforeEach(() => {
  sessionState = {};
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: sessionState[key] }),
        set: async (value: Record<string, unknown>) => Object.assign(sessionState, value),
        remove: async (key: string) => {
          delete sessionState[key];
        },
      },
    },
  });
});

describe("RuntimeDiagnosticsStore", () => {
  it("keeps only bounded recent diagnostics and truncates long messages", async () => {
    const store = new RuntimeDiagnosticsStore();
    for (let index = 0; index < 25; index += 1) {
      await store.add({
        tabId: 7,
        level: "error",
        code: "MOCK_FULFILL_FAILED",
        message: `${index}:${"x".repeat(2_000)}`,
        ruleId: "rule-1",
        occurredAt: index,
      });
    }

    const diagnostics = await store.list(7);
    expect(diagnostics).toHaveLength(20);
    expect(diagnostics[0]?.message.startsWith("24:")).toBe(true);
    expect(diagnostics.every((entry) => entry.message.length <= 1_000)).toBe(true);
  });
});
