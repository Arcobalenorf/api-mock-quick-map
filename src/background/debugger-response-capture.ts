import { ChildTargets, DOMAIN_OPTIONS } from "./child-targets";
import type { InterceptionAdapter, InterceptionCapability } from "../interception/interception-adapter";
import type { CaptureOptions, MockRule } from "../shared/types";
import type { RequestContext } from "../domain/rule-matcher";
import { DebuggerSessionManager } from "./debugger-session-manager";
import { FetchInterceptor } from "./fetch-interceptor";
import { NetworkCapturePipeline } from "./network-capture-pipeline";
import { NetworkRequestStore } from "./network-request-store";

export interface DetachedRuntimeState {
  captureEnabled: boolean;
  mockEnabled: boolean;
}

interface DebuggerResponseCaptureOptions {
  onWarning?: (tabId: number, message: string) => void;
  onTemporaryChanged?: (tabId: number) => void;
  onRequestsStored?: (tabId: number, requestCount: number) => void;
  getPageOrigin?: (tabId: number) => string | null;
  pageCheck?: (tabId: number) => Promise<boolean> | undefined;
  isMockDesired?: (tabId: number) => boolean;
}

export class DebuggerResponseCapture implements InterceptionAdapter {
  readonly id = "debugger-fetch";

  private readonly captureOptions = new Map<number, CaptureOptions>();
  private readonly children: ChildTargets;
  private readonly sessions = new DebuggerSessionManager();
  private readonly captureTabs = new Set<number>();
  private readonly mockTabs = new Set<number>();
  private readonly capture: NetworkCapturePipeline;
  private readonly interceptor: FetchInterceptor;
  private detachedListener:
    | ((tabId: number, reason: string, previousState: DetachedRuntimeState, cleanup?: Promise<void>) => void)
    | null = null;
  private hitListener: ((tabId: number, ruleId: string, revision: number, variantId: string) => void) | null =
    null;
  private failureListener: ((tabId: number, ruleId: string, error: string) => void) | null = null;

  constructor(
    store: NetworkRequestStore,
    private readonly options: DebuggerResponseCaptureOptions = {},
  ) {
    this.capture = new NetworkCapturePipeline(store, {
      isCaptureEnabled: (tabId) => this.isCaptureEnabled(tabId),
      onWarning: options.onWarning,
      onStored: options.onRequestsStored ?? (() => undefined),
    });
    this.interceptor = new FetchInterceptor(this.capture, {
      isMockingEnabled: (tabId) => this.isMockingEnabled(tabId) && (options.isMockDesired?.(tabId) ?? true),
      getPageOrigin: options.getPageOrigin,
      pageCheck: options.pageCheck,
      onTemporaryChanged: options.onTemporaryChanged,
      onFatal: (tabId) => {
        const previous = {
          captureEnabled: this.isCaptureEnabled(tabId),
          mockEnabled: this.isMockingEnabled(tabId),
        };
        const cleanup = this.detach(tabId);
        this.detachedListener?.(tabId, "request_processing_failed", previous, cleanup);
        void cleanup.catch((cause: unknown) => console.error("Failed to close debugger session", cause));
      },
      onHit: (tabId, ruleId, revision, variantId) => this.hitListener?.(tabId, ruleId, revision, variantId),
      onFailure: (tabId, ruleId, error) => this.failureListener?.(tabId, ruleId, error),
    });
    this.children = new ChildTargets({
      enabled: (tabId, domain) =>
        domain === "Network" ? this.isCaptureEnabled(tabId) : this.isMockingEnabled(tabId),
      bypass: (tabId) => this.getCaptureOptions(tabId).bypassServiceWorker,
      disableCache: (tabId) => this.getCaptureOptions(tabId).disableCache,
      removed: (tabId, id) => {
        this.capture.clearTabData(tabId, id);
        this.interceptor.releaseSession(tabId, id);
      },
      warn: options.onWarning ?? (() => undefined),
    });
    chrome.debugger.onEvent.addListener(this.handleDebuggerEvent);
    chrome.debugger.onDetach.addListener(this.handleDebuggerDetach);
  }

  setDetachedListener(
    listener: (
      tabId: number,
      reason: string,
      previousState: DetachedRuntimeState,
      cleanup?: Promise<void>,
    ) => void,
  ): void {
    this.detachedListener = listener;
  }

  setHitListener(
    listener: (tabId: number, ruleId: string, revision: number, variantId: string) => void,
  ): void {
    this.hitListener = listener;
  }

  setFailureListener(listener: (tabId: number, ruleId: string, error: string) => void): void {
    this.failureListener = listener;
  }

  async getCapability(): Promise<InterceptionCapability> {
    return {
      available: true,
      mode: "debugger",
      features: {
        responseBody: true,
        requestBodyMatch: true,
        delay: true,
        networkFailure: true,
        streaming: false,
        devToolsCoexistence: false,
      },
    };
  }

  async synchronizeRules(rules: readonly MockRule[], revision?: number): Promise<void> {
    this.interceptor.synchronizeRules(rules, revision);
  }

  installTabRules(tabId: number, rules: readonly MockRule[], strict = false): void {
    this.interceptor.installTab(tabId, rules, strict);
  }

  getLoadedRules(tabId: number): Record<string, { revision: number; variantId: string }> {
    return this.interceptor.describeTab(tabId);
  }

  get temporary() {
    return this.interceptor.temporary;
  }
  hasTemporaryWork(tabId: number) {
    return this.interceptor.hasTemporaryWork(tabId);
  }

  describeRuntime(tabId: number) {
    return this.interceptor.describeRuntime(tabId);
  }

  inspectRuntime(tabId: number, request: Omit<RequestContext, "pageOrigin">) {
    return this.interceptor.inspectTab(tabId, request);
  }

  async start(tabId: number): Promise<void> {
    await this.enableMocking(tabId);
  }

  async stop(tabId: number): Promise<void> {
    await this.disableMocking(tabId);
  }

  async enableCapture(tabId: number): Promise<void> {
    if (this.captureTabs.has(tabId)) return;
    await this.sessions.ensureAttached(tabId);
    this.captureTabs.add(tabId);
    try {
      await chrome.debugger.sendCommand(
        this.sessions.getDebuggee(tabId),
        "Network.enable",
        DOMAIN_OPTIONS.Network,
      );
      await this.children.enable(tabId, "Network");
    } catch (cause: unknown) {
      this.captureTabs.delete(tabId);
      await this.detachIfUnused(tabId);
      throw cause;
    }
  }

  getCaptureOptions(tabId: number): CaptureOptions {
    return (
      this.captureOptions.get(tabId) ?? {
        preserveLog: false,
        bypassServiceWorker: false,
        disableCache: false,
      }
    );
  }

  async setCaptureOptions(tabId: number, options: CaptureOptions): Promise<void> {
    if (!this.isCaptureEnabled(tabId)) throw new Error("请先开启记录");
    const session = this.sessions.getDebuggee(tabId);
    const previous = this.getCaptureOptions(tabId);
    const ensureCurrent = () => {
      if (!this.isCaptureEnabled(tabId) || this.sessions.getDebuggee(tabId) !== session)
        throw new Error("记录会话已结束");
    };
    // Publish each successful command before updating existing children, so a
    // new target attached during that update always inherits the same policy.
    if (previous.disableCache !== options.disableCache) {
      await chrome.debugger.sendCommand(session, "Network.setCacheDisabled", {
        cacheDisabled: options.disableCache,
      });
      ensureCurrent();
      this.captureOptions.set(tabId, { ...previous, disableCache: options.disableCache });
      await this.children.setCacheDisabled(tabId, options.disableCache);
      ensureCurrent();
    }
    if (previous.bypassServiceWorker !== options.bypassServiceWorker) {
      await chrome.debugger.sendCommand(session, "Network.setBypassServiceWorker", {
        bypass: options.bypassServiceWorker,
      });
      ensureCurrent();
      this.captureOptions.set(tabId, options);
      await this.children.setBypass(tabId, options.bypassServiceWorker);
      ensureCurrent();
    }
    this.captureOptions.set(tabId, options);
  }

  async disableCapture(tabId: number): Promise<void> {
    const options = this.getCaptureOptions(tabId);
    if (this.isCaptureEnabled(tabId) && (options.bypassServiceWorker || options.disableCache)) {
      await this.setCaptureOptions(tabId, {
        preserveLog: false,
        bypassServiceWorker: false,
        disableCache: false,
      });
    }
    this.captureOptions.delete(tabId);
    if (!this.captureTabs.delete(tabId)) return;
    this.capture.beginDocument(tabId);
    if (this.sessions.isAttached(tabId)) {
      await this.children.update(tabId, "Network", false);
      await chrome.debugger
        .sendCommand(this.sessions.getDebuggee(tabId), "Network.disable")
        .catch(() => undefined);
    }
    await this.detachIfUnused(tabId);
  }

  isCaptureEnabled(tabId: number): boolean {
    return this.captureTabs.has(tabId) && this.sessions.isAttached(tabId);
  }

  async enableMocking(tabId: number): Promise<void> {
    if (this.mockTabs.has(tabId)) return;
    await this.sessions.ensureAttached(tabId);
    this.mockTabs.add(tabId);
    try {
      await chrome.debugger.sendCommand(
        this.sessions.getDebuggee(tabId),
        "Fetch.enable",
        DOMAIN_OPTIONS.Fetch,
      );
      await this.children.enable(tabId, "Fetch");
    } catch (cause: unknown) {
      this.mockTabs.delete(tabId);
      await this.detachIfUnused(tabId);
      throw cause;
    }
  }

  async disableMocking(tabId: number): Promise<void> {
    this.temporary.clear(tabId);
    if (!this.mockTabs.delete(tabId)) return;
    await this.interceptor.cancelTab(tabId);
    if (this.sessions.isAttached(tabId)) {
      await this.children.update(tabId, "Fetch", false);
      await chrome.debugger
        .sendCommand(this.sessions.getDebuggee(tabId), "Fetch.disable")
        .catch(() => undefined);
    }
    await this.detachIfUnused(tabId);
  }

  isMockingEnabled(tabId: number): boolean {
    return this.mockTabs.has(tabId) && this.sessions.isAttached(tabId);
  }

  isAttached(tabId: number): boolean {
    return this.sessions.isAttached(tabId);
  }

  beginDocument(tabId: number): void {
    void this.interceptor.cancelTab(tabId);
    this.capture.beginDocument(tabId);
  }

  cancelDetachedRequests(tabId: number): Promise<void> {
    return this.interceptor.cancelTab(tabId, true);
  }

  activity(tabId: number) {
    return this.capture.activity(tabId);
  }

  clearCapture(tabId: number): void {
    this.capture.beginDocument(tabId);
  }

  releaseTab(tabId: number): void {
    this.interceptor.releaseTab(tabId);
    this.capture.releaseTab(tabId);
  }

  async detach(tabId: number, recoverOwned = false): Promise<void> {
    this.captureOptions.delete(tabId);
    this.captureTabs.delete(tabId);
    this.mockTabs.delete(tabId);
    await this.interceptor.cancelTab(tabId, true);
    this.capture.beginDocument(tabId);
    this.children.clear(tabId);
    await this.sessions.detach(tabId, recoverOwned);
  }

  private readonly handleDebuggerEvent = (
    source: chrome.debugger.DebuggerSession,
    method: string,
    params?: object,
  ): void => {
    const tabId = this.sessions.resolveSourceTabId(source);
    if (tabId === null || !this.sessions.isAttached(tabId)) return;
    const session = this.sessions.normalizeSession(tabId, source);
    if (method.startsWith("Target.")) {
      this.children.handle(session, method, params);
      return;
    }
    if (method === "Fetch.requestPaused") {
      void this.interceptor.handlePausedRequest(session, tabId, params).catch((cause: unknown) => {
        console.error("Paused request handling failed", cause);
        void this.detach(tabId);
      });
      return;
    }
    if (this.captureTabs.has(tabId)) {
      const child = session.sessionId ? this.children.child(tabId, session.sessionId) : undefined;
      if (session.sessionId && !child) return;
      const record = () =>
        this.capture.handleEvent(session, tabId, method, params, child?.kind, child?.parent);
      const check = this.options.pageCheck?.(tabId);
      if (!check) record();
      else
        void check.then((same) => {
          if (same && this.isCaptureEnabled(tabId)) record();
        });
    }
  };

  private readonly handleDebuggerDetach = (source: chrome.debugger.Debuggee, reason: string): void => {
    const tabId = this.sessions.forgetDetached(source);
    if (tabId === null) return;
    const previousState: DetachedRuntimeState = {
      captureEnabled: this.captureTabs.has(tabId),
      mockEnabled: this.mockTabs.has(tabId),
    };
    this.captureOptions.delete(tabId);
    this.captureTabs.delete(tabId);
    this.mockTabs.delete(tabId);
    void this.interceptor.cancelTab(tabId, true);
    this.capture.beginDocument(tabId);
    this.children.clear(tabId);
    this.detachedListener?.(tabId, reason, previousState);
  };

  private async detachIfUnused(tabId: number): Promise<void> {
    if (this.captureTabs.has(tabId) || this.mockTabs.has(tabId)) return;
    this.capture.beginDocument(tabId);
    this.children.clear(tabId);
    await this.sessions.detach(tabId);
  }
}
