import type { FieldEdit } from "../domain/json-patch";

export const HTTP_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

export type HeaderMap = Record<string, string>;

export type TrackedResourceType = "xmlhttprequest" | "other";

export interface UnavailableResponseBody {
  available: false;
  reason:
    | "recording-disabled"
    | "debugger-body-not-available"
    | "response-body-too-large"
    | "binary-response-unsupported";
}

export interface CapturedResponseBody {
  available: true;
  value: string;
  encoding: "utf8" | "base64";
}

export type DiscoveredResponseBody = UnavailableResponseBody | CapturedResponseBody;

export interface DiscoveredResponseSnapshot {
  networkRequestId: string;
  statusCode: number | null;
  contentType: string | null;
  responseHeaders: HeaderMap;
  responseBody: DiscoveredResponseBody;
  completedAt: number | null;
  error: string | null;
}

export interface DiscoveredRequest {
  id: string;
  networkRequestId: string;
  dedupeKey: string;
  tabId: number;
  method: HttpMethod;
  url: string;
  displayUrl: string;
  statusCode: number | null;
  contentType: string | null;
  requestHeaders: HeaderMap;
  requestBody?: string | null;
  requestBodyOmitted?: boolean;
  responseHeaders: HeaderMap;
  responseBody: DiscoveredResponseBody;
  responseSource: "network" | "mock";
  patched?: boolean;
  appliedRule?: AppliedRule;
  lastLiveResponse: DiscoveredResponseSnapshot | null;
  lastMockResponse: DiscoveredResponseSnapshot | null;
  resourceType: TrackedResourceType;
  transport?: "Fetch" | "XHR" | "Ping" | "Other";
  context?: "page" | "iframe" | "worker";
  operationName?: string;
  cacheSource?: "disk" | "service-worker" | "memory";
  startedAt: number;
  completedAt: number | null;
  lastSeenAt: number;
  occurrenceCount: number;
  recentOccurrences?: {
    requestId: string;
    startedAt: number;
    completedAt: number | null;
    statusCode: number | null;
    source: "network" | "mock";
    error: string | null;
  }[];
  error: string | null;
}

export interface AppliedRule {
  id: string;
  name: string;
  revision: number;
  variant: string;
  temporary: boolean;
  changes: number;
}

export interface NetworkActivity {
  id: string;
  method: string;
  url: string;
  context: DiscoveredRequest["context"];
  transport: string;
  statusCode: number | null;
  startedAt: number;
  endedAt?: number;
  failed?: boolean;
  received: number;
  sent: number;
  bytes: number;
}

export type MatchType = "exact" | "pattern" | "regex";
export type OriginMatchMode = "exact" | "ignore";
export type QueryMatchMode = "ignore" | "exact" | "subset";
export type JsonPrimitive = string | number | boolean | null;
export type NetworkFailure = "Failed" | "TimedOut" | "ConnectionReset";

export interface MockResponse {
  statusCode: number;
  headers: HeaderMap;
  body: string;
  bodyType: "json" | "text";
  bodySource: "captured" | "manual";
  delayMs?: number;
  failure?: NetworkFailure | null;
  /** If present, body is only a preview sample. Always patch the fresh server response. */
  edits?: FieldEdit[];
  dynamic?: boolean;
}

export interface ResponseVariant {
  id: string;
  name: string;
  response: MockResponse;
}

export interface MockScenario {
  id: string;
  name: string;
  pageOrigin: string;
  selections: { ruleId: string; variantId: string }[];
  strict: boolean;
  updatedAt: number;
}

export interface TabScenarioState {
  tabId: number;
  pageOrigin: string;
  scenarioId: string | null;
  scenarioName: string;
  strict: boolean;
  /** Frozen rules installed by a user command; edits require re-application. */
  rules: MockRule[];
}

export interface MockRule {
  id: string;
  /** Origin of the page using this rule; absent for migrated unscoped rules. */
  pageOrigin?: string | null;
  revision?: number;
  variants?: ResponseVariant[];
  activeVariantId?: string;
  sequence?: string[];
  name: string;
  enabled: boolean;
  match: {
    method: HttpMethod;
    url: string;
    type: MatchType;
    originMode: OriginMatchMode;
    queryMode: QueryMatchMode;
    ignoredQueryKeys?: string[];
    headers?: HeaderMap;
    bodyFields?: Record<string, JsonPrimitive>;
  };
  response: MockResponse;
  source: {
    requestUrl: string | null;
    requestId: string | null;
    originalResponse?: DiscoveredResponseSnapshot | null;
  };
  createdAt: number;
  updatedAt: number;
}

export type RuntimePhase = "off" | "connecting" | "running" | "restoring" | "stopping" | "failed";

export interface CaptureOptions {
  preserveLog: boolean;
  bypassServiceWorker: boolean;
  disableCache: boolean;
}

export interface CaptureState {
  options?: CaptureOptions;
  phase?: RuntimePhase;
  enabled: boolean;
  connected: boolean;
  responseBodyCapture: "debugger" | "unavailable";
  targetOrigin: string | null;
  notice: string | null;
}

export const TEMPORARY_DURATIONS = ["once", "five", "tenMinutes", "session"] as const;
export type TemporaryDuration = (typeof TEMPORARY_DURATIONS)[number];
export interface TemporaryInfo {
  id: string;
  name: string;
  remaining: number | null;
  expiresAt: number | null;
  mode: "patch" | "replace";
}

export interface MockRuntimeState {
  temporary?: TemporaryInfo[];
  temporaryOnly?: boolean;
  phase?: RuntimePhase;
  enabled: boolean;
  connected: boolean;
  adapter: "debugger-fetch" | "unavailable";
  targetOrigin: string | null;
  notice: string | null;
  scenarioId?: string | null;
  scenarioName?: string;
  loadedRules?: Record<string, { revision: number; variantId: string }>;
  loadedRuleNames?: Record<string, string>;
  snapshotId?: string | null;
  hasSnapshot?: boolean;
  strict?: boolean;
}

export interface StoredRuleState {
  schemaVersion: 4;
  revision: number;
  rules: MockRule[];
  scenarios?: MockScenario[];
}

export interface RuleRuntimeStat {
  hitCount: number;
  lastHitAt: number | null;
  failureCount: number;
  lastFailedAt: number | null;
  lastError: string | null;
  lastHitRevision?: number | null;
  lastHitVariantId?: string | null;
}

export type RuleRuntimeStats = Record<string, RuleRuntimeStat>;

export type RuntimeDiagnosticLevel = "info" | "warning" | "error";

export interface RuntimeDiagnostic {
  id: string;
  tabId: number;
  level: RuntimeDiagnosticLevel;
  code:
    | "DEBUGGER_ATTACH_FAILED"
    | "DEBUGGER_DETACHED"
    | "CAPTURE_INCOMPLETE"
    | "RUNTIME_RESTORE_FAILED"
    | "MOCK_FULFILL_FAILED";
  message: string;
  occurredAt: number;
  ruleId: string | null;
}
