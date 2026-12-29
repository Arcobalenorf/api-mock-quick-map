import { afterEach, describe, expect, it, vi } from "vitest";
import { getActiveTab, getDebuggerAccess, getTabById } from "./extension-api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("debugger target access", () => {
  it("allows normal web pages", () => {
    expect(getDebuggerAccess("https://example.com/app")).toEqual({
      allowed: true,
      reason: null,
    });
  });

  it("rejects pages owned by another extension", () => {
    const result = getDebuggerAccess("chrome-extension://ponmlkjihgfedcba/options.html");
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("其他扩展");
  });

  it("rejects this extension's own page as a capture target", () => {
    expect(getDebuggerAccess("chrome-extension://abcdefghijklmnop/popup.html").allowed).toBe(false);
  });

  it("uses the exact tab captured by the extension action click", async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, targetTabId: 7 });
    const get = vi.fn().mockResolvedValue({
      id: 7,
      url: "http://localhost:9000/app",
      windowId: 42,
    });
    vi.stubGlobal("chrome", {
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 42 }) },
      runtime: { sendMessage },
      tabs: { get },
      debugger: { getTargets: vi.fn().mockResolvedValue([]) },
    });

    await expect(getActiveTab()).resolves.toEqual({
      id: 7,
      label: "localhost:9000",
      url: "http://localhost:9000/app",
      origin: "http://localhost:9000",
      debuggerAccess: true,
      debuggerAccessReason: null,
    });
    expect(sendMessage).toHaveBeenCalledWith({ type: "GET_PANEL_TARGET", windowId: 42 });
    expect(get).toHaveBeenCalledWith(7);
  });

  it("revalidates the bound tab without consuming a new action target", async () => {
    const get = vi.fn().mockResolvedValue({
      id: 7,
      url: "https://example.com/app",
      windowId: 42,
    });
    const sendMessage = vi.fn();
    vi.stubGlobal("chrome", {
      runtime: { sendMessage },
      tabs: { get },
      debugger: { getTargets: vi.fn().mockResolvedValue([]) },
    });

    await expect(getTabById(7)).resolves.toMatchObject({
      id: 7,
      label: "example.com",
      debuggerAccess: true,
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
