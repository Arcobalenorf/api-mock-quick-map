import type { DiscoveredRequest, MockRule } from "../shared/types";

export function fixtureRule(overrides: Partial<MockRule> = {}): MockRule {
  return {
    id: "user",
    name: "User",
    enabled: true,
    pageOrigin: "https://app.example.com",
    revision: 3,
    match: {
      method: "GET",
      url: "https://api.example.com/user?page=1",
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    },
    response: {
      statusCode: 200,
      body: '{"name":"Ada"}',
      bodyType: "json",
      bodySource: "manual",
      headers: {},
    },
    source: { requestUrl: null, requestId: null },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

export function createRequest(
  networkRequestId: string,
  completedAt: number,
  body: string,
  responseSource: "network" | "mock" = "network",
): DiscoveredRequest {
  const responseBody = { available: true, value: body, encoding: "utf8" } as const;
  const responseSnapshot = {
    networkRequestId,
    statusCode: 200,
    contentType: "application/json",
    responseHeaders: { "Content-Type": "application/json" },
    responseBody,
    completedAt,
    error: null,
  };
  return {
    id: crypto.randomUUID(),
    networkRequestId,
    dedupeKey: "GET:https://example.com/api/user",
    tabId: 1,
    method: "GET",
    url: "https://example.com/api/user",
    displayUrl: "/api/user",
    statusCode: 200,
    contentType: "application/json",
    requestHeaders: {},
    responseHeaders: { "Content-Type": "application/json" },
    responseBody,
    responseSource,
    lastLiveResponse: responseSource === "network" ? responseSnapshot : null,
    lastMockResponse: responseSource === "mock" ? responseSnapshot : null,
    resourceType: "xmlhttprequest",
    startedAt: completedAt - 5,
    completedAt,
    lastSeenAt: completedAt,
    occurrenceCount: 1,
    error: null,
  };
}
