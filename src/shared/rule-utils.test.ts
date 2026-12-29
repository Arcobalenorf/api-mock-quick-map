import { describe, expect, it } from "vitest";
import type { DiscoveredRequest, MockRule } from "./types";
import {
  createRuleFromRequest,
  createRuleMatchKey,
  matchesRule,
  matchesRuleTarget,
  rulesOverlap,
} from "./rule-utils";

const request: DiscoveredRequest = {
  id: "request-1",
  networkRequestId: "cdp-request-1",
  dedupeKey: "GET:https://example.com/api/user",
  tabId: 1,
  method: "GET",
  url: "https://example.com/api/user?detail=1",
  displayUrl: "/api/user?detail=1",
  statusCode: 201,
  contentType: "application/json; charset=utf-8",
  requestHeaders: {},
  responseHeaders: { "Content-Type": "application/json; charset=utf-8" },
  responseBody: {
    available: false,
    reason: "debugger-body-not-available",
  },
  responseSource: "network",
  lastLiveResponse: {
    networkRequestId: "cdp-request-1",
    statusCode: 201,
    contentType: "application/json; charset=utf-8",
    responseHeaders: { "Content-Type": "application/json; charset=utf-8" },
    responseBody: { available: false, reason: "debugger-body-not-available" },
    completedAt: 20,
    error: null,
  },
  lastMockResponse: null,
  resourceType: "xmlhttprequest",
  startedAt: 10,
  completedAt: 20,
  lastSeenAt: 20,
  occurrenceCount: 1,
  error: null,
};

describe("mock rule utilities", () => {
  it("creates an editable manual JSON rule when response body is unavailable", () => {
    const rule = createRuleFromRequest(request, 100);
    expect(rule.match).toMatchObject({
      method: "GET",
      url: "https://example.com/api/user?detail=1",
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    });
    expect(rule.response).toMatchObject({
      statusCode: 201,
      body: "{}",
      bodyType: "json",
      bodySource: "manual",
    });
  });

  it("scopes generated rules to the exact original origin and query by default", () => {
    const rule = { ...createRuleFromRequest(request, 100), enabled: true };
    expect(matchesRule(rule, "GET", "https://another-host.test/api/user?detail=1")).toBe(false);
    expect(matchesRule(rule, "GET", "https://example.com/api/user?detail=2")).toBe(false);
    expect(matchesRule(rule, "GET", request.url)).toBe(true);
    expect(matchesRule(rule, "POST", request.url)).toBe(false);
  });

  it("supports exact and subset query modes", () => {
    const exactRule = {
      ...createRuleFromRequest(request, 100),
      enabled: true,
      match: { ...createRuleFromRequest(request, 100).match, queryMode: "exact" as const },
    };
    expect(matchesRule(exactRule, "GET", "https://example.com/api/user?detail=1")).toBe(true);
    expect(matchesRule(exactRule, "GET", "https://example.com/api/user?detail=2")).toBe(false);

    const subsetRule: MockRule = {
      ...exactRule,
      match: {
        ...exactRule.match,
        url: "https://example.com/api/user?role=admin",
        queryMode: "subset",
      },
    };
    expect(matchesRule(subsetRule, "GET", "https://example.com/api/user?page=2&role=admin")).toBe(true);
  });

  it("requires duplicate subset query values to occur the same number of times", () => {
    const rule: MockRule = {
      ...createRuleFromRequest(request, 100),
      enabled: true,
      match: {
        ...createRuleFromRequest(request, 100).match,
        queryMode: "subset",
        url: "https://example.com/api/user?tag=a&tag=a",
      },
    };

    expect(matchesRuleTarget(rule, "GET", "https://example.com/api/user?tag=a")).toBe(false);
    expect(matchesRuleTarget(rule, "GET", "https://example.com/api/user?tag=a&tag=a&tag=b")).toBe(true);
  });

  it("creates stable conflict keys regardless of query ordering", () => {
    const left = createRuleFromRequest(request, 100);
    left.match.queryMode = "exact";
    left.match.url = "https://example.com/api/user?b=2&a=1";
    const right = { ...left, match: { ...left.match, url: "https://example.com/api/user?a=1&b=2" } };
    expect(createRuleMatchKey(left)).toBe(createRuleMatchKey(right));
  });

  it("detects overlapping origin and query match ranges", () => {
    const broad = createRuleFromRequest(request, 100);
    const exact: MockRule = {
      ...broad,
      id: "exact-rule",
      match: { ...broad.match, queryMode: "exact" },
    };
    expect(rulesOverlap(broad, exact)).toBe(true);

    const otherOrigin: MockRule = {
      ...exact,
      id: "other-origin-rule",
      match: {
        ...exact.match,
        url: "https://other.example/api/user?detail=1",
      },
    };
    expect(rulesOverlap(exact, otherOrigin)).toBe(false);
    expect(rulesOverlap({ ...broad, match: { ...broad.match, originMode: "ignore" } }, otherOrigin)).toBe(
      true,
    );
  });

  it("distinguishes disjoint exact and subset query ranges", () => {
    const base = createRuleFromRequest(request, 100);
    const subset: MockRule = {
      ...base,
      id: "subset-rule",
      match: {
        ...base.match,
        url: "https://example.com/api/user?role=admin",
        queryMode: "subset",
      },
    };
    const matchingExact: MockRule = {
      ...base,
      id: "matching-exact-rule",
      match: {
        ...base.match,
        url: "https://example.com/api/user?page=1&role=admin",
        queryMode: "exact",
      },
    };
    const disjointExact: MockRule = {
      ...matchingExact,
      id: "disjoint-exact-rule",
      match: { ...matchingExact.match, url: "https://example.com/api/user?role=user" },
    };
    expect(rulesOverlap(subset, matchingExact)).toBe(true);
    expect(rulesOverlap(subset, disjointExact)).toBe(false);
  });

  it("uses and formats the captured response body as the mock starting point", () => {
    const capturedRequest: DiscoveredRequest = {
      ...request,
      responseBody: {
        available: true,
        value: '{"id":7,"name":"Ada"}',
        encoding: "utf8",
      },
      lastLiveResponse: {
        ...request.lastLiveResponse!,
        responseBody: {
          available: true,
          value: '{"id":7,"name":"Ada"}',
          encoding: "utf8",
        },
      },
    };

    const rule = createRuleFromRequest(capturedRequest, 100);
    expect(rule.enabled).toBe(false);
    expect(rule.response.body).toBe('{\n  "id": 7,\n  "name": "Ada"\n}');
    expect(rule.response.bodySource).toBe("captured");
  });

  it("uses the preserved live response when the latest occurrence came from Mock", () => {
    const mockedLatest: DiscoveredRequest = {
      ...request,
      networkRequestId: "mock-request-2",
      statusCode: 202,
      responseHeaders: { "Content-Type": "application/json", "X-Source": "mock" },
      responseBody: {
        available: true,
        value: '{"source":"mock"}',
        encoding: "utf8",
      },
      responseSource: "mock",
      lastLiveResponse: {
        networkRequestId: "live-request-1",
        statusCode: 206,
        contentType: "application/json",
        responseHeaders: { "Content-Type": "application/json", "X-Source": "live" },
        responseBody: {
          available: true,
          value: '{"source":"live"}',
          encoding: "utf8",
        },
        completedAt: 30,
        error: null,
      },
      lastMockResponse: {
        networkRequestId: "mock-request-2",
        statusCode: 202,
        contentType: "application/json",
        responseHeaders: { "Content-Type": "application/json", "X-Source": "mock" },
        responseBody: {
          available: true,
          value: '{"source":"mock"}',
          encoding: "utf8",
        },
        completedAt: 40,
        error: null,
      },
    };

    const rule = createRuleFromRequest(mockedLatest, 100);
    expect(rule.response.statusCode).toBe(206);
    expect(rule.response.body).toBe('{\n  "source": "live"\n}');
    expect(rule.source.requestId).toBe("live-request-1");
  });

  it("does not activate reserved future match modes", () => {
    const rule: MockRule = {
      ...createRuleFromRequest(request, 100),
      match: {
        method: "GET",
        url: "https://example.com/api/*",
        type: "pattern",
        originMode: "exact",
        queryMode: "ignore",
      },
    };
    expect(matchesRule(rule, "GET", request.url)).toBe(false);
  });
});
