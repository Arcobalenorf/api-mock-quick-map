import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChildTargets } from "./child-targets";

const send = vi.fn(async (session: object, method: string) => {
  expect(session).toBeDefined();
  if (method === "Network.enable") throw new Error("Network unavailable");
});
const removed = vi.fn();
const warn = vi.fn();
const children = new ChildTargets({
  enabled: () => true,
  removed,
  warn,
  bypass: () => true,
  disableCache: () => true,
});

beforeEach(async () => {
  vi.clearAllMocks();
  children.clear(7);
  vi.stubGlobal("chrome", { debugger: { sendCommand: send } });
  await children.enable(7, "Network");
});

describe("child debugger sessions", () => {
  it("resumes an iframe even if a domain fails and removes nested workers on detach", async () => {
    const session = { tabId: 7, sessionId: "frame" };
    children.handle({ tabId: 7 }, "Target.attachedToTarget", {
      sessionId: "frame",
      targetInfo: { type: "iframe" },
      waitingForDebugger: true,
    });
    children.handle(session, "Target.attachedToTarget", {
      sessionId: "job",
      targetInfo: { type: "worker" },
      waitingForDebugger: true,
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(session, "Runtime.runIfWaitingForDebugger"));
    expect(warn).toHaveBeenCalledWith(7, expect.stringContaining("Network unavailable"));
    expect(send).toHaveBeenCalledWith(session, "Network.setBypassServiceWorker", { bypass: true });
    expect(send).toHaveBeenCalledWith(
      session,
      "Target.setAutoAttach",
      expect.objectContaining({ flatten: true }),
    );
    expect(children.child(7, "job")?.kind).toBe("worker");
    expect(children.child(8, "job")).toBeUndefined();
    for (const sessionId of ["frame", "job"]) {
      expect(send).toHaveBeenCalledWith({ tabId: 7, sessionId }, "Network.setCacheDisabled", {
        cacheDisabled: true,
      });
    }
    await children.setCacheDisabled(7, false);
    for (const sessionId of ["frame", "job"]) {
      expect(send).toHaveBeenCalledWith({ tabId: 7, sessionId }, "Network.setCacheDisabled", {
        cacheDisabled: false,
      });
    }
    await children.update(7, "Fetch", true);
    expect(send).toHaveBeenCalledWith(session, "Fetch.enable", expect.anything());
    expect(send).not.toHaveBeenCalledWith({ tabId: 7, sessionId: "job" }, "Fetch.enable", expect.anything());
    children.handle({ tabId: 7 }, "Target.detachedFromTarget", { sessionId: "frame" });
    expect(children.child(7, "job")?.kind).toBeUndefined();
    expect(removed).toHaveBeenCalledWith(7, "job");
  });

  it("never enables capture or interception on a shared worker", async () => {
    children.handle({ tabId: 7 }, "Target.attachedToTarget", {
      sessionId: "shared",
      targetInfo: { type: "shared_worker" },
      waitingForDebugger: true,
    });
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith({ tabId: 7, sessionId: "shared" }, "Runtime.runIfWaitingForDebugger"),
    );
    expect(children.child(7, "shared")).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
