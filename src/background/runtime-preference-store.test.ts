import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseRuntimePreferences, RuntimePreferenceStore } from "./runtime-preference-store";

let sessionState: Record<string, unknown>;

beforeEach(() => {
  sessionState = {};
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: sessionState[key] }),
        set: async (value: Record<string, unknown>) => Object.assign(sessionState, value),
      },
    },
  });
});

describe("RuntimePreferenceStore", () => {
  it("persists enabled per-Tab intent and removes an all-off preference", async () => {
    const store = new RuntimePreferenceStore();
    await store.save(7, { captureEnabled: true, mockEnabled: false }, "https://example.com");

    await expect(store.list()).resolves.toMatchObject([
      {
        tabId: 7,
        origin: "https://example.com",
        captureEnabled: true,
        mockEnabled: false,
      },
    ]);

    await store.save(7, { captureEnabled: false, mockEnabled: false }, null);
    await expect(store.list()).resolves.toEqual([]);
  });

  it("drops malformed, unsupported, and all-off stored entries", () => {
    expect(
      parseRuntimePreferences({
        schemaVersion: 1,
        tabs: {
          "7": {
            tabId: 7,
            origin: "https://example.com",
            captureEnabled: false,
            mockEnabled: true,
            updatedAt: 1,
          },
          "8": {
            tabId: 9,
            origin: "https://example.com",
            captureEnabled: true,
            mockEnabled: false,
            updatedAt: 1,
          },
          "10": {
            tabId: 10,
            origin: "chrome://extensions",
            captureEnabled: true,
            mockEnabled: false,
            updatedAt: 1,
          },
        },
      }),
    ).toEqual({
      "7": expect.objectContaining({ tabId: 7, mockEnabled: true }),
    });
    expect(parseRuntimePreferences({ schemaVersion: 2, tabs: {} })).toEqual({});
  });
});
