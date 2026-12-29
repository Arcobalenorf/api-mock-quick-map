import { describe, expect, it } from "vitest";
import { createRequest } from "../test/fixtures";
import { createReplay, recordedResponse } from "./replay";

const options = {
  pageOrigin: "https://example.com",
  name: "  Order status  ",
  timing: false,
  now: 500,
  variantName: (step: number, status: string | number) => "Call " + step + " · " + status,
};

describe("building a replay from the request log", () => {
  it("orders ties oldest first and reuses repeated responses without changing the source", () => {
    const first = createRequest("first", 1, '{"ok":true}');
    const second = { ...createRequest("second", 1, "{}"), statusCode: 503 };
    const third = createRequest("third", 2, '{"ok":true}');
    const input = [third, second, first];
    const {
      rules: [rule],
      scenarios: [scene],
    } = createReplay(input, options);
    expect(input[0]).toBe(third);
    expect(rule).toMatchObject({ createdAt: 500, enabled: false, response: { statusCode: 200, delayMs: 0 } });
    const variant = rule?.variants?.[0];
    if (!rule || !variant) throw new Error("Replay should include an alternate response");
    expect(rule.variants).toHaveLength(1);
    expect(variant.name).toBe("Call 2 · 503");
    expect(rule.sequence).toEqual(["default", variant.id, "default"]);
    expect(scene).toMatchObject({ strict: true, name: "Order status", updatedAt: 500 });
  });

  it("keeps the GraphQL operation but excludes private request fields and unrelated response headers", () => {
    const call = {
      ...createRequest("query", 90_000, '{"id":9223372036854775807}'),
      startedAt: 0,
      operationName: "GetUser",
      requestBody: '{"note":"not for replay"}',
      requestHeaders: { "X-Internal": "request-only" },
      responseHeaders: { "Set-Cookie": "response-only" },
    };
    const bundle = createReplay([call], { ...options, timing: true });
    expect(bundle.rules[0]?.match.bodyFields).toEqual({ "/operationName": "GetUser" });
    expect(bundle.rules[0]?.response).toMatchObject({ body: '{"id":9223372036854775807}', delayMs: 30_000 });
    expect(JSON.stringify(bundle)).not.toMatch(/request-only|response-only|not for replay/);
  });

  it("rejects empty, oversized and mixed-tab selections", () => {
    const call = createRequest("a", 1, "{}");
    expect(() => createReplay([], options)).toThrow("1–50");
    expect(() => createReplay(Array(51).fill(call), options)).toThrow("1–50");
    expect(() => createReplay([call, { ...call, tabId: 2 }], options)).toThrow("同一标签页");
  });

  it("keeps malformed JSON as text and reproduces a timeout without copying a body", () => {
    const call = createRequest("api", 20, "{");
    expect(recordedResponse(call, true)).toMatchObject({ bodyType: "text", body: "{", delayMs: 5 });
    expect(recordedResponse({ ...call, error: "net::ERR_TIMED_OUT" }, false)).toMatchObject({
      body: "",
      failure: "TimedOut",
      delayMs: 0,
    });
  });
});
