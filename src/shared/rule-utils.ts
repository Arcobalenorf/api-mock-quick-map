import { formatJsonIfFits } from "./format-json";
import { getHeader, isJsonContentType } from "./network-utils";
import { findAssociatedRule } from "../domain/rule-matcher";
import type { DiscoveredRequest, DiscoveredResponseSnapshot, MockRule, MockResponse } from "./types";

export function activeResponse(rule: MockRule): MockResponse {
  return rule.variants?.find((variant) => variant.id === rule.activeVariantId)?.response ?? rule.response;
}

export function getAssociatedRule(
  rules: readonly MockRule[],
  request: DiscoveredRequest,
  pageOrigin: string | null,
): MockRule | null {
  return findAssociatedRule(rules, {
    method: request.method,
    url: request.url,
    pageOrigin,
    headers: request.requestHeaders,
    body: request.requestBody,
  });
}

export function createBlankRule(pageOrigin: string): MockRule {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    pageOrigin,
    name: "新建规则",
    enabled: false,
    match: { method: "GET", url: pageOrigin + "/", type: "exact", originMode: "exact", queryMode: "exact" },
    response: {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: "{}",
      bodyType: "json",
      bodySource: "manual",
    },
    source: { requestUrl: null, requestId: null },
    createdAt: now,
    updatedAt: now,
  };
}

export function createRuleFromRequest(
  request: DiscoveredRequest,
  now = Date.now(),
  pageOrigin: string | null = null,
): MockRule {
  const originalResponse = getOriginalResponse(request);
  const capturedBody =
    originalResponse?.responseBody.available === true ? originalResponse.responseBody.value : null;
  const bodyWasCaptured = capturedBody !== null;
  const contentTypeValue = originalResponse?.contentType ?? request.contentType;
  const isJson =
    request.method !== "HEAD" &&
    ![204, 205, 304].includes(originalResponse?.statusCode ?? 0) &&
    (isJsonContentType(contentTypeValue) ||
      ((!contentTypeValue || /^text\/plain(?:\s*;|$)/i.test(contentTypeValue)) &&
        isJsonDocument(capturedBody)));
  const contentType = contentTypeValue ?? (isJson ? "application/json" : "text/plain");
  const originalStatusCode = originalResponse?.statusCode ?? null;
  const initialBody = capturedBody === null ? (isJson ? "{}" : "") : formatCapturedBody(capturedBody, isJson);

  return {
    id: crypto.randomUUID(),
    pageOrigin,
    name: [request.method, request.displayUrl, request.operationName].filter(Boolean).join(" "),
    enabled: false,
    match: {
      method: request.method,
      url: request.url,
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
      ...(request.operationName ? { bodyFields: { "/operationName": request.operationName } } : {}),
    },
    response: {
      statusCode: isValidStatusCode(originalStatusCode) ? originalStatusCode : 200,
      headers: {
        "Content-Type": getHeader(originalResponse?.responseHeaders ?? {}, "content-type") ?? contentType,
        "Cache-Control": "no-store",
      },
      body: initialBody,
      bodyType: isJson ? "json" : "text",
      bodySource: bodyWasCaptured ? "captured" : "manual",
    },
    source: {
      requestUrl: request.url,
      requestId: originalResponse?.networkRequestId ?? null,
      originalResponse: originalResponse === null ? null : structuredClone(originalResponse),
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function getOriginalResponse(request: DiscoveredRequest): DiscoveredResponseSnapshot | null {
  if (request.lastLiveResponse !== null) {
    return request.lastLiveResponse;
  }
  if (request.responseSource !== "network") {
    return null;
  }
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

function formatCapturedBody(body: string, isJson: boolean): string {
  if (!isJson) {
    return body;
  }

  return formatJsonIfFits(body);
}

export function isJsonDocument(body: string | null) {
  if (body === null || !/^\s*[[{]/.test(body)) return false;
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

function isValidStatusCode(statusCode: number | null): statusCode is number {
  return statusCode !== null && statusCode >= 100 && statusCode <= 599;
}

export { matchesRule, matchesRuleTarget, createRuleMatchKey, rulesOverlap } from "../domain/rule-matcher";
