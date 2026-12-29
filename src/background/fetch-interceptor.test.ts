import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockRule } from "../shared/types";
import { FetchInterceptor } from "./fetch-interceptor";

beforeEach(() => {
  vi.stubGlobal("chrome", {
    debugger: { sendCommand: vi.fn() },
  });
});
afterEach(() => vi.useRealTimers());

function setupInterceptor(pageCheck?: (tabId: number) => Promise<boolean>) {
  const capture = {
    markMocked: vi.fn(() => "network-1"),
    markFulfilled: vi.fn(),
    markFulfillFailed: vi.fn(),
  };
  const options = {
    pageCheck,
    isMockingEnabled: () => true,
    onHit: vi.fn(),
    onFailure: vi.fn(),
    onFatal: vi.fn(),
  };
  const interceptor = new FetchInterceptor(capture, options);
  const paused = {
    requestId: "paused-1",
    networkId: "network-1",
    request: { method: "GET", url: "https://example.com/api/user", headers: {} },
  };
  return { interceptor, options, paused };
}

describe("per-Tab execution lifecycle", () => {
  it.each([true, false])(
    "checks a hidden navigation URL before using old rules, same site: %s",
    async (same) => {
      let decide!: (value: boolean) => void;
      const gate = new Promise<boolean>((resolve) => {
        decide = resolve;
      });
      const { interceptor, paused } = setupInterceptor(() => gate);
      interceptor.installTab(7, [createRule()]);
      const request = interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
      expect(chrome.debugger.sendCommand).not.toHaveBeenCalled();
      decide(same);
      await request;
      expect(vi.mocked(chrome.debugger.sendCommand).mock.calls.map((call) => call[1])).toEqual([
        same ? "Fetch.fulfillRequest" : "Fetch.continueRequest",
      ]);
    },
  );

  it("inspects the installed Tab snapshot instead of saved defaults and exposes no stopped rules", () => {
    const { interceptor, options, paused } = setupInterceptor();
    interceptor.installTab(7, [createRule()], true);
    interceptor.installTab(8, [{ ...createRule(), id: "other" }]);
    interceptor.synchronizeRules([]);
    const first = interceptor.inspectTab(7, paused.request);
    expect(first).toMatchObject({
      connected: true,
      strict: true,
      rules: [{ explanation: { matched: true } }],
    });
    expect(interceptor.inspectTab(8, paused.request).rules[0]?.id).toBe("other");
    interceptor.installTab(7, [createRule()]);
    expect(interceptor.inspectTab(7, paused.request).snapshotId).not.toBe(first.snapshotId);
    options.isMockingEnabled = () => false;
    expect(interceptor.inspectTab(7, paused.request)).toMatchObject({
      connected: false,
      snapshotId: null,
      rules: [],
    });
  });
  it.each([true, false])("does not handle a cancelled preflight rejection: detached=%s", async (detached) => {
    const { interceptor, options, paused } = setupInterceptor();
    let reject!: (error: Error) => void;
    vi.mocked(chrome.debugger.sendCommand).mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    interceptor.installTab(7, [createRule()], true);
    const pending = interceptor.handlePausedRequest({ tabId: 7 }, 7, {
      ...paused,
      request: {
        ...paused.request,
        method: "OPTIONS",
        headers: { "access-control-request-method": "GET" },
      },
    });
    const cancellation = interceptor.cancelTab(7, detached);
    reject(new Error("Debugger is not attached"));
    await Promise.all([pending, cancellation]);
    expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(1);
    expect(options.onFatal).not.toHaveBeenCalled();
  });

  it("does not let an old session's rejection or reused request ID affect a new session", async () => {
    const { interceptor, options, paused } = setupInterceptor();
    let reject!: (error: Error) => void;
    vi.mocked(chrome.debugger.sendCommand).mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    interceptor.installTab(7, [createRule()], true);
    const old = interceptor.handlePausedRequest({ tabId: 7 }, 7, {
      ...paused,
      request: {
        ...paused.request,
        method: "OPTIONS",
        headers: { "access-control-request-method": "GET" },
      },
    });
    const detached = interceptor.cancelTab(7, true);
    // A later document cancellation must not undo the detached marker.
    const documentCancelled = interceptor.cancelTab(7, false);
    interceptor.installTab(7, [
      { ...createRule(), revision: 2, response: { ...createRule().response, statusCode: 202 } },
    ]);
    await interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    reject(new Error("Invalid interceptionId"));
    await Promise.all([old, detached, documentCancelled]);
    expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(2);
    expect(vi.mocked(chrome.debugger.sendCommand).mock.calls[1]?.[2]?.responseCode).toBe(202);
    expect(options.onFatal).not.toHaveBeenCalled();
    expect(options.onHit).toHaveBeenCalledExactlyOnceWith(7, "rule-1", 2, "default");
  });

  it("does not make a cancelled command timeout fatal to a reconnected Tab", async () => {
    vi.useFakeTimers();
    const { interceptor, options, paused } = setupInterceptor();
    vi.mocked(chrome.debugger.sendCommand).mockImplementationOnce(() => new Promise(() => {}));
    interceptor.installTab(7, [createRule()], true);
    const pending = interceptor.handlePausedRequest({ tabId: 7 }, 7, {
      ...paused,
      request: {
        ...paused.request,
        method: "OPTIONS",
        headers: { "access-control-request-method": "GET" },
      },
    });
    const cancellation = interceptor.cancelTab(7, true);
    interceptor.installTab(7, [createRule()]);
    await interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    await vi.advanceTimersByTimeAsync(5001);
    await Promise.all([pending, cancellation]);
    expect(options.onFatal).not.toHaveBeenCalled();
    expect(options.onHit).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([true, false])(
    "uses the scene failure policy for rejected preflight: strict=%s",
    async (strict) => {
      const { interceptor, paused } = setupInterceptor();
      vi.mocked(chrome.debugger.sendCommand).mockImplementation(async (_source, method) => {
        if (method === "Fetch.fulfillRequest") throw new Error("rejected preflight");
        return {};
      });
      interceptor.installTab(7, [createRule()], strict);
      await interceptor.handlePausedRequest({ tabId: 7 }, 7, {
        ...paused,
        request: {
          ...paused.request,
          method: "OPTIONS",
          headers: { origin: "https://page.example.com", "access-control-request-method": "GET" },
        },
      });
      expect(vi.mocked(chrome.debugger.sendCommand).mock.calls.map((call) => call[1])).toEqual([
        "Fetch.fulfillRequest",
        strict ? "Fetch.failRequest" : "Fetch.continueRequest",
      ]);
    },
  );
  it("does not retry a preflight whose fulfillment outcome is unknown", async () => {
    vi.useFakeTimers();
    const { interceptor, options, paused } = setupInterceptor();
    vi.mocked(chrome.debugger.sendCommand).mockImplementation(() => new Promise(() => {}));
    interceptor.installTab(7, [createRule()], true);
    const pending = interceptor.handlePausedRequest({ tabId: 7 }, 7, {
      ...paused,
      request: {
        ...paused.request,
        method: "OPTIONS",
        headers: { "access-control-request-method": "GET" },
      },
    });
    await vi.advanceTimersByTimeAsync(5001);
    await pending;
    expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(1);
    expect(options.onFatal).toHaveBeenCalledWith(7);
  });
  it("keeps Tab snapshots independent from subsequent global edits", async () => {
    const { interceptor, paused } = setupInterceptor();
    interceptor.installTab(7, [createRule()]);
    interceptor.installTab(8, [{ ...createRule(), response: { ...createRule().response, statusCode: 503 } }]);
    interceptor.synchronizeRules([], 99);
    await interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    await interceptor.handlePausedRequest({ tabId: 8 }, 8, paused);
    expect(vi.mocked(chrome.debugger.sendCommand).mock.calls.map((call) => call[2]?.responseCode)).toEqual([
      200, 503,
    ]);
  });
  it("releases delayed requests on stop without fulfilling or counting a hit", async () => {
    vi.useFakeTimers();
    const { interceptor, options, paused } = setupInterceptor();
    interceptor.installTab(7, [{ ...createRule(), response: { ...createRule().response, delayMs: 30000 } }]);
    const request = interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    await interceptor.cancelTab(7);
    await request;
    expect(chrome.debugger.sendCommand).toHaveBeenCalledExactlyOnceWith(
      { tabId: 7 },
      "Fetch.continueRequest",
      { requestId: "paused-1" },
    );
    expect(options.onHit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not issue commands on a detached session", async () => {
    vi.useFakeTimers();
    const { interceptor, paused } = setupInterceptor();
    interceptor.installTab(7, [{ ...createRule(), response: { ...createRule().response, delayMs: 1000 } }]);
    const request = interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    await interceptor.cancelTab(7, true);
    await request;
    expect(chrome.debugger.sendCommand).not.toHaveBeenCalled();
  });
  it("ignores duplicate paused events while execution is in flight", async () => {
    vi.useFakeTimers();
    const { interceptor, paused } = setupInterceptor();
    interceptor.installTab(7, [{ ...createRule(), response: { ...createRule().response, delayMs: 20 } }]);
    const first = interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    const second = interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    await vi.advanceTimersByTimeAsync(20);
    await Promise.all([first, second]);
    expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(1);
  });
  it("fails the request instead of reaching the server in strict mode", async () => {
    const { interceptor, paused } = setupInterceptor();
    vi.mocked(chrome.debugger.sendCommand).mockImplementation(async (_source, method) => {
      if (method === "Fetch.fulfillRequest") throw new Error("rejected");
      return {};
    });
    interceptor.installTab(7, [createRule()], true);
    await interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    expect(chrome.debugger.sendCommand).toHaveBeenLastCalledWith({ tabId: 7 }, "Fetch.failRequest", {
      requestId: "paused-1",
      errorReason: "Failed",
    });
  });
  it("stops the session on command timeout without issuing a second terminal command", async () => {
    vi.useFakeTimers();
    const { interceptor, options, paused } = setupInterceptor();
    vi.mocked(chrome.debugger.sendCommand).mockImplementation(() => new Promise(() => {}));
    interceptor.installTab(7, [createRule()]);
    const request = interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    await vi.advanceTimersByTimeAsync(5001);
    await request;
    expect(options.onFatal).toHaveBeenCalledWith(7);
    expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(1);
    expect(options.onHit).not.toHaveBeenCalled();
  });
});

describe("FetchInterceptor fallback", () => {
  it("continues the real request and reports diagnostics when fulfillment fails", async () => {
    const capture = {
      markMocked: vi.fn(() => "7:root:network-1"),
      markFulfilled: vi.fn(),
      markFulfillFailed: vi.fn(),
    };
    const onHit = vi.fn();
    const onFailure = vi.fn();
    vi.mocked(chrome.debugger.sendCommand).mockImplementation(async (_source, method) => {
      if (method === "Fetch.fulfillRequest") throw new Error("fulfill rejected");
      return {};
    });
    const interceptor = new FetchInterceptor(capture, {
      isMockingEnabled: () => true,
      onHit,
      onFailure,
    });
    interceptor.synchronizeRules([createRule()]);

    await interceptor.handlePausedRequest({ tabId: 7 }, 7, {
      requestId: "fetch-1",
      networkId: "network-1",
      request: { method: "GET", url: "https://example.com/api/user", headers: {} },
    });

    expect(capture.markFulfillFailed).toHaveBeenCalledWith("7:root:network-1");
    expect(onFailure).toHaveBeenCalledWith(7, "rule-1", "fulfill rejected");
    expect(onHit).not.toHaveBeenCalled();
    expect(chrome.debugger.sendCommand).toHaveBeenLastCalledWith({ tabId: 7 }, "Fetch.continueRequest", {
      requestId: "fetch-1",
    });
  });
});

function createRule(): MockRule {
  return {
    id: "rule-1",
    name: "GET /api/user",
    enabled: true,
    match: {
      method: "GET",
      url: "https://example.com/api/user",
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    },
    response: {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: "{}",
      bodyType: "json",
      bodySource: "manual",
    },
    source: { requestUrl: null, requestId: null },
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("live and temporary requests", () => {
  const liveRule = (): MockRule => {
    const rule = createRule();
    rule.response.edits = [{ op: "replace", path: "/n", value: "5" }];
    return rule;
  };
  const headers = [{ name: "Content-Type", value: "application/problem+json" }];
  it("freezes an edit across reapplication without consuming a second sequence step", async () => {
    const { paused, interceptor, options } = setupInterceptor();
    const source = { tabId: 7 };
    const cmd = vi.mocked(chrome.debugger.sendCommand);
    cmd.mockImplementation(async (_, name) => (name === "Fetch.getResponseBody" ? { body: '{"n":42}' } : {}));
    interceptor.installTab(7, [liveRule()]);
    await interceptor.handlePausedRequest(source, 7, paused);
    expect(cmd).toHaveBeenCalledWith(source, "Fetch.continueRequest", {
      requestId: paused.requestId,
      interceptResponse: true,
    });
    interceptor.installTab(7, []);
    await interceptor.handlePausedRequest(source, 7, {
      ...paused,
      responseStatusCode: 203,
      responseHeaders: headers,
    });
    expect(cmd).toHaveBeenLastCalledWith(
      source,
      "Fetch.fulfillRequest",
      expect.objectContaining({ body: btoa('{"n":5}'), responseCode: 203 }),
    );
    expect(options.onHit).toHaveBeenCalledOnce();
  });

  it.each([true, false])("resumes a failed response once under strict=%s", async (strict) => {
    const { paused, interceptor, options } = setupInterceptor();
    const source = { tabId: 7 };
    const cmd = vi.mocked(chrome.debugger.sendCommand);
    cmd.mockImplementation(async () => ({ body: '{"wrong":"token"}' }));
    interceptor.installTab(7, [liveRule()], strict);
    await interceptor.handlePausedRequest(source, 7, paused);
    await interceptor.handlePausedRequest(source, 7, {
      ...paused,
      responseStatusCode: 200,
      responseHeaders: headers,
    });
    expect(cmd.mock.calls.map((call) => call[1])).toEqual([
      "Fetch.continueRequest",
      "Fetch.getResponseBody",
      strict ? "Fetch.failRequest" : "Fetch.continueRequest",
    ]);
    expect(options.onHit).not.toHaveBeenCalled();
    expect(options.onFailure).toHaveBeenCalledOnce();
    expect(JSON.stringify(options.onFailure.mock.calls)).not.toContain("token");
  });

  it("does not bypass preflight for an edit or edit a stale response after navigation", async () => {
    const { paused, interceptor } = setupInterceptor();
    const source = { tabId: 7, sessionId: "frame" };
    const cmd = vi.mocked(chrome.debugger.sendCommand);
    interceptor.installTab(7, [liveRule()]);
    await interceptor.handlePausedRequest(source, 7, {
      ...paused,
      request: {
        ...paused.request,
        method: "OPTIONS",
        headers: { "Access-Control-Request-Method": "GET" },
      },
    });
    await interceptor.handlePausedRequest(source, 7, paused);
    await interceptor.cancelTab(7);
    await interceptor.handlePausedRequest(source, 7, {
      ...paused,
      responseStatusCode: 200,
      responseHeaders: headers,
    });
    expect(cmd.mock.calls.map((call) => call[1])).toEqual(Array(3).fill("Fetch.continueRequest"));
    expect(cmd.mock.calls[2]?.[2]).toEqual({ requestId: paused.requestId });
  });

  it("invalidates stale inspections when adding, replacing and expiring an override", async () => {
    const { interceptor, paused } = setupInterceptor();
    interceptor.installTab(7, [createRule()]);
    const base = interceptor.describeRuntime(7).snapshotId;
    interceptor.temporary.install(7, createRule(), "once");
    const first = interceptor.inspectTab(7, paused.request).snapshotId;
    expect(first).not.toBe(base);
    expect(first).toEqual(interceptor.describeRuntime(7).snapshotId);
    interceptor.temporary.install(7, createRule(), "once");
    expect(first).not.toBe(interceptor.describeRuntime(7).snapshotId);
    await interceptor.handlePausedRequest({ tabId: 7 }, 7, paused);
    expect(interceptor.inspectTab(7, paused.request).snapshotId).toBe(base);
  });
  it("bounds temporary memory per tab without dropping the previously active override", () => {
    const { interceptor } = setupInterceptor();
    const install = (key: number, body: string) => {
      const rule = createRule();
      rule.match.url += "/" + key;
      rule.response.body = body;
      return interceptor.temporary.install(7, rule, "session");
    };
    expect(() => install(1, JSON.stringify("格".repeat(700_000)))).toThrow("2 MB");
    const value = JSON.stringify("a".repeat(1_900_000));
    for (let i = 0; i < 4; i++) install(i, value);
    const small = install(4, "{}");
    expect(() => install(4, value)).toThrow("8 MiB");
    expect(interceptor.temporary.describe(7)[0]?.id).toBe(small);
    install(0, value);
    expect(interceptor.temporary.describe(7)).toHaveLength(5);
  });
  it("respects every possible live preflight and never caches mock authorization", async () => {
    const { interceptor, paused } = setupInterceptor();
    const cmd = vi.mocked(chrome.debugger.sendCommand);
    const preflight = () =>
      interceptor.handlePausedRequest({ tabId: 7 }, 7, {
        ...paused,
        request: {
          ...paused.request,
          method: "OPTIONS",
          headers: { "Access-Control-Request-Method": "GET" },
        },
      });
    const full = createRule();
    full.match.headers = { "X-Mode": "mock" };
    interceptor.installTab(7, [liveRule()]);
    interceptor.temporary.install(7, full, "once");
    await preflight();
    interceptor.installTab(7, []);
    interceptor.temporary.install(7, liveRule(), "once");
    interceptor.temporary.install(7, full, "once");
    await preflight();
    interceptor.temporary.clear(7);
    interceptor.temporary.install(7, createRule(), "once");
    await preflight();
    expect(cmd.mock.calls.map((call) => call[1])).toEqual([
      "Fetch.continueRequest",
      "Fetch.continueRequest",
      "Fetch.fulfillRequest",
    ]);
    expect(cmd.mock.calls[2]?.[2]?.responseHeaders).toContainEqual({
      name: "Access-Control-Max-Age",
      value: "0",
    });
    expect(interceptor.temporary.describe(7)[0]?.remaining).toBe(1);
  });

  it("expires overrides after ten minutes and never advances the saved sequence during temporary hits", async () => {
    vi.useFakeTimers();
    const { interceptor, paused } = setupInterceptor();
    const rule = createRule();
    rule.variants = [{ id: "error", name: "Error", response: { ...rule.response, statusCode: 500 } }];
    rule.sequence = ["error", "default"];
    interceptor.installTab(1, [rule]);
    interceptor.temporary.install(1, rule, "tenMinutes");
    interceptor.temporary.install(2, rule, "session");
    await interceptor.handlePausedRequest({ tabId: 1 }, 1, paused);
    expect(interceptor.inspectTab(1, paused.request).rules).toMatchObject([
      { temporary: true },
      { shadowed: true, variantId: "error" },
    ]);
    await vi.advanceTimersByTimeAsync(600_001);
    expect(interceptor.temporary.describe(1)).toEqual([]);
    expect(interceptor.temporary.describe(2)).toHaveLength(1);
    expect(interceptor.inspectTab(1, paused.request).rules[0]?.variantId).toBe("error");
    interceptor.releaseTab(2);
    expect(interceptor.temporary.describe(2)).toEqual([]);
  });
});
