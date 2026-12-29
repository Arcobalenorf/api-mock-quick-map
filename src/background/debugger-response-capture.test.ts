import { beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkRequestStore } from "./network-request-store";

type DebuggerEventListener = (
  source: chrome.debugger.DebuggerSession,
  method: string,
  params?: object,
) => void;
type DebuggerDetachListener = (source: chrome.debugger.Debuggee, reason: string) => void;

let debuggerEventListener: DebuggerEventListener | null;
let debuggerDetachListener: DebuggerDetachListener | null;
let sendCommand: ReturnType<typeof vi.fn>;
let attach: ReturnType<typeof vi.fn>;
let getTargets: ReturnType<typeof vi.fn>;
let getTab: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  debuggerEventListener = null;
  debuggerDetachListener = null;
  sendCommand = vi.fn().mockResolvedValue(undefined);
  attach = vi.fn().mockResolvedValue(undefined);
  getTargets = vi.fn().mockResolvedValue([]);
  getTab = vi.fn().mockResolvedValue({ id: 7, url: "http://localhost:9000/app" });
  vi.stubGlobal("chrome", {
    tabs: {
      get: getTab,
    },
    debugger: {
      onEvent: {
        addListener: (listener: DebuggerEventListener) => {
          debuggerEventListener = listener;
        },
      },
      onDetach: {
        addListener: (listener: DebuggerDetachListener) => {
          debuggerDetachListener = listener;
        },
      },
      attach,
      detach: vi.fn().mockResolvedValue(undefined),
      sendCommand,
      getTargets,
    },
    runtime: { id: "api-mock-extension-id" },
  });
});

describe("paused request safety", () => {
  it("temporarily disables HTTP caching only for the recording tab and restores it while Mock stays open", async () => {
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    await capture.start(7);
    await capture.enableCapture(7);
    const opts = { ...capture.getCaptureOptions(7), disableCache: true };
    await capture.setCaptureOptions(7, opts);
    await capture.setCaptureOptions(7, { ...opts, preserveLog: true });
    expect(capture.getCaptureOptions(7).disableCache).toBe(true);
    expect(capture.getCaptureOptions(8).disableCache).toBe(false);
    await capture.disableCapture(7);
    expect(capture.isMockingEnabled(7)).toBe(true);
    expect(capture.getCaptureOptions(7).disableCache).toBe(false);
    expect(sendCommand.mock.calls.filter(([, method]) => method === "Network.setCacheDisabled")).toEqual([
      [{ tabId: 7 }, "Network.setCacheDisabled", { cacheDisabled: true }],
      [{ tabId: 7 }, "Network.setCacheDisabled", { cacheDisabled: false }],
    ]);
    expect(sendCommand.mock.calls.some(([, method]) => method === "Network.clearBrowserCache")).toBe(false);
  });
  it("does not mark HTTP caching as disabled if the debugger refuses", async () => {
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    await capture.enableCapture(7);
    sendCommand.mockRejectedValueOnce(new Error("rejected"));
    await expect(
      capture.setCaptureOptions(7, { ...capture.getCaptureOptions(7), disableCache: true }),
    ).rejects.toThrow("rejected");
    expect(capture.getCaptureOptions(7).disableCache).toBe(false);
  });
  it("can stop an inherited owned attachment before runtime restoration", async () => {
    sendCommand.mockResolvedValue({ frameTree: { frame: { url: "http://localhost:9000/app" } } });
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    await capture.detach(7, true);
    expect(chrome.debugger.detach).toHaveBeenCalledWith({ tabId: 7 });
    expect(attach).not.toHaveBeenCalled();
  });
  it("does not detach an inherited connection without ownership", async () => {
    sendCommand.mockRejectedValue(new Error("Debugger is not attached to this tab"));
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    await capture.detach(7, true);
    expect(chrome.debugger.detach).not.toHaveBeenCalled();
  });
  it("reconciles a worker restart only after proving ownership of the existing session", async () => {
    attach.mockRejectedValueOnce(new Error("Another debugger is already attached"));
    sendCommand.mockImplementation(async (_source, method) =>
      method === "Page.getFrameTree" ? { frameTree: { frame: { url: "http://localhost:9000/app" } } } : {},
    );
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    await capture.start(7);
    expect(capture.isMockingEnabled(7)).toBe(true);
    expect(chrome.debugger.detach).not.toHaveBeenCalled();
  });

  it("does not take over a debugger owned by another client", async () => {
    attach.mockRejectedValueOnce(new Error("Another debugger is already attached"));
    sendCommand.mockRejectedValue(new Error("Debugger is not attached to this tab"));
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    await expect(capture.start(7)).rejects.toThrow("Another debugger");
    expect(chrome.debugger.detach).not.toHaveBeenCalled();
  });
  it("continues a paused request when its payload cannot be parsed", async () => {
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    await capture.start(7);
    sendCommand.mockClear();

    const listener = debuggerEventListener;
    expect(listener).not.toBeNull();
    listener?.({ tabId: 7 }, "Fetch.requestPaused", {
      requestId: "paused-request-1",
      request: { method: "GET", url: 42, headers: {} },
    });

    await vi.waitFor(() => {
      expect(sendCommand).toHaveBeenCalledWith({ tabId: 7 }, "Fetch.continueRequest", {
        requestId: "paused-request-1",
      });
    });
  });

  it("shares one debugger attachment when capture and Mock start concurrently", async () => {
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());

    await Promise.all([capture.enableCapture(7), capture.start(7)]);

    expect(attach).toHaveBeenCalledTimes(1);
    expect(capture.isCaptureEnabled(7)).toBe(true);
    expect(capture.isMockingEnabled(7)).toBe(true);
    expect(attach).toHaveBeenCalledWith({ tabId: 7 }, "1.3");
    expect(sendCommand).toHaveBeenCalledWith({ tabId: 7 }, "Network.enable", expect.any(Object));
    expect(sendCommand).toHaveBeenCalledWith({ tabId: 7 }, "Fetch.enable", expect.any(Object));
  });

  it("reports the enabled modes when Chrome closes a reload target", async () => {
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());
    const detached = vi.fn();
    capture.setDetachedListener(detached);
    await Promise.all([capture.enableCapture(7), capture.start(7)]);

    debuggerDetachListener?.({ tabId: 7 }, "target_closed");

    expect(detached).toHaveBeenCalledWith(7, "target_closed", {
      captureEnabled: true,
      mockEnabled: true,
    });
    expect(capture.isCaptureEnabled(7)).toBe(false);
    expect(capture.isMockingEnabled(7)).toBe(false);
  });

  it("attaches directly by Tab ID without enumerating CDP targets", async () => {
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());

    await capture.enableCapture(7);

    expect(attach).toHaveBeenCalledWith({ tabId: 7 }, "1.3");
    expect(getTargets).not.toHaveBeenCalled();
  });

  it("reports foreign-extension frame conflicts without modifying the page", async () => {
    attach.mockRejectedValueOnce(new Error("Cannot access a chrome-extension:// URL of different extension"));
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());

    await expect(capture.enableCapture(7)).rejects.toThrow(
      "Cannot access a chrome-extension:// URL of different extension",
    );

    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledWith({ tabId: 7 }, "1.3");
  });

  it("rejects restricted Tab URLs before attaching", async () => {
    getTab.mockResolvedValue({ id: 7, url: "chrome-extension://other-extension/page.html" });
    const { DebuggerResponseCapture } = await import("./debugger-response-capture");
    const capture = new DebuggerResponseCapture(new NetworkRequestStore());

    await expect(capture.enableCapture(7)).rejects.toThrow("仅支持 HTTP 和 HTTPS");
    expect(attach).not.toHaveBeenCalled();
  });
});
