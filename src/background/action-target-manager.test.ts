import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionTargetManager } from "./action-target-manager";

const storageState: Record<string, unknown> = {};

beforeEach(() => {
  for (const key of Object.keys(storageState)) delete storageState[key];
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: storageState[key] })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(storageState, values);
        }),
      },
    },
    sidePanel: {
      setOptions: vi.fn().mockResolvedValue(undefined),
      open: vi.fn().mockResolvedValue(undefined),
    },
    runtime: {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    },
    tabs: {
      get: vi.fn(async (tabId: number) => ({
        id: tabId,
        windowId: tabId === 84 ? 12 : 11,
        active: tabId !== 76,
        url: "https://site.test/home",
      })),
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ActionTargetManager", () => {
  it("opens a Side Panel for the exact tab delivered by chrome.action.onClicked", async () => {
    const manager = new ActionTargetManager();

    await manager.openForTab({ id: 73, windowId: 11 } as chrome.tabs.Tab);

    expect(chrome.sidePanel.setOptions).not.toHaveBeenCalled();
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 11 });
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: "ACTION_TARGET_CHANGED",
      tabId: 73,
      windowId: 11,
    });
    await expect(manager.resolve(11)).resolves.toBe(73);
    await expect(manager.resolve(11)).resolves.toBe(73);
  });

  it("rebinds the visible page in place without opening another panel", async () => {
    const manager = new ActionTargetManager();
    await manager.openForTab({ id: 73, windowId: 11 } as chrome.tabs.Tab);
    await manager.bindCurrent(11, 75, "https://site.test");
    await expect(manager.resolve(11)).resolves.toBe(75);
    expect(chrome.sidePanel.open).toHaveBeenCalledTimes(1);
    await manager.removeTab(73);
    await expect(manager.resolve(11)).resolves.toBe(75);
  });

  it("keeps the old binding if the selected tab changes window, origin or activation", async () => {
    const manager = new ActionTargetManager();
    await manager.bindCurrent(11, 73, "https://site.test");
    await expect(manager.bindCurrent(11, 84, "https://site.test")).rejects.toThrow("已变化");
    await expect(manager.bindCurrent(11, 74, "https://other.test")).rejects.toThrow("已变化");
    await expect(manager.bindCurrent(11, 76, "https://site.test")).rejects.toThrow("已变化");
    await expect(manager.resolve(11)).resolves.toBe(73);
    expect(chrome.sidePanel.open).not.toHaveBeenCalled();
  });

  it("keeps targets from different browser windows independent", async () => {
    const manager = new ActionTargetManager();
    await manager.openForTab({ id: 73, windowId: 11 } as chrome.tabs.Tab);
    await manager.openForTab({ id: 84, windowId: 12 } as chrome.tabs.Tab);

    await expect(manager.resolve(12)).resolves.toBe(84);
    await expect(manager.resolve(11)).resolves.toBe(73);
  });

  it("updates an already-open panel with the newly clicked exact Tab", async () => {
    const manager = new ActionTargetManager();

    await manager.openForTab({ id: 73, windowId: 11 } as chrome.tabs.Tab);
    await manager.openForTab({ id: 74, windowId: 11 } as chrome.tabs.Tab);

    expect(chrome.sidePanel.open).toHaveBeenCalledTimes(2);
    expect(chrome.runtime.sendMessage).toHaveBeenLastCalledWith({
      type: "ACTION_TARGET_CHANGED",
      tabId: 74,
      windowId: 11,
    });
    await expect(manager.resolve(11)).resolves.toBe(74);
  });

  it("keeps a panel binding for the browser session and rejects malformed targets", async () => {
    vi.spyOn(Date, "now").mockReturnValue(10_000);
    const manager = new ActionTargetManager();
    await manager.openForTab({ id: 73, windowId: 11 } as chrome.tabs.Tab);
    vi.spyOn(Date, "now").mockReturnValue(40_001);

    await expect(manager.resolve(11)).resolves.toBe(73);

    storageState.sidePanelTargetsV1 = { "12": { tabId: "bad", capturedAt: 1 } };
    await expect(manager.resolve(12)).rejects.toThrow("尚未绑定网页");
  });

  it("cleans up the action target when Chrome cannot open the panel", async () => {
    vi.mocked(chrome.sidePanel.open).mockRejectedValueOnce(new Error("open failed"));
    const manager = new ActionTargetManager();

    await expect(manager.openForTab({ id: 73, windowId: 11 } as chrome.tabs.Tab)).rejects.toThrow(
      "open failed",
    );
    await expect(manager.resolve(11)).rejects.toThrow("尚未绑定网页");
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("removes bindings when their exact tab closes", async () => {
    const manager = new ActionTargetManager();
    await manager.openForTab({ id: 73, windowId: 11 } as chrome.tabs.Tab);
    await manager.openForTab({ id: 84, windowId: 12 } as chrome.tabs.Tab);

    await manager.removeTab(73);

    await expect(manager.resolve(11)).rejects.toThrow("尚未绑定网页");
    await expect(manager.resolve(12)).resolves.toBe(84);
  });
});
