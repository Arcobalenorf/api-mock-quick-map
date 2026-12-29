import {
  createDedupeKey,
  getDisplayUrl,
  getHeader,
  shouldKeepRequest,
  toHttpMethod,
} from "../shared/network-utils";
import type {
  DiscoveredRequest,
  DiscoveredResponseBody,
  HeaderMap,
  HttpMethod,
  TrackedResourceType,
  NetworkActivity,
  AppliedRule,
} from "../shared/types";
import { StreamMonitor } from "./stream-monitor";
import type { NetworkRequestStore } from "./network-request-store";

const MAX_RESPONSE_BODY_BYTES = 2_000_000;
const REDACTED_REQUEST_HEADERS = new Set(["authorization", "cookie", "proxy-authorization", "x-api-key"]);
const OMITTED_RESPONSE_HEADERS = new Set(["set-cookie", "set-cookie2"]);

interface PendingNetworkRequest {
  session: chrome.debugger.DebuggerSession;
  requestId: string;
  tabId: number;
  method: HttpMethod;
  url: string;
  resourceType: TrackedResourceType;
  transport: DiscoveredRequest["transport"];
  context: DiscoveredRequest["context"];
  parentSessionId?: string;
  cacheSource?: DiscoveredRequest["cacheSource"];
  startedAt: number;
  bytes: number;
  requestHeaders: HeaderMap;
  requestBody: string | null;
  requestBodyOmitted?: boolean;
  responseHeaders: HeaderMap;
  statusCode: number | null;
  contentType: string | null;
  responseSource: "network" | "mock";
  sessionToken: symbol;
}

interface RequestWillBeSentParams {
  requestId: string;
  type: string | null;
  wallTime: number | null;
  request: { method: string; url: string; headers: HeaderMap; postData?: string; hasPostData?: boolean };
}

interface ResponseReceivedParams {
  requestId: string;
  cacheSource?: DiscoveredRequest["cacheSource"];
  response: { status: number; headers: HeaderMap; mimeType: string | null };
}

interface ResponseBodyResult {
  body: string;
  base64Encoded: boolean;
}

interface NetworkCapturePipelineOptions {
  isCaptureEnabled: (tabId: number) => boolean;
  onWarning?: (tabId: number, message: string) => void;
  onStored: (tabId: number, requestCount: number) => void;
}

const AMBIGUOUS_WORKER = "多个 Worker 请求的编号和地址相同，无法确认 Mock 归属，已跳过关联";

export class NetworkCapturePipeline {
  private readonly streams = new StreamMonitor();
  private readonly pending = new Map<string, PendingNetworkRequest>();
  private readonly mockedNetworkRequests = new Map<
    string,
    {
      url?: string;
      workerKey?: string;
      appliedRule?: AppliedRule;
      live?: { body?: string; headers: HeaderMap };
    }
  >();
  // A detached child or a new document can reuse a request ID while the
  // previous body read is still in flight. Tokens belong only to live sessions.
  private readonly sessionTokens = new Map<string, symbol>();

  constructor(
    private readonly store: Pick<NetworkRequestStore, "upsert">,
    private readonly options: NetworkCapturePipelineOptions,
  ) {}

  beginDocument(tabId: number): void {
    this.clearTabData(tabId);
  }

  releaseTab(tabId: number): void {
    this.clearTabData(tabId);
  }

  clearTabData(tabId: number, sessionId?: string): void {
    const prefix = [tabId, ...(sessionId ? [sessionId] : []), ""].join(":");
    this.streams.clear(prefix);
    for (const key of this.sessionTokens.keys()) {
      if (key.startsWith(prefix)) this.sessionTokens.delete(key);
    }
    for (const key of this.pending.keys()) {
      if (key.startsWith(prefix)) this.pending.delete(key);
    }
    for (const [key, marker] of this.mockedNetworkRequests) {
      if (key.startsWith(prefix) || marker.workerKey?.startsWith(prefix))
        this.mockedNetworkRequests.delete(key);
    }
  }

  activity(tabId: number): NetworkActivity[] {
    if (!this.options.isCaptureEnabled(tabId)) return [];
    const snapshots = this.streams.list(tabId);
    for (const [id, request] of this.pending) {
      if (
        request.tabId !== tabId ||
        !shouldKeepRequest(request.resourceType, request.url, request.contentType)
      )
        continue;
      snapshots.push({
        id,
        method: request.method,
        url: request.url.split(/[?#]/, 1)[0]!.slice(0, 2048),
        context: request.context,
        transport: request.contentType?.includes("text/event-stream")
          ? "Fetch SSE"
          : (request.transport ?? "HTTP"),
        startedAt: request.startedAt,
        statusCode: request.statusCode,
        sent: 0,
        received: 0,
        bytes: request.bytes,
      });
    }
    return snapshots
      .sort((a, b) => Number(!!a.endedAt) - Number(!!b.endedAt) || b.startedAt - a.startedAt)
      .slice(0, 250);
  }

  markMocked(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    networkId: string | null,
    url?: string,
    original?: { body: string; headers: { name: string; value: string }[] },
    appliedRule?: AppliedRule,
  ): string | null {
    if (networkId === null || !this.options.isCaptureEnabled(tabId)) return null;
    let key = createRequestKey(source, tabId, networkId);
    // Chrome can pause a dedicated worker's Fetch on its parent session
    // while delivering Network events on the worker session itself.
    if (!this.pending.has(key)) {
      // Stop as soon as the association is ambiguous. Do not guess which
      // worker owns a request when two sessions use the same network ID.
      let candidate: string | undefined;
      for (const [pendingKey, item] of this.pending) {
        if (
          item.context !== "worker" ||
          item.parentSessionId !== source.sessionId ||
          item.tabId !== tabId ||
          item.requestId !== networkId ||
          item.url !== url
        )
          continue;
        if (candidate !== undefined) {
          this.options.onWarning?.(tabId, AMBIGUOUS_WORKER);
          return null;
        }
        candidate = pendingKey;
      }
      key = candidate ?? key;
    }
    const live = original && {
      body: original.body,
      headers: omitSensitiveResponseHeaders(
        Object.fromEntries(original.headers.map(({ name, value }) => [name, value])),
      ),
    };
    this.mockedNetworkRequests.set(key, { url, live, appliedRule });
    if (live) {
      let budget = 8_000_000;
      for (const marker of [...this.mockedNetworkRequests.values()].reverse()) {
        if (!marker.live?.body) continue;
        budget -= marker.live.body.length;
        if (budget < 0) delete marker.live.body;
      }
    }
    if (this.mockedNetworkRequests.size > 4096) {
      this.mockedNetworkRequests.delete(this.mockedNetworkRequests.keys().next().value!);
    }
    return key;
  }

  markFulfilled(requestKey: string | null): void {
    if (requestKey === null) return;
    const pending = this.pending.get(requestKey);
    if (pending !== undefined) pending.responseSource = "mock";
  }

  markFulfillFailed(requestKey: string | null): void {
    if (requestKey === null) return;
    this.mockedNetworkRequests.delete(requestKey);
    const pending = this.pending.get(requestKey);
    if (pending !== undefined) pending.responseSource = "network";
  }

  handleEvent(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    method: string,
    params: object | undefined,
    context: DiscoveredRequest["context"] = "page",
    parentSessionId?: string,
  ): void {
    const streamId = parseRequestId(params);
    if (streamId && params) {
      const key = createRequestKey(source, tabId, streamId);
      if (this.streams.accept(key, method, params, context)) return;
      if (method === "Network.dataReceived") {
        const pending = this.pending.get(key);
        if (pending && "dataLength" in params && typeof params.dataLength === "number")
          pending.bytes += params.dataLength;
        return;
      }
    }
    if (method === "Network.requestServedFromCache") {
      const id = parseRequestId(params);
      const request = id && this.pending.get(createRequestKey(source, tabId, id));
      if (request) request.cacheSource = "memory";
      return;
    }
    if (method === "Network.requestWillBeSent") {
      this.handleRequestWillBeSent(source, tabId, params, context, parentSessionId);
      return;
    }
    if (method === "Network.responseReceived") {
      this.handleResponseReceived(source, tabId, params);
      return;
    }
    if (method === "Network.loadingFinished") {
      const requestId = parseRequestId(params);
      if (requestId !== null) {
        const key = createRequestKey(source, tabId, requestId);
        const request = this.pending.get(key);
        this.pending.delete(key);
        if (request !== undefined) void this.finalizeCompletedRequest(request, key, Date.now());
      }
      return;
    }
    if (method === "Network.loadingFailed") {
      const failed = parseLoadingFailed(params);
      if (failed !== null) {
        const key = createRequestKey(source, tabId, failed.requestId);
        const request = this.pending.get(key);
        this.pending.delete(key);
        if (request !== undefined) {
          // Chrome may signal an aborted body after returning HEAD headers.
          if (
            request.method === "HEAD" &&
            request.statusCode !== null &&
            failed.errorText === "net::ERR_ABORTED"
          ) {
            void this.finalizeCompletedRequest(request, key, Date.now());
            return;
          }
          void this.storeRequest(
            request,
            { available: false, reason: "debugger-body-not-available" },
            failed.errorText,
            key,
            Date.now(),
          );
        }
      }
    }
  }

  private handleRequestWillBeSent(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    params: object | undefined,
    context: DiscoveredRequest["context"],
    parentSessionId?: string,
  ): void {
    const request = parseRequestWillBeSent(params);
    if (request === null) return;
    const method = toHttpMethod(request.request.method);
    const resourceType = toTrackedResourceType(request.type);
    const key = createRequestKey(source, tabId, request.requestId);
    // CDP reuses the same request ID for every hop of a redirect.
    const previous = this.pending.get(key);
    if (previous && params && "redirectResponse" in params) {
      this.handleResponseReceived(source, tabId, {
        requestId: request.requestId,
        response: params.redirectResponse,
      });
      this.pending.delete(key);
      void this.storeRequest(
        previous,
        { available: false, reason: "debugger-body-not-available" },
        null,
        key,
        Date.now(),
      );
    }
    if (method === null || resourceType === null || !/^https?:\/\//i.test(request.request.url)) return;
    if (method === "OPTIONS" && getHeader(request.request.headers, "access-control-request-method") !== null)
      return;
    // Fetch may arrive first. Keep its marker on the parent so a later
    // fulfillment failure can still revoke it, but assign at most one owner.
    if (context === "worker") {
      const parent = createRequestKey({ tabId, sessionId: parentSessionId }, tabId, request.requestId);
      const marker = this.mockedNetworkRequests.get(parent);
      if (marker && marker.url === request.request.url && !this.pending.has(parent)) {
        if (marker.workerKey && marker.workerKey !== key) {
          this.mockedNetworkRequests.delete(parent);
          this.options.onWarning?.(tabId, AMBIGUOUS_WORKER);
        } else {
          marker.workerKey = key;
        }
      }
    }
    this.pending.set(key, {
      session: source,
      requestId: request.requestId,
      tabId,
      method,
      url: request.request.url,
      resourceType,
      transport:
        request.type === "Fetch" || request.type === "XHR" || request.type === "Ping"
          ? request.type
          : "Other",
      context,
      parentSessionId,
      bytes: 0,
      startedAt: request.wallTime === null ? Date.now() : request.wallTime * 1000,
      requestHeaders: redactRequestHeaders(request.request.headers),
      requestBody: request.request.postData ?? null,
      requestBodyOmitted: request.request.hasPostData && request.request.postData === undefined,
      responseHeaders: {},
      statusCode: null,
      contentType: null,
      responseSource: this.mockedNetworkRequests.has(key) ? "mock" : "network",
      sessionToken: this.tokenFor(source, tabId),
    });
  }

  private handleResponseReceived(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    params: object | undefined,
  ): void {
    const response = parseResponseReceived(params);
    if (response === null) return;
    const key = createRequestKey(source, tabId, response.requestId);
    const request = this.pending.get(key);
    if (request === undefined) return;

    request.statusCode = response.response.status;
    request.cacheSource = response.cacheSource ?? request.cacheSource;
    request.responseHeaders = omitSensitiveResponseHeaders(response.response.headers);
    request.contentType = getHeader(request.responseHeaders, "content-type") ?? response.response.mimeType;
    if (this.mockedNetworkRequests.has(key)) request.responseSource = "mock";
  }

  private async finalizeCompletedRequest(
    request: PendingNetworkRequest,
    requestKey: string,
    completedAt: number,
  ): Promise<void> {
    if (!shouldKeepRequest(request.resourceType, request.url, request.contentType)) {
      this.mockedNetworkRequests.delete(requestKey);
      return;
    }
    if (request.method === "HEAD" || [204, 205, 304].includes(request.statusCode ?? 0)) {
      await this.storeRequest(
        request,
        { available: true, value: "", encoding: "utf8" },
        null,
        requestKey,
        completedAt,
      );
      return;
    }
    let responseBody: DiscoveredResponseBody = {
      available: false,
      reason: "debugger-body-not-available",
    };
    try {
      const result: unknown = await chrome.debugger.sendCommand(request.session, "Network.getResponseBody", {
        requestId: request.requestId,
      });
      if (isResponseBodyResult(result)) {
        responseBody = readBody(result, request.contentType);
      }
    } catch {
      // Cached, streamed, redirected, or opaque responses may not expose a body.
    }
    await this.storeRequest(request, responseBody, null, requestKey, completedAt);
  }

  private async storeRequest(
    request: PendingNetworkRequest,
    responseBody: DiscoveredResponseBody,
    error: string | null,
    requestKey: string,
    completedAt: number,
  ): Promise<void> {
    // Clearing a target already removed its markers. A late completion
    // must not delete a new session's entry with the same request key.
    if (!this.isCurrent(request)) return;
    if (!shouldKeepRequest(request.resourceType, request.url, request.contentType)) {
      this.mockedNetworkRequests.delete(requestKey);
      return;
    }
    // If Fetch paused before Network.requestWillBeSent, the marker is still
    // on the owning frame. Check it on completion so a failed fulfillment
    // followed by a real response is correctly reported as LIVE.
    let marker = requestKey;
    if (request.context === "worker" && !this.mockedNetworkRequests.has(marker)) {
      const parent = createRequestKey(
        { tabId: request.tabId, sessionId: request.parentSessionId },
        request.tabId,
        request.requestId,
      );
      const claim = this.mockedNetworkRequests.get(parent);
      if (!this.pending.has(parent) && claim?.workerKey === requestKey && claim.url === request.url)
        marker = parent;
    }
    const responseSource = this.mockedNetworkRequests.has(marker) ? "mock" : request.responseSource;
    const responseSnapshot = {
      networkRequestId: request.requestId,
      statusCode: request.statusCode,
      contentType: request.contentType,
      responseHeaders: request.responseHeaders,
      responseBody,
      completedAt,
      error,
    };
    const live = this.mockedNetworkRequests.get(marker)?.live;
    const operationName = getOperationName(request.requestBody);
    const discovered: DiscoveredRequest = {
      id: crypto.randomUUID(),
      networkRequestId: request.requestId,
      dedupeKey: createDedupeKey(request.method, request.url) + (operationName ? "#" + operationName : ""),
      operationName,
      transport: request.transport,
      context: request.context,
      cacheSource: request.cacheSource,
      tabId: request.tabId,
      method: request.method,
      url: request.url,
      displayUrl: getDisplayUrl(request.url),
      statusCode: request.statusCode,
      contentType: request.contentType,
      requestHeaders: request.requestHeaders,
      requestBody: request.requestBody,
      requestBodyOmitted: request.requestBodyOmitted,
      responseHeaders: request.responseHeaders,
      responseBody,
      responseSource,
      patched: !!live,
      appliedRule: this.mockedNetworkRequests.get(marker)?.appliedRule,
      lastLiveResponse:
        responseSource === "network"
          ? responseSnapshot
          : live
            ? {
                ...responseSnapshot,
                responseHeaders: live.headers,
                responseBody:
                  live.body === undefined
                    ? { available: false, reason: "response-body-too-large" }
                    : { available: true, value: live.body, encoding: "utf8" },
              }
            : null,
      lastMockResponse: responseSource === "mock" ? responseSnapshot : null,
      resourceType: request.resourceType,
      startedAt: request.startedAt,
      completedAt,
      lastSeenAt: completedAt,
      occurrenceCount: 1,
      error,
    };
    this.mockedNetworkRequests.delete(marker);

    try {
      const requests = await this.store.upsert(discovered);
      if (this.isCurrent(request)) {
        this.options.onStored(request.tabId, requests.length);
      }
    } catch (cause: unknown) {
      if (this.isCurrent(request))
        this.options.onWarning?.(request.tabId, "请求记录写入失败，请清空旧记录后重试");
      console.error("Failed to store discovered request", cause);
    }
  }

  private tokenFor(source: chrome.debugger.DebuggerSession, tabId: number): symbol {
    const session = createRequestKey(source, tabId, "");
    const current = this.sessionTokens.get(session);
    if (current) return current;
    const token = Symbol();
    this.sessionTokens.set(session, token);
    return token;
  }

  private isCurrent(request: PendingNetworkRequest): boolean {
    const key = createRequestKey(request.session, request.tabId, "");
    return (
      this.options.isCaptureEnabled(request.tabId) && this.sessionTokens.get(key) === request.sessionToken
    );
  }
}

export function createRequestKey(
  source: chrome.debugger.DebuggerSession,
  tabId: number,
  requestId: string,
): string {
  return `${tabId}:${source.sessionId ?? "root"}:${requestId}`;
}

function parseRequestWillBeSent(params: object | undefined): RequestWillBeSentParams | null {
  if (typeof params !== "object" || params === null) return null;
  const candidate = params as {
    requestId?: unknown;
    type?: unknown;
    wallTime?: unknown;
    request?: {
      method?: unknown;
      url?: unknown;
      headers?: unknown;
      postData?: unknown;
      hasPostData?: unknown;
    };
  };
  if (
    typeof candidate.requestId !== "string" ||
    typeof candidate.request?.method !== "string" ||
    typeof candidate.request.url !== "string"
  )
    return null;
  return {
    requestId: candidate.requestId,
    type: typeof candidate.type === "string" ? candidate.type : null,
    wallTime: typeof candidate.wallTime === "number" ? candidate.wallTime : null,
    request: {
      method: candidate.request.method,
      url: candidate.request.url,
      headers: toHeaderMap(candidate.request.headers),
      hasPostData: candidate.request.hasPostData === true || typeof candidate.request.postData === "string",
      postData:
        typeof candidate.request.postData === "string" && candidate.request.postData.length <= 1_000_000
          ? candidate.request.postData
          : undefined,
    },
  };
}

function parseResponseReceived(params: object | undefined): ResponseReceivedParams | null {
  if (typeof params !== "object" || params === null) return null;
  const candidate = params as {
    requestId?: unknown;
    response?: {
      fromDiskCache?: boolean;
      fromServiceWorker?: boolean;
      status?: unknown;
      headers?: unknown;
      mimeType?: unknown;
    };
  };
  if (typeof candidate.requestId !== "string" || typeof candidate.response?.status !== "number") {
    return null;
  }
  return {
    requestId: candidate.requestId,
    cacheSource: candidate.response.fromServiceWorker
      ? "service-worker"
      : candidate.response.fromDiskCache
        ? "disk"
        : undefined,
    response: {
      status: candidate.response.status,
      headers: toHeaderMap(candidate.response.headers),
      mimeType: typeof candidate.response.mimeType === "string" ? candidate.response.mimeType : null,
    },
  };
}

function parseRequestId(params: object | undefined): string | null {
  if (typeof params !== "object" || params === null) return null;
  const candidate = params as { requestId?: unknown };
  return typeof candidate.requestId === "string" ? candidate.requestId : null;
}

function parseLoadingFailed(params: object | undefined): { requestId: string; errorText: string } | null {
  const requestId = parseRequestId(params);
  if (requestId === null) return null;
  const candidate = params as { errorText?: unknown };
  return {
    requestId,
    errorText: typeof candidate.errorText === "string" ? candidate.errorText : "Network request failed",
  };
}

function isResponseBodyResult(value: unknown): value is ResponseBodyResult {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { body?: unknown; base64Encoded?: unknown };
  return typeof candidate.body === "string" && typeof candidate.base64Encoded === "boolean";
}

function toHeaderMap(value: unknown): HeaderMap {
  if (typeof value !== "object" || value === null) return {};
  const entries: [string, string][] = [];
  for (const [name, headerValue] of Object.entries(value)) {
    if (
      typeof headerValue === "string" ||
      typeof headerValue === "number" ||
      typeof headerValue === "boolean"
    )
      entries.push([name, String(headerValue)]);
  }
  return Object.fromEntries(entries);
}

function redactRequestHeaders(headers: HeaderMap): HeaderMap {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      REDACTED_REQUEST_HEADERS.has(name.toLowerCase()) ? "[redacted]" : value,
    ]),
  );
}

function omitSensitiveResponseHeaders(headers: HeaderMap): HeaderMap {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !OMITTED_RESPONSE_HEADERS.has(name.toLowerCase())),
  );
}

function toTrackedResourceType(type: string | null): TrackedResourceType | null {
  if (type === "Fetch" || type === "XHR" || type === "Ping") return "xmlhttprequest";
  return type === "Other" || type === null ? "other" : null;
}

function getOperationName(body: string | null): string | undefined {
  if (!body?.includes("operationName")) return;
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      parsed &&
      typeof parsed === "object" &&
      "operationName" in parsed &&
      typeof parsed.operationName === "string" &&
      /^[_A-Za-z][_0-9A-Za-z]{0,255}$/.test(parsed.operationName)
    ) {
      return parsed.operationName;
    }
  } catch {
    /* Non-JSON requests stay grouped by URL. */
  }
  return undefined;
}

function readBody(result: ResponseBodyResult, contentType: string | null): DiscoveredResponseBody {
  let value = result.body;
  if (result.base64Encoded) {
    if (
      !/^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml|javascript|x-www-form-urlencoded)(?:\s*;|$))/i.test(
        contentType ?? "",
      )
    ) {
      return { available: false, reason: "binary-response-unsupported" };
    }
    if (value.length > Math.ceil(MAX_RESPONSE_BODY_BYTES / 3) * 4) {
      return { available: false, reason: "response-body-too-large" };
    }
    try {
      const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
      const charset = /charset\s*=\s*["']?([\w.-]+)/i.exec(contentType ?? "")?.[1];
      value = new TextDecoder(charset, { fatal: true }).decode(bytes);
    } catch {
      return { available: false, reason: "binary-response-unsupported" };
    }
  }
  return new TextEncoder().encode(value).byteLength > MAX_RESPONSE_BODY_BYTES
    ? { available: false, reason: "response-body-too-large" }
    : { available: true, value, encoding: "utf8" };
}
