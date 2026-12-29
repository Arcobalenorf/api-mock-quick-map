import {
  HTTP_METHODS,
  type DiscoveredRequest,
  type DiscoveredResponseBody,
  type DiscoveredResponseSnapshot,
} from "../shared/types";
import { isHeaderMap, isNullableNumber, isNullableString } from "../shared/value-guards";
import {
  measureSerializedBytes,
  REQUEST_SESSION_BUDGET_BYTES,
  REQUEST_TAB_BUDGET_BYTES,
} from "../shared/storage-budgets";

const LEGACY_SESSION_KEY = "discoveredRequestState";
const TAB_KEY_PREFIX = "discoveredRequestStateV3:";
const INDEX_KEY = "discoveredRequestIndexV3";
const MAX_REQUESTS_PER_TAB = 150;
const MAX_BYTES_PER_TAB = REQUEST_TAB_BUDGET_BYTES;
const MAX_TOTAL_BYTES = REQUEST_SESSION_BUDGET_BYTES;

interface LegacyStoredNetworkState {
  schemaVersion: 2;
  requests: DiscoveredRequest[];
}

type StoredRequestV3 = Omit<
  DiscoveredRequest,
  | "networkRequestId"
  | "statusCode"
  | "contentType"
  | "responseHeaders"
  | "responseBody"
  | "completedAt"
  | "error"
  | "lastLiveResponse"
  | "lastMockResponse"
> & {
  lastLiveResponse: DiscoveredResponseSnapshot | null;
  lastMockResponse: DiscoveredResponseSnapshot | null;
};

interface StoredTabStateV3 {
  schemaVersion: 3;
  tabId: number;
  requests: StoredRequestV3[];
}

interface StoredTabIndexV3 {
  schemaVersion: 3;
  tabs: Record<string, { bytes: number; lastSeenAt: number }>;
}

export class NetworkRequestStore {
  // Keep independent calls in memory only. A recording debugger keeps the
  // service worker awake. Never duplicate private responses in local storage.
  private history: { request: StoredRequestV3; bytes: number }[] = [];

  historyForTab(tabId: number): DiscoveredRequest[] {
    return this.history
      .filter((row) => row.request.tabId === tabId)
      .map((row) => hydrateRequest(row.request))
      .filter(isPresent)
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  private recordCall(request: DiscoveredRequest) {
    const full = compactRequest(request);
    let bytes = measureSerializedBytes(full);
    if (bytes > 8 * 1024 * 1024) return;
    this.history.unshift({ request: full, bytes });
    let count = 0;
    let tabBytes = 0;
    bytes = 0;
    this.history = this.history
      .filter((item) => {
        if (item.request.tabId === request.tabId) {
          if (++count > 250 || (tabBytes += item.bytes) > 8 * 1024 * 1024) return false;
        }
        return (bytes += item.bytes) <= 24 * 1024 * 1024;
      })
      .slice(0, 1500);
  }

  private readonly batches = new Map<
    number,
    { items: DiscoveredRequest[]; result: Promise<DiscoveredRequest[]> }
  >();
  private writeQueue = Promise.resolve();

  async listForTab(tabId: number): Promise<DiscoveredRequest[]> {
    return (await readTabRequests(tabId)).sort((left, right) => right.lastSeenAt - left.lastSeenAt);
  }

  async upsert(request: DiscoveredRequest): Promise<DiscoveredRequest[]> {
    const tabId = request.tabId;
    this.recordCall(request);
    const queued = this.batches.get(tabId);
    if (queued) {
      queued.items.push(request);
      return queued.result;
    }
    const items = [request];
    const result = this.mutateTab(tabId, (requests) => {
      if (this.batches.get(tabId)?.items === items) this.batches.delete(tabId);
      return items.reduce(mergeRequest, requests);
    }).finally(() => {
      if (this.batches.get(tabId)?.items === items) this.batches.delete(tabId);
    });
    this.batches.set(tabId, { items, result });
    return result;
  }

  async clearTab(tabId: number): Promise<void> {
    this.history = this.history.filter((row) => row.request.tabId !== tabId);
    this.batches.delete(tabId);
    const operation = this.writeQueue.then(async () => {
      await Promise.all([removeTabState(tabId), removeLegacyTabRequests(tabId)]);
    });
    this.writeQueue = operation.catch(() => undefined);
    await operation;
  }

  private async mutateTab(
    tabId: number,
    transform: (requests: DiscoveredRequest[]) => DiscoveredRequest[],
  ): Promise<DiscoveredRequest[]> {
    let persisted: DiscoveredRequest[] = [];
    const operation = this.writeQueue.then(async () => {
      const transformed = transform(await readTabRequests(tabId));
      const state = pruneToBudget(tabId, transformed);
      await writeTabState(state);
      await removeLegacyTabRequests(tabId);
      persisted = state.requests.map(hydrateRequest).filter(isPresent);
    });
    this.writeQueue = operation.catch(() => undefined);
    await operation;
    return persisted;
  }
}

function mergeRequest(requests: DiscoveredRequest[], request: DiscoveredRequest): DiscoveredRequest[] {
  const existing = requests.find((candidate) => candidate.dedupeKey === request.dedupeKey);
  const newest = existing === undefined || request.lastSeenAt >= existing.lastSeenAt ? request : existing;
  const merged =
    existing === undefined
      ? request
      : {
          ...newest,
          id: existing.id,
          occurrenceCount: existing.occurrenceCount + 1,
          lastLiveResponse: newestSnapshot(existing.lastLiveResponse, request.lastLiveResponse),
          lastMockResponse: newestSnapshot(existing.lastMockResponse, request.lastMockResponse),
        };
  merged.recentOccurrences = [
    {
      requestId: request.networkRequestId,
      startedAt: request.startedAt,
      completedAt: request.completedAt,
      statusCode: request.statusCode,
      source: request.responseSource,
      error: request.error,
    },
    ...(existing?.recentOccurrences ?? []).filter((item) => item.requestId !== request.networkRequestId),
  ]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 10);
  return [merged, ...requests.filter((candidate) => candidate.dedupeKey !== request.dedupeKey)]
    .sort((left, right) => right.lastSeenAt - left.lastSeenAt)
    .slice(0, MAX_REQUESTS_PER_TAB);
}

async function readTabRequests(tabId: number): Promise<DiscoveredRequest[]> {
  const tabKey = getTabKey(tabId);
  const current = await chrome.storage.session.get(tabKey);
  const parsed = parseStoredTabState(current[tabKey], tabId);
  if (parsed !== null) return parsed.requests.map(hydrateRequest).filter(isPresent);

  const legacy = await chrome.storage.session.get(LEGACY_SESSION_KEY);
  return parseStoredNetworkState(legacy[LEGACY_SESSION_KEY]).requests.filter(
    (request) => request.tabId === tabId,
  );
}

async function writeTabState(state: StoredTabStateV3): Promise<void> {
  const tabKey = getTabKey(state.tabId);
  const bytes = measureSerializedBytes(state);
  const indexResult = await chrome.storage.session.get(INDEX_KEY);
  const index = parseStoredTabIndex(indexResult[INDEX_KEY]);
  const nextTabs = {
    ...index.tabs,
    [String(state.tabId)]: {
      bytes,
      lastSeenAt: state.requests[0]?.lastSeenAt ?? Date.now(),
    },
  };

  const evictedTabIds: number[] = [];
  let totalBytes = Object.values(nextTabs).reduce((sum, entry) => sum + entry.bytes, 0);
  for (const [candidateTabId, entry] of Object.entries(nextTabs)
    .filter(([candidateTabId]) => candidateTabId !== String(state.tabId))
    .sort(([, left], [, right]) => left.lastSeenAt - right.lastSeenAt)) {
    if (totalBytes <= MAX_TOTAL_BYTES) break;
    delete nextTabs[candidateTabId];
    totalBytes -= entry.bytes;
    evictedTabIds.push(Number(candidateTabId));
  }

  if (evictedTabIds.length > 0) {
    await chrome.storage.session.remove(evictedTabIds.map(getTabKey));
  }
  await chrome.storage.session.set({
    [tabKey]: state,
    [INDEX_KEY]: { schemaVersion: 3, tabs: nextTabs } satisfies StoredTabIndexV3,
  });
}

async function removeTabState(tabId: number): Promise<void> {
  const indexResult = await chrome.storage.session.get(INDEX_KEY);
  const index = parseStoredTabIndex(indexResult[INDEX_KEY]);
  const tabs = { ...index.tabs };
  delete tabs[String(tabId)];
  await chrome.storage.session.remove(getTabKey(tabId));
  await chrome.storage.session.set({
    [INDEX_KEY]: { schemaVersion: 3, tabs } satisfies StoredTabIndexV3,
  });
}

async function removeLegacyTabRequests(tabId: number): Promise<void> {
  const result = await chrome.storage.session.get(LEGACY_SESSION_KEY);
  if (result[LEGACY_SESSION_KEY] === undefined) return;
  const state = parseStoredNetworkState(result[LEGACY_SESSION_KEY]);
  const requests = state.requests.filter((request) => request.tabId !== tabId);
  if (requests.length === 0) {
    await chrome.storage.session.remove(LEGACY_SESSION_KEY);
    return;
  }
  await chrome.storage.session.set({
    [LEGACY_SESSION_KEY]: { schemaVersion: 2, requests } satisfies LegacyStoredNetworkState,
  });
}

function pruneToBudget(tabId: number, requests: DiscoveredRequest[]): StoredTabStateV3 {
  // Reserve metadata for the whole list before spending space on large
  // bodies. A few uploads must not silently evict unrelated API calls.
  const rows: { full: StoredRequestV3; stored: StoredRequestV3; bytes: number }[] = [];
  let remaining = MAX_BYTES_PER_TAB - measureSerializedBytes({ schemaVersion: 3, tabId, requests: [] });
  for (const request of requests) {
    const full = compactRequest(request);
    const metadata = stripSnapshotBody(stripSnapshotBody(full, "mock"), "network");
    const stored =
      metadata.requestBody == null ? metadata : { ...metadata, requestBody: null, requestBodyOmitted: true };
    const bytes = measureSerializedBytes(stored);
    const cost = bytes + (rows.length ? 1 : 0);
    if (cost > remaining) continue;
    rows.push({ full, stored, bytes });
    remaining -= cost;
  }
  for (const row of rows) {
    const { full } = row;
    const accept = (candidate: StoredRequestV3): boolean => {
      const bytes = measureSerializedBytes(candidate);
      if (bytes - row.bytes > remaining) return false;
      remaining -= bytes - row.bytes;
      row.bytes = bytes;
      row.stored = candidate;
      return true;
    };
    if (row.stored === full || accept(full)) continue;
    // A full pair may not fit. Keep the live baseline for editing first.
    if (full.lastLiveResponse?.responseBody.available)
      accept({ ...row.stored, lastLiveResponse: full.lastLiveResponse });
    if (full.requestBody != null)
      accept({ ...row.stored, requestBody: full.requestBody, requestBodyOmitted: false });
    if (full.lastMockResponse?.responseBody.available)
      accept({ ...row.stored, lastMockResponse: full.lastMockResponse });
  }
  return { schemaVersion: 3, tabId, requests: rows.map((row) => row.stored) };
}

function stripSnapshotBody(request: StoredRequestV3, source: "network" | "mock"): StoredRequestV3 {
  const key = source === "network" ? "lastLiveResponse" : "lastMockResponse";
  const snapshot = request[key];
  if (snapshot === null || snapshot.responseBody.available === false) return request;
  return {
    ...request,
    [key]: {
      ...snapshot,
      responseBody: { available: false, reason: "response-body-too-large" },
    },
  };
}

function compactRequest(request: DiscoveredRequest): StoredRequestV3 {
  const {
    networkRequestId: _networkRequestId,
    statusCode: _statusCode,
    contentType: _contentType,
    responseHeaders: _responseHeaders,
    responseBody: _responseBody,
    completedAt: _completedAt,
    error: _error,
    lastLiveResponse,
    lastMockResponse,
    ...metadata
  } = request;
  return { ...metadata, lastLiveResponse, lastMockResponse };
}

function hydrateRequest(stored: StoredRequestV3): DiscoveredRequest | null {
  const current =
    stored.responseSource === "mock"
      ? (stored.lastMockResponse ?? stored.lastLiveResponse)
      : (stored.lastLiveResponse ?? stored.lastMockResponse);
  if (current === null) return null;
  return {
    ...stored,
    networkRequestId: current.networkRequestId,
    statusCode: current.statusCode,
    contentType: current.contentType,
    responseHeaders: current.responseHeaders,
    responseBody: current.responseBody,
    completedAt: current.completedAt,
    error: current.error,
  };
}

function parseStoredTabState(value: unknown, tabId: number): StoredTabStateV3 | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as { schemaVersion?: unknown; tabId?: unknown; requests?: unknown };
  if (candidate.schemaVersion !== 3 || candidate.tabId !== tabId || !Array.isArray(candidate.requests))
    return null;
  const requests = candidate.requests.map(normalizeStoredRequestV3).filter(isPresent);
  return { schemaVersion: 3, tabId, requests };
}

function normalizeStoredRequestV3(value: unknown): StoredRequestV3 | null {
  if (typeof value !== "object" || value === null) return null;
  const request = value as Partial<StoredRequestV3>;
  if (
    typeof request.id !== "string" ||
    typeof request.dedupeKey !== "string" ||
    typeof request.tabId !== "number" ||
    !HTTP_METHODS.some((method) => method === request.method) ||
    typeof request.url !== "string" ||
    typeof request.displayUrl !== "string" ||
    !isHeaderMap(request.requestHeaders) ||
    (request.responseSource !== "network" && request.responseSource !== "mock") ||
    (request.resourceType !== "xmlhttprequest" && request.resourceType !== "other") ||
    typeof request.startedAt !== "number" ||
    typeof request.lastSeenAt !== "number" ||
    typeof request.occurrenceCount !== "number"
  )
    return null;
  const lastLiveResponse = normalizeSnapshot(request.lastLiveResponse);
  const lastMockResponse = normalizeSnapshot(request.lastMockResponse);
  if (lastLiveResponse === null && lastMockResponse === null) return null;
  return { ...(request as StoredRequestV3), lastLiveResponse, lastMockResponse };
}

function parseStoredTabIndex(value: unknown): StoredTabIndexV3 {
  if (typeof value !== "object" || value === null) return emptyIndex();
  const candidate = value as { schemaVersion?: unknown; tabs?: unknown };
  if (candidate.schemaVersion !== 3 || typeof candidate.tabs !== "object" || candidate.tabs === null) {
    return emptyIndex();
  }
  const tabs: StoredTabIndexV3["tabs"] = {};
  for (const [tabId, entry] of Object.entries(candidate.tabs)) {
    if (typeof entry !== "object" || entry === null) continue;
    const tab = entry as { bytes?: unknown; lastSeenAt?: unknown };
    if (typeof tab.bytes !== "number" || typeof tab.lastSeenAt !== "number") continue;
    tabs[tabId] = { bytes: tab.bytes, lastSeenAt: tab.lastSeenAt };
  }
  return { schemaVersion: 3, tabs };
}

function emptyIndex(): StoredTabIndexV3 {
  return { schemaVersion: 3, tabs: {} };
}

function getTabKey(tabId: number): string {
  return `${TAB_KEY_PREFIX}${tabId}`;
}

export function parseStoredNetworkState(value: unknown): LegacyStoredNetworkState {
  if (typeof value !== "object" || value === null) {
    return { schemaVersion: 2, requests: [] };
  }
  const candidate = value as { schemaVersion?: unknown; requests?: unknown };
  if (candidate.schemaVersion !== 2 || !Array.isArray(candidate.requests)) {
    return { schemaVersion: 2, requests: [] };
  }
  return {
    schemaVersion: 2,
    requests: candidate.requests.map(normalizeLegacyRequest).filter(isPresent),
  };
}

function normalizeLegacyRequest(value: unknown): DiscoveredRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const request = value as Partial<DiscoveredRequest> & {
    lastLiveResponse?: unknown;
    lastMockResponse?: unknown;
  };
  if (
    typeof request.id !== "string" ||
    typeof request.networkRequestId !== "string" ||
    typeof request.dedupeKey !== "string" ||
    typeof request.tabId !== "number" ||
    !HTTP_METHODS.some((method) => method === request.method) ||
    typeof request.url !== "string" ||
    typeof request.displayUrl !== "string" ||
    !isNullableNumber(request.statusCode) ||
    !isNullableString(request.contentType) ||
    !isHeaderMap(request.requestHeaders) ||
    !isHeaderMap(request.responseHeaders) ||
    !isResponseBody(request.responseBody) ||
    (request.responseSource !== "network" && request.responseSource !== "mock") ||
    (request.resourceType !== "xmlhttprequest" && request.resourceType !== "other") ||
    typeof request.startedAt !== "number" ||
    !isNullableNumber(request.completedAt) ||
    typeof request.lastSeenAt !== "number" ||
    typeof request.occurrenceCount !== "number" ||
    !isNullableString(request.error)
  )
    return null;

  const currentSnapshot = toResponseSnapshot(request as DiscoveredRequest);
  return {
    ...(request as DiscoveredRequest),
    lastLiveResponse:
      request.lastLiveResponse === undefined
        ? request.responseSource === "network"
          ? currentSnapshot
          : null
        : normalizeSnapshot(request.lastLiveResponse),
    lastMockResponse:
      request.lastMockResponse === undefined
        ? request.responseSource === "mock"
          ? currentSnapshot
          : null
        : normalizeSnapshot(request.lastMockResponse),
  };
}

function toResponseSnapshot(request: DiscoveredRequest): DiscoveredResponseSnapshot {
  return {
    networkRequestId: request.networkRequestId,
    statusCode: request.statusCode,
    contentType: request.contentType,
    responseHeaders: request.responseHeaders,
    responseBody: request.responseBody,
    completedAt: request.completedAt,
    error: request.error,
  };
}

function newestSnapshot(
  existing: DiscoveredResponseSnapshot | null,
  incoming: DiscoveredResponseSnapshot | null,
): DiscoveredResponseSnapshot | null {
  if (existing === null) return incoming;
  if (incoming === null) return existing;
  return snapshotTime(incoming) >= snapshotTime(existing) ? incoming : existing;
}

function snapshotTime(snapshot: DiscoveredResponseSnapshot): number {
  return snapshot.completedAt ?? Number.NEGATIVE_INFINITY;
}

function normalizeSnapshot(value: unknown): DiscoveredResponseSnapshot | null {
  if (value === null || typeof value !== "object") return null;
  const snapshot = value as Partial<DiscoveredResponseSnapshot>;
  if (
    typeof snapshot.networkRequestId !== "string" ||
    !isNullableNumber(snapshot.statusCode) ||
    !isNullableString(snapshot.contentType) ||
    !isHeaderMap(snapshot.responseHeaders) ||
    !isResponseBody(snapshot.responseBody) ||
    !isNullableNumber(snapshot.completedAt) ||
    !isNullableString(snapshot.error)
  )
    return null;
  return snapshot as DiscoveredResponseSnapshot;
}

function isResponseBody(value: unknown): value is DiscoveredResponseBody {
  if (typeof value !== "object" || value === null) return false;
  const body = value as { available?: unknown; value?: unknown; encoding?: unknown; reason?: unknown };
  if (body.available === true) {
    return typeof body.value === "string" && (body.encoding === "utf8" || body.encoding === "base64");
  }
  return (
    body.available === false &&
    (body.reason === "recording-disabled" ||
      body.reason === "debugger-body-not-available" ||
      body.reason === "response-body-too-large" ||
      body.reason === "binary-response-unsupported")
  );
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}
