type Session = chrome.debugger.DebuggerSession;
type Kind = "worker" | "iframe";
type Domain = "Network" | "Fetch";

const AUTO_ATTACH = {
  autoAttach: true,
  flatten: true,
  waitForDebuggerOnStart: true,
  filter: [{ type: "iframe" }, { type: "worker" }],
};

export const DOMAIN_OPTIONS = {
  Network: {
    maxTotalBufferSize: 20_000_000,
    maxResourceBufferSize: 5_000_000,
    maxPostDataSize: 1_000_000,
  },
  Fetch: {
    patterns: ["Fetch", "XHR", "Other", "Ping"].map((resourceType) => ({
      urlPattern: "*",
      resourceType,
      requestStage: "Request",
    })),
  },
};

interface Child {
  session: Session;
  parent?: string;
  kind: Kind;
}

interface Options {
  enabled: (tabId: number, domain: Domain) => boolean;
  bypass: (tabId: number) => boolean;
  disableCache: (tabId: number) => boolean;
  removed: (tabId: number, id: string) => void;
  warn: (tabId: number, message: string) => void;
}

// Only follow dedicated workers and out-of-process frames owned by this Tab.
// Shared and service workers can serve unrelated pages.
export class ChildTargets {
  private readonly tabs = new Map<number, Map<string, Child>>();

  constructor(private readonly options: Options) {}

  async enable(tabId: number, domain: Domain): Promise<void> {
    if (this.tabs.has(tabId)) return this.update(tabId, domain, true);
    this.tabs.set(tabId, new Map());
    await this.autoAttach({ tabId });
  }

  async update(tabId: number, domain: Domain, enabled: boolean): Promise<void> {
    const children = this.tabs.get(tabId);
    if (!children) return;
    // Dedicated workers expose Network, while Fetch pauses on the owning frame.
    await Promise.all(
      [...children.values()]
        .filter((child) => domain !== "Fetch" || child.kind !== "worker")
        .map(({ session }) =>
          this.command(
            session,
            domain + (enabled ? ".enable" : ".disable"),
            enabled ? DOMAIN_OPTIONS[domain] : {},
          ),
        ),
    );
  }

  async setBypass(tabId: number, bypass: boolean): Promise<void> {
    const children = this.tabs.get(tabId);
    if (!children) return;
    await Promise.all(
      [...children.values()]
        .filter((child) => child.kind === "iframe")
        .map(({ session }) => this.command(session, "Network.setBypassServiceWorker", { bypass })),
    );
  }

  async setCacheDisabled(tabId: number, cacheDisabled: boolean): Promise<void> {
    const children = this.tabs.get(tabId);
    if (!children) return;
    await Promise.all(
      [...children.values()].map(({ session }) =>
        this.command(session, "Network.setCacheDisabled", { cacheDisabled }),
      ),
    );
  }

  clear(tabId: number): void {
    this.tabs.delete(tabId);
  }

  child(tabId: number, id: string): Child | undefined {
    return this.tabs.get(tabId)?.get(id);
  }

  handle(parent: Session, method: string, params?: object): void {
    const tabId = parent.tabId!;
    const event = params as
      { sessionId?: string; targetInfo?: { type?: string }; waitingForDebugger?: boolean } | undefined;
    const id = event?.sessionId;
    if (!id) return;
    if (method === "Target.detachedFromTarget") {
      this.remove(tabId, id);
      return;
    }
    if (method !== "Target.attachedToTarget") return;
    const session = { tabId, sessionId: id };
    const kind = event.targetInfo?.type;
    const children = this.tabs.get(tabId);
    const tasks: Promise<void>[] = [];
    if (children && (kind === "worker" || kind === "iframe")) {
      children.set(id, { session, parent: parent.sessionId, kind });
      for (const domain of ["Network", "Fetch"] as const) {
        if (kind === "worker" && domain === "Fetch") continue;
        if (this.options.enabled(tabId, domain))
          tasks.push(this.command(session, domain + ".enable", DOMAIN_OPTIONS[domain]));
      }
      if (kind === "iframe" && this.options.bypass(tabId)) {
        tasks.push(this.command(session, "Network.setBypassServiceWorker", { bypass: true }));
      }
      if (this.options.disableCache(tabId)) {
        tasks.push(this.command(session, "Network.setCacheDisabled", { cacheDisabled: true }));
      }
      tasks.push(this.autoAttach(session));
    }
    // Never leave page code suspended if a domain is unavailable or slow.
    if (event.waitingForDebugger) {
      let resumed = false;
      const resume = () => {
        if (resumed) return;
        resumed = true;
        return chrome.debugger.sendCommand(session, "Runtime.runIfWaitingForDebugger").catch(() => undefined);
      };
      const timer = setTimeout(() => void resume(), 1500);
      void Promise.allSettled(tasks).then(() => {
        clearTimeout(timer);
        return resume();
      });
    }
  }

  private remove(tabId: number, id: string): void {
    const children = this.tabs.get(tabId);
    if (!children?.delete(id)) return;
    this.options.removed(tabId, id);
    for (const [childId, child] of children) {
      if (child.parent === id) this.remove(tabId, childId);
    }
  }

  private autoAttach(session: Session): Promise<void> {
    return this.command(session, "Target.setAutoAttach", AUTO_ATTACH);
  }

  private async command(session: Session, method: string, params: Record<string, unknown>): Promise<void> {
    try {
      await chrome.debugger.sendCommand(session, method, params);
    } catch (error) {
      if (
        !this.tabs.has(session.tabId!) ||
        (session.sessionId && !this.child(session.tabId!, session.sessionId))
      )
        return;
      this.options.warn(session.tabId!, "部分子页面或 Worker 无法调试（" + method + "）：" + String(error));
    }
  }
}
