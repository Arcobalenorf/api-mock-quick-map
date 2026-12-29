import { beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkCapturePipeline } from "./network-capture-pipeline";
import type { NetworkRequestStore } from "./network-request-store";

beforeEach(() => {
  vi.stubGlobal("chrome", {
    debugger: { sendCommand: vi.fn() },
  });
});

describe("NetworkCapturePipeline document isolation", () => {
  it.each(["navigation", "removal"])("does not persist an old response body after %s", async (kind) => {
    let resolveBody: ((value: { body: string; base64Encoded: boolean }) => void) | undefined;
    vi.mocked(chrome.debugger.sendCommand).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBody = resolve;
        }),
    );
    const upsert = vi.fn(async () => []);
    const pipeline = new NetworkCapturePipeline(
      { upsert },
      {
        isCaptureEnabled: () => true,
        onStored: vi.fn(),
      },
    );
    const source = { tabId: 7 };

    pipeline.handleEvent(source, 7, "Network.requestWillBeSent", {
      requestId: "request-old",
      type: "Fetch",
      wallTime: 1,
      request: { method: "GET", url: "https://example.com/api/user", headers: {} },
    });
    pipeline.handleEvent(source, 7, "Network.responseReceived", {
      requestId: "request-old",
      response: {
        status: 200,
        headers: { "Content-Type": "application/json" },
        mimeType: "application/json",
      },
    });
    pipeline.handleEvent(source, 7, "Network.loadingFinished", { requestId: "request-old" });

    if (kind === "navigation") pipeline.beginDocument(7);
    else pipeline.releaseTab(7);
    resolveBody?.({ body: '{"old":true}', base64Encoded: false });
    await vi.waitFor(() => expect(chrome.debugger.sendCommand).toHaveBeenCalledOnce());
    await Promise.resolve();

    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("capture coverage", () => {
  function setup() {
    const onWarning = vi.fn();
    const upsert = vi.fn<NetworkRequestStore["upsert"]>(async () => []);
    const pipeline = new NetworkCapturePipeline(
      { upsert },
      {
        isCaptureEnabled: () => true,
        onStored: vi.fn(),
        onWarning,
      },
    );
    const source = { tabId: 7, sessionId: "worker" };
    const url = "https://api.test/v2/session.js";
    const emit = (name: string, data = {}) =>
      pipeline.handleEvent(source, 7, "Network." + name, { requestId: "a", ...data }, "worker");
    const start = (postData?: string) =>
      emit("requestWillBeSent", {
        type: "Fetch",
        request: { url, method: "POST", headers: { Authorization: "private" }, postData },
      });
    const respond = (mimeType = "application/json") => {
      emit("responseReceived", { response: { status: 200, mimeType, headers: { "Set-Cookie": "private" } } });
      emit("loadingFinished");
    };
    return { upsert, pipeline, url, emit, start, respond, onWarning };
  }

  it.each(["before", "after"])(
    "correlates a parent Fetch pause %s the worker Network event",
    async (order) => {
      const { upsert, pipeline, url, start, respond } = setup();
      if (order === "after") start();
      pipeline.markFulfilled(pipeline.markMocked({ tabId: 7 }, 7, "a", url));
      if (order === "before") start();
      respond();
      await vi.waitFor(() => expect(upsert).toHaveBeenCalledOnce());
      expect(upsert.mock.calls[0]?.[0]).toMatchObject({
        responseSource: "mock",
        context: "worker",
        transport: "Fetch",
      });
    },
  );

  it.each(["before", "after"])(
    "does not attach a parent's original response to an ambiguous worker when Fetch pauses %s both requests",
    async (order) => {
      const { upsert, pipeline, start, respond, url, onWarning } = setup();
      const mark = () =>
        pipeline.markFulfilled(
          pipeline.markMocked({ tabId: 7 }, 7, "a", url, {
            body: "unattributed response",
            headers: [],
          }),
        );
      const other = (event: string, params = {}) =>
        pipeline.handleEvent(
          { tabId: 7, sessionId: "other" },
          7,
          "Network." + event,
          { requestId: "a", ...params },
          "worker",
        );
      if (order === "before") mark();
      start();
      other("requestWillBeSent", { type: "Fetch", request: { url, method: "POST", headers: {} } });
      if (order === "after") mark();
      other("responseReceived", { response: { status: 200, mimeType: "application/json", headers: {} } });
      other("loadingFinished");
      respond();
      await vi.waitFor(() => expect(upsert).toHaveBeenCalledTimes(2));
      expect(onWarning).toHaveBeenCalledExactlyOnceWith(7, expect.stringContaining("Worker"));
      for (const [request] of upsert.mock.calls) {
        expect(request.patched).toBe(false);
        expect(request.appliedRule).toBeUndefined();
        expect(request.lastLiveResponse?.responseBody).not.toMatchObject({ value: "unattributed response" });
      }
    },
  );

  it.each(["navigation", "worker detach", "tab removal"])(
    "preserves new originals when an old body read finishes after %s and its ID was reused",
    async (event) => {
      const { upsert, pipeline, start, respond, url } = setup();
      let release: (() => void) | undefined;
      vi.mocked(chrome.debugger.sendCommand)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = () => resolve({ body: "old", base64Encoded: false });
            }),
        )
        .mockImplementationOnce(async () => ({ body: "changed", base64Encoded: false }));
      start();
      respond();
      if (event === "worker detach") pipeline.clearTabData(7, "worker");
      else if (event === "navigation") pipeline.beginDocument(7);
      else pipeline.releaseTab(7);
      start();
      pipeline.markFulfilled(
        pipeline.markMocked({ tabId: 7 }, 7, "a", url, { body: "original", headers: [] }),
      );
      if (!release) throw new Error("First body read should be pending");
      release();
      await Promise.resolve();
      respond();
      await vi.waitFor(() => expect(upsert).toHaveBeenCalledOnce());
      expect(upsert.mock.calls[0]?.[0]).toMatchObject({
        responseSource: "mock",
        patched: true,
        lastMockResponse: { responseBody: { value: "changed" } },
        lastLiveResponse: { responseBody: { value: "original" } },
      });
    },
  );

  it("reports live fallback when an early parent pause fails after worker Network starts", async () => {
    const { upsert, pipeline, start, respond, url } = setup();
    const key = pipeline.markMocked({ tabId: 7 }, 7, "a", url);
    start();
    pipeline.markFulfillFailed(key);
    respond();
    await vi.waitFor(() => expect(upsert).toHaveBeenCalledOnce());
    expect(upsert.mock.calls[0]?.[0]?.responseSource).toBe("network");
  });

  it("separates named GraphQL operations, decodes base64 text and preserves redaction", async () => {
    const { upsert, start, respond } = setup();
    vi.mocked(chrome.debugger.sendCommand).mockImplementation(async () => ({
      base64Encoded: true,
      body: btoa('{"ok":true}'),
    }));
    for (const name of ["User", "Orders"]) {
      start(JSON.stringify({ operationName: name }));
      respond("application/problem+json; charset=UTF-8");
      await Promise.resolve();
    }
    await vi.waitFor(() => expect(upsert).toHaveBeenCalledTimes(2));
    const [a, b] = upsert.mock.calls.map(([request]) => request);
    if (!a || !b) throw new Error("Both GraphQL requests should have been stored");
    expect(a.dedupeKey).not.toBe(b.dedupeKey);
    expect(a.requestHeaders.Authorization).toBe("[redacted]");
    expect(a.responseHeaders).toEqual({});
    expect(a.operationName).toBe("User");
    expect(a.responseBody).toMatchObject({ available: true, value: '{"ok":true}' });
  });

  it("does not decode binary as text", async () => {
    const { upsert, start, respond } = setup();
    vi.mocked(chrome.debugger.sendCommand).mockImplementation(async () => ({
      base64Encoded: true,
      body: "AAAA",
    }));
    start();
    respond("image/png");
    await vi.waitFor(() => expect(upsert).toHaveBeenCalledOnce());
    expect(upsert.mock.calls[0]?.[0]?.responseBody).toEqual({
      available: false,
      reason: "binary-response-unsupported",
    });
  });

  it("records redirect hops without leaking the first hop's Mock label or headers", async () => {
    const { upsert, start, respond, pipeline, url, emit } = setup();
    start();
    pipeline.markFulfilled(pipeline.markMocked({ tabId: 7 }, 7, "a", url));
    emit("requestWillBeSent", {
      type: "Fetch",
      redirectResponse: { status: 302, headers: { "Set-Cookie": "private" } },
      request: { url: "https://api.test/end", method: "GET", headers: {} },
    });
    respond();
    await vi.waitFor(() => expect(upsert).toHaveBeenCalledTimes(2));
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({
      responseSource: "mock",
      statusCode: 302,
      responseHeaders: {},
    });
    expect(upsert.mock.calls[1]?.[0]).toMatchObject({ responseSource: "network", statusCode: 200 });
  });
});
