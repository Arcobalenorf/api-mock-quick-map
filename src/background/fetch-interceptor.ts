import { createFulfillResponse, type FulfillHeader } from "../interception/mock-response";
import { renderDynamicJson } from "../domain/dynamic-json";
import { patchResponse, validateLiveResponse, type PausedResponse } from "../interception/live-response";
import { RuleSnapshot, type ExecutionPlan } from "../domain/execution-plan";
import type { RequestContext } from "../domain/rule-matcher";
import type { RuntimeInspection } from "../domain/runtime-inspection";
import { toHttpMethod } from "../shared/network-utils";
import type { MockRule } from "../shared/types";
import { TemporaryRules } from "./temporary-rules";
import type { NetworkCapturePipeline } from "./network-capture-pipeline";

interface RequestPausedParams {
  requestId: string;
  networkId: string | null;
  request: { method: string; url: string; headers: Record<string, string>; postData?: string };
}

interface FetchInterceptorOptions {
  isMockingEnabled: (tabId: number) => boolean;
  pageCheck?: (tabId: number) => Promise<boolean> | undefined;
  getPageOrigin?: (tabId: number) => string | null;
  onTemporaryChanged?: (tabId: number) => void;
  onFatal?: (tabId: number) => void;
  onHit: (tabId: number, ruleId: string, revision: number, variantId: string) => void;
  onFailure: (tabId: number, ruleId: string, error: string) => void;
}

type ResponsePlan = Extract<ExecutionPlan, { kind: "respond" }>;
interface LivePlan {
  tabId: number;
  sessionId?: string;
  plan: ResponsePlan;
  strict: boolean;
  expiry: ReturnType<typeof setTimeout>;
}

interface PendingRequest {
  sessionId?: string;
  tabId: number;
  generation: number;
  temporary?: boolean;
  abort: AbortController;
  detached: boolean;
  done: Promise<void>;
}

export class FetchInterceptor {
  readonly temporary = new TemporaryRules((tabId) => this.options.onTemporaryChanged?.(tabId));

  hasTemporaryWork(tabId: number): boolean {
    return (
      this.temporary.describe(tabId).length > 0 ||
      [...this.pending.values()].some((item) => item.tabId === tabId && item.temporary) ||
      [...this.livePlans.values()].some(
        (item) => item.tabId === tabId && item.plan.rule.id.startsWith("temporary-"),
      )
    );
  }

  private snapshot = new RuleSnapshot([]);
  private snapshotRevision = -1;
  private readonly tabSnapshots = new Map<number, { snapshot: RuleSnapshot; strict: boolean; id: string }>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly livePlans = new Map<string, LivePlan>();
  private readonly generations = new Map<number, number>();

  installTab(tabId: number, rules: readonly MockRule[], strict = false): void {
    this.tabSnapshots.set(tabId, { snapshot: new RuleSnapshot(rules), strict, id: crypto.randomUUID() });
  }

  private runtimeId(tabId: number, temporary: { id: string }[]) {
    const base = this.tabSnapshots.get(tabId)?.id ?? null;
    return temporary.length ? [base, ...temporary.map((rule) => rule.id)].join(":") : base;
  }

  describeRuntime(tabId: number) {
    const session = this.tabSnapshots.get(tabId);
    const temporary = this.temporary.describe(tabId);
    return {
      temporary,
      snapshotId: this.runtimeId(tabId, temporary),
      strict: session?.strict ?? false,
      loadedRuleNames: (session?.snapshot ?? this.snapshot).names(),
    };
  }

  inspectTab(tabId: number, request: Omit<RequestContext, "pageOrigin">): RuntimeInspection {
    const connected = this.options.isMockingEnabled(tabId);
    const session = this.tabSnapshots.get(tabId);
    const pageOrigin = this.options.getPageOrigin?.(tabId) ?? null;
    const context = { ...request, pageOrigin };
    const temporary = connected ? this.temporary.inspect(tabId, context) : [];
    const active = temporary.find((rule) => rule.explanation.matched);
    const rules = connected ? [...temporary, ...(session?.snapshot ?? this.snapshot).inspect(context)] : [];
    if (active)
      for (const rule of rules)
        if (rule !== active && rule.explanation.matched) Object.assign(rule, { shadowed: true });
    return {
      connected,
      snapshotId: connected ? this.runtimeId(tabId, temporary) : null,
      pageOrigin,
      strict: session?.strict ?? false,
      checkedAt: Date.now(),
      rules,
    };
  }

  describeTab(tabId: number): Record<string, { revision: number; variantId: string }> {
    return (this.tabSnapshots.get(tabId)?.snapshot ?? this.snapshot).describe();
  }

  async cancelTab(tabId: number, detached = false): Promise<void> {
    for (const [key, live] of this.livePlans) if (live.tabId === tabId) this.takeLive(key);
    if (detached) this.temporary.clear(tabId);
    if (detached) this.generations.set(tabId, (this.generations.get(tabId) ?? 0) + 1);
    const entries = [...this.pending.values()].filter((item) => item.tabId === tabId);
    for (const entry of entries) {
      entry.detached ||= detached;
      entry.abort.abort();
    }
    await Promise.allSettled(entries.map((entry) => entry.done));
  }

  releaseSession(tabId: number, sessionId: string): void {
    for (const [key, live] of this.livePlans)
      if (live.tabId === tabId && live.sessionId === sessionId) this.takeLive(key);
    for (const entry of this.pending.values()) {
      if (entry.tabId !== tabId || entry.sessionId !== sessionId) continue;
      entry.detached = true;
      entry.abort.abort();
    }
  }

  releaseTab(tabId: number): void {
    this.tabSnapshots.delete(tabId);
    void this.cancelTab(tabId, true);
  }

  constructor(
    private readonly capture: Pick<
      NetworkCapturePipeline,
      "markMocked" | "markFulfilled" | "markFulfillFailed"
    >,
    private readonly options: FetchInterceptorOptions,
  ) {}

  synchronizeRules(rules: readonly MockRule[], revision = this.snapshotRevision + 1): void {
    if (revision < this.snapshotRevision) return;
    this.snapshot = new RuleSnapshot(rules);
    this.snapshotRevision = revision;
  }

  async handlePausedRequest(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    params: object | undefined,
  ): Promise<void> {
    const requestId = parsePausedRequestId(params);
    if (requestId === null) return;
    const generation = this.generations.get(tabId) ?? 0;
    const liveKey = `${tabId}:${generation}:${source.sessionId ?? "root"}:${requestId}`;
    const responding = !!params && ("responseStatusCode" in params || "responseErrorReason" in params);
    const key = liveKey + (responding ? ":response" : ":request");
    if (this.pending.has(key)) return;
    const entry: PendingRequest = {
      sessionId: source.sessionId,
      tabId,
      generation,
      abort: new AbortController(),
      detached: false,
      done: Promise.resolve(),
    };
    this.pending.set(key, entry);
    entry.done = this.executePausedRequest(source, tabId, params, entry, liveKey, responding).finally(() => {
      this.pending.delete(key);
      if (entry.temporary) this.options.onTemporaryChanged?.(tabId);
    });
    await entry.done;
  }

  private async executePausedRequest(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    params: object | undefined,
    entry: PendingRequest,
    liveKey: string,
    responding: boolean,
  ): Promise<void> {
    const requestId = parsePausedRequestId(params);
    const paused = parseRequestPaused(params);
    if (paused === null) {
      if (requestId !== null) await this.continueRequest(source, requestId, entry);
      return;
    }
    const check = this.options.pageCheck?.(tabId);
    const samePage = !check || (await check);
    if (!this.isSessionCurrent(entry)) return;
    if (!samePage || entry.abort.signal.aborted || !this.options.isMockingEnabled(tabId)) {
      await this.continueRequest(source, paused.requestId, entry);
      return;
    }
    if (responding) {
      const live = this.takeLive(liveKey);
      if (!live) return this.continueRequest(source, paused.requestId, entry);
      entry.temporary = live.plan.rule.id.startsWith("temporary-");
      return this.finishLive(source, paused, params as PausedResponse, entry, live);
    }
    if (
      paused.request.method.toUpperCase() === "OPTIONS" &&
      getRequestHeader(paused.request.headers, "access-control-request-method") !== null
    ) {
      await this.handlePreflight(source, tabId, paused, entry);
      return;
    }

    const method = toHttpMethod(paused.request.method);
    const session = this.tabSnapshots.get(tabId);
    const context =
      method === null
        ? null
        : {
            method,
            url: paused.request.url,
            pageOrigin: this.options.getPageOrigin?.(tabId) ?? null,
            headers: paused.request.headers,
            body: paused.request.postData,
          };
    const override = context && this.temporary.take(tabId, context);
    entry.temporary = !!override;
    const plan = override ?? (context && (session?.snapshot ?? this.snapshot).plan(context));
    if (plan === null || plan.kind !== "respond") {
      await this.continueRequest(source, paused.requestId, entry);
      return;
    }
    const rule = plan.rule;

    await waitDelay(rule.response.delayMs ?? 0, entry.abort.signal);
    if (entry.abort.signal.aborted || !this.options.isMockingEnabled(tabId)) {
      if (this.isSessionCurrent(entry)) await this.continueRequest(source, paused.requestId, entry);
      return;
    }

    if (rule.response.edits) {
      try {
        if (this.livePlans.size >= 512) throw new Error("局部修改并发数已达上限");
        const expiry = setTimeout(() => this.takeLive(liveKey), 120_000);
        this.livePlans.set(liveKey, {
          tabId,
          sessionId: source.sessionId,
          plan,
          strict: !!session?.strict,
          expiry,
        });
        await this.command(
          source,
          tabId,
          "Fetch.continueRequest",
          { requestId: paused.requestId, interceptResponse: true },
          entry,
        );
      } catch (cause) {
        this.takeLive(liveKey);
        await this.liveFailure(source, paused, entry, plan, !!session?.strict, cause);
      }
      return;
    }

    const networkKey = this.capture.markMocked(
      source,
      tabId,
      paused.networkId,
      paused.request.url,
      undefined,
      describeHit(plan, entry),
    );
    try {
      if (rule.response.failure != null) {
        await this.command(
          source,
          tabId,
          "Fetch.failRequest",
          { requestId: paused.requestId, errorReason: rule.response.failure },
          entry,
        );
        if (this.isSessionCurrent(entry)) this.capture.markFulfilled(networkKey);
        if (this.isSessionCurrent(entry) && !entry.abort.signal.aborted)
          this.options.onHit(tabId, rule.id, plan.ruleRevision, plan.variantId);
        return;
      }
      const response = createFulfillResponse(
        rule.response.dynamic
          ? {
              ...rule,
              response: {
                ...rule.response,
                body: renderDynamicJson(rule.response.body, {
                  url: paused.request.url,
                  body: paused.request.postData,
                  count: plan.count,
                  now: Date.now(),
                  uuid: () => crypto.randomUUID(),
                }),
              },
            }
          : rule,
      );
      const responseHeaders = addCorsHeaders(response.responseHeaders, paused.request.headers);
      await this.command(
        source,
        tabId,
        "Fetch.fulfillRequest",
        {
          requestId: paused.requestId,
          responseCode: response.responseCode,
          responsePhrase: response.responsePhrase,
          responseHeaders,
          body: response.body,
        },
        entry,
      );
      if (this.isSessionCurrent(entry)) this.capture.markFulfilled(networkKey);
      if (this.isSessionCurrent(entry) && !entry.abort.signal.aborted)
        this.options.onHit(tabId, rule.id, plan.ruleRevision, plan.variantId);
    } catch (cause: unknown) {
      if (!this.isSessionCurrent(entry) || entry.abort.signal.aborted) return;
      this.capture.markFulfillFailed(networkKey);
      console.error("Failed to fulfill mock request", cause);
      this.options.onFailure(
        tabId,
        rule.id,
        cause instanceof Error ? cause.message : "Mock response fulfillment failed",
      );
      if (cause instanceof CommandTimeoutError || entry.detached) return;
      if (session?.strict || rule.response.dynamic) {
        await this.command(
          source,
          tabId,
          "Fetch.failRequest",
          { requestId: paused.requestId, errorReason: "Failed" },
          entry,
        ).catch(() => this.failCurrent(entry));
      } else {
        await this.continueRequest(source, paused.requestId, entry);
      }
    }
  }

  private takeLive(key: string): LivePlan | undefined {
    const live = this.livePlans.get(key);
    if (live) {
      clearTimeout(live.expiry);
      this.livePlans.delete(key);
      if (live.plan.rule.id.startsWith("temporary-")) this.options.onTemporaryChanged?.(live.tabId);
    }
    return live;
  }

  private async finishLive(
    source: chrome.debugger.DebuggerSession,
    paused: RequestPausedParams,
    meta: PausedResponse,
    entry: PendingRequest,
    { tabId, plan, strict }: LivePlan,
  ) {
    const requestId = paused.requestId;
    let marker: string | null = null;
    try {
      validateLiveResponse(meta);
      const result = await this.command(source, tabId, "Fetch.getResponseBody", { requestId }, entry);
      if (entry.abort.signal.aborted || !this.options.isMockingEnabled(tabId)) {
        if (this.isSessionCurrent(entry)) await this.continueRequest(source, requestId, entry);
        return;
      }
      const { original, response } = patchResponse(meta, result, plan.rule.response.edits!);
      marker = this.capture.markMocked(
        source,
        tabId,
        paused.networkId,
        paused.request.url,
        {
          body: original,
          headers: meta.responseHeaders ?? [],
        },
        describeHit(plan, entry),
      );
      await this.command(source, tabId, "Fetch.fulfillRequest", { requestId, ...response }, entry);
      if (!this.isSessionCurrent(entry)) return;
      this.capture.markFulfilled(marker);
      if (!entry.abort.signal.aborted)
        this.options.onHit(tabId, plan.rule.id, plan.ruleRevision, plan.variantId);
    } catch (cause) {
      if (this.isSessionCurrent(entry)) this.capture.markFulfillFailed(marker);
      await this.liveFailure(source, paused, entry, plan, strict, cause);
    }
  }

  private async liveFailure(
    source: chrome.debugger.DebuggerSession,
    paused: RequestPausedParams,
    entry: PendingRequest,
    plan: ResponsePlan,
    strict: boolean,
    cause: unknown,
  ) {
    if (!this.isSessionCurrent(entry) || cause instanceof CommandTimeoutError) return;
    if (!entry.abort.signal.aborted) {
      this.options.onFailure(
        entry.tabId,
        plan.rule.id,
        "局部修改失败，" +
          (strict ? "已阻止响应" : "已放行") +
          " · " +
          (cause instanceof Error ? cause.message : "读取响应失败"),
      );
      if (strict) {
        await this.command(
          source,
          entry.tabId,
          "Fetch.failRequest",
          { requestId: paused.requestId, errorReason: "Failed" },
          entry,
        ).catch(() => this.failCurrent(entry));
        return;
      }
    }
    // This resumes the paused response without issuing a second HTTP request.
    await this.continueRequest(source, paused.requestId, entry);
  }

  private async handlePreflight(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    paused: RequestPausedParams,
    entry: PendingRequest,
  ): Promise<void> {
    const requestedMethod = getRequestHeader(paused.request.headers, "access-control-request-method");
    if (requestedMethod === null) {
      await this.continueRequest(source, paused.requestId, entry);
      return;
    }
    const session = this.tabSnapshots.get(tabId);
    const context = {
      method: requestedMethod,
      url: paused.request.url,
      pageOrigin: this.options.getPageOrigin?.(tabId) ?? null,
    };
    const override = this.temporary.preflight(tabId, context);
    const base = (session?.snapshot ?? this.snapshot).preflightDecision(context);
    // Preflights do not carry the eventual body or header values. A live edit
    // may win even when a higher priority replacement matches the same URL.
    const allowed = override !== "network" && base !== "network" && (override === "mock" || base === "mock");
    if (!allowed) {
      await this.continueRequest(source, paused.requestId, entry);
      return;
    }

    const origin = getRequestHeader(paused.request.headers, "origin");
    const requestedHeaders = getRequestHeader(paused.request.headers, "access-control-request-headers");
    const responseHeaders: FulfillHeader[] = [
      { name: "Access-Control-Allow-Methods", value: requestedMethod },
      { name: "Access-Control-Max-Age", value: "0" },
    ];
    if (origin !== null) {
      responseHeaders.push(
        { name: "Access-Control-Allow-Origin", value: origin },
        { name: "Access-Control-Allow-Credentials", value: "true" },
        { name: "Vary", value: "Origin" },
      );
    }
    if (requestedHeaders !== null) {
      responseHeaders.push({ name: "Access-Control-Allow-Headers", value: requestedHeaders });
    }

    try {
      await this.command(
        source,
        tabId,
        "Fetch.fulfillRequest",
        {
          requestId: paused.requestId,
          responseCode: 204,
          responseHeaders,
          body: "",
        },
        entry,
      );
    } catch (cause: unknown) {
      if (cause instanceof CommandTimeoutError || !this.isSessionCurrent(entry) || entry.abort.signal.aborted)
        return;
      if (session?.strict) {
        await this.command(
          source,
          tabId,
          "Fetch.failRequest",
          { requestId: paused.requestId, errorReason: "Failed" },
          entry,
        ).catch(() => this.failCurrent(entry));
      } else {
        await this.continueRequest(source, paused.requestId, entry);
      }
    }
  }

  private async continueRequest(
    source: chrome.debugger.DebuggerSession,
    requestId: string,
    entry: PendingRequest,
  ): Promise<void> {
    await this.command(source, source.tabId!, "Fetch.continueRequest", { requestId }, entry).catch(
      (cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        // Navigation and Fetch.disable can retire a request before its queued
        // continue command arrives. Chrome has already released these requests.
        if (
          !this.options.isMockingEnabled(source.tabId!) ||
          /invalid.*(interception|request).*id|fetch domain is not enabled/i.test(message)
        )
          return;
        this.failCurrent(entry);
      },
    );
  }

  private async command(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    method: string,
    params: Record<string, unknown>,
    entry: PendingRequest,
  ): Promise<unknown> {
    if (
      entry.tabId !== tabId ||
      !this.isSessionCurrent(entry) ||
      (entry.abort.signal.aborted && method !== "Fetch.continueRequest")
    )
      throw new RequestCancelledError();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        chrome.debugger.sendCommand(source, method, params),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            this.failCurrent(entry);
            reject(new CommandTimeoutError("Chrome 未确认请求处理结果，已停止会话"));
          }, 5000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private isSessionCurrent(entry: PendingRequest): boolean {
    return !entry.detached && entry.generation === (this.generations.get(entry.tabId) ?? 0);
  }

  private failCurrent(entry: PendingRequest): void {
    if (this.isSessionCurrent(entry) && !entry.abort.signal.aborted) this.options.onFatal?.(entry.tabId);
  }
}

function describeHit(plan: ResponsePlan, entry: PendingRequest) {
  return {
    id: plan.rule.id,
    name: plan.rule.name.slice(0, 180),
    revision: plan.ruleRevision,
    variant: plan.rule.variants?.find((item) => item.id === plan.variantId)?.name.slice(0, 80) ?? "默认响应",
    temporary: !!entry.temporary,
    changes: plan.rule.response.edits?.length ?? 0,
  };
}

class CommandTimeoutError extends Error {}
class RequestCancelledError extends Error {}

function waitDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms === 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function parseRequestPaused(params: object | undefined): RequestPausedParams | null {
  if (typeof params !== "object" || params === null) return null;
  const candidate = params as {
    requestId?: unknown;
    networkId?: unknown;
    request?: { method?: unknown; url?: unknown; headers?: unknown; postData?: unknown };
  };
  if (
    typeof candidate.requestId !== "string" ||
    typeof candidate.request?.method !== "string" ||
    typeof candidate.request.url !== "string" ||
    !isStringRecord(candidate.request.headers)
  )
    return null;
  return {
    requestId: candidate.requestId,
    networkId: typeof candidate.networkId === "string" ? candidate.networkId : null,
    request: {
      method: candidate.request.method,
      url: candidate.request.url,
      headers: candidate.request.headers,
      postData: typeof candidate.request.postData === "string" ? candidate.request.postData : undefined,
    },
  };
}

function parsePausedRequestId(params: object | undefined): string | null {
  if (typeof params !== "object" || params === null) return null;
  const candidate = params as { requestId?: unknown };
  return typeof candidate.requestId === "string" ? candidate.requestId : null;
}

function addCorsHeaders(headers: FulfillHeader[], requestHeaders: Record<string, string>): FulfillHeader[] {
  const origin = getRequestHeader(requestHeaders, "origin");
  if (origin === null || hasHeader(headers, "access-control-allow-origin")) return headers;
  return [
    ...headers,
    { name: "Access-Control-Allow-Origin", value: origin },
    { name: "Access-Control-Allow-Credentials", value: "true" },
    { name: "Vary", value: "Origin" },
  ];
}

function getRequestHeader(headers: Record<string, string>, target: string): string | null {
  const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === target.toLowerCase());
  return entry?.[1] ?? null;
}

function hasHeader(headers: FulfillHeader[], target: string): boolean {
  return headers.some((header) => header.name.toLowerCase() === target.toLowerCase());
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}
