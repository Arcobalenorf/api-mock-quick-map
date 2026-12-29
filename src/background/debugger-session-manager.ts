import { parseHttpOrigin, readTabAddress } from "../shared/tab-address";

export class DebuggerSessionManager {
  private readonly attachedTabs = new Set<number>();
  private readonly attachingTabs = new Map<number, Promise<void>>();
  private readonly debuggeesByTab = new Map<number, chrome.debugger.Debuggee>();

  isAttached(tabId: number): boolean {
    return this.attachedTabs.has(tabId);
  }

  async ensureAttached(tabId: number): Promise<void> {
    if (this.attachedTabs.has(tabId)) return;
    const existing = this.attachingTabs.get(tabId);
    if (existing !== undefined) {
      await existing;
      return;
    }

    const attaching = this.resolveTabDebuggee(tabId)
      .then(async (debuggee) => {
        try {
          await chrome.debugger.attach(debuggee, "1.3");
        } catch (cause: unknown) {
          // A restarted worker can inherit this extension's existing attachment.
          // A read command succeeds only when Chrome recognizes our ownership;
          // another client's debugger is never detached or taken over.
          if (!(cause instanceof Error) || !/already attached/i.test(cause.message)) throw cause;
          const result = await chrome.debugger
            .sendCommand(debuggee, "Page.getFrameTree")
            .catch(() => undefined);
          if (typeof result !== "object" || result === null || !("frameTree" in result)) throw cause;
        }
        this.debuggeesByTab.set(tabId, debuggee);
        this.attachedTabs.add(tabId);
      })
      .finally(() => {
        this.attachingTabs.delete(tabId);
      });
    this.attachingTabs.set(tabId, attaching);
    await attaching;
  }

  async detach(tabId: number, recoverOwned = false): Promise<void> {
    await this.attachingTabs.get(tabId)?.catch(() => undefined);
    if (!this.attachedTabs.delete(tabId)) {
      if (!recoverOwned) return;
      // A stop arriving before worker restoration must also release an inherited
      // attachment, but only after Chrome confirms this extension owns it.
      const result = await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree").catch(() => undefined);
      if (typeof result === "object" && result !== null && "frameTree" in result) {
        await chrome.debugger.detach({ tabId }).catch(() => undefined);
      }
      return;
    }
    const debuggee = this.forgetDebuggee(tabId);
    if (debuggee !== undefined) {
      await chrome.debugger.detach(debuggee).catch(() => undefined);
    }
  }

  forgetDetached(source: chrome.debugger.Debuggee): number | null {
    const tabId = this.resolveSourceTabId(source);
    if (tabId === null || !this.attachedTabs.delete(tabId)) return null;
    this.forgetDebuggee(tabId);
    return tabId;
  }

  getDebuggee(tabId: number): chrome.debugger.Debuggee {
    const debuggee = this.debuggeesByTab.get(tabId);
    if (debuggee === undefined) {
      throw new Error(`Tab ${tabId} 的调试会话尚未附加`);
    }
    return debuggee;
  }

  resolveSourceTabId(source: chrome.debugger.Debuggee): number | null {
    return source.tabId ?? null;
  }

  normalizeSession(tabId: number, source: chrome.debugger.DebuggerSession): chrome.debugger.DebuggerSession {
    const debuggee = this.getDebuggee(tabId);
    return source.sessionId === undefined ? debuggee : { ...debuggee, sessionId: source.sessionId };
  }

  private async resolveTabDebuggee(tabId: number): Promise<chrome.debugger.Debuggee> {
    const tab = await chrome.tabs.get(tabId);
    if (!parseHttpOrigin(await readTabAddress(tab))) {
      throw new Error("当前仅支持 HTTP 和 HTTPS 页面");
    }
    return { tabId };
  }

  private forgetDebuggee(tabId: number): chrome.debugger.Debuggee | undefined {
    const debuggee = this.debuggeesByTab.get(tabId);
    this.debuggeesByTab.delete(tabId);
    return debuggee;
  }
}
