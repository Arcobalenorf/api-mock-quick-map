import { describe, expect, it } from "vitest";
import type { MockRule } from "../shared/types";
import { createFulfillResponse } from "./mock-response";

const rule: MockRule = {
  id: "rule-1",
  name: "GET /api/user",
  enabled: true,
  match: {
    method: "GET",
    url: "https://example.com/api/user",
    type: "exact",
    originMode: "exact",
    queryMode: "ignore",
  },
  response: {
    statusCode: 202,
    headers: {
      "Content-Type": "application/json",
      "Content-Length": "999",
      "Content-Encoding": "gzip",
      "X-Mock": "yes",
    },
    body: '{"message":"你好"}',
    bodyType: "json",
    bodySource: "manual",
  },
  source: { requestUrl: null, requestId: null },
  createdAt: 1,
  updatedAt: 1,
};

describe("mock response fulfillment", () => {
  it("supplies a valid phrase for custom status codes accepted by the editor", () => {
    expect(createFulfillResponse({ ...rule, response: { ...rule.response, statusCode: 209 } })).toMatchObject(
      { responseCode: 209, responsePhrase: "Mock Response" },
    );
  });
  it("encodes UTF-8 bodies and removes transport-specific headers", () => {
    const response = createFulfillResponse(rule);
    expect(response.responseCode).toBe(202);
    expect(Buffer.from(response.body, "base64").toString("utf8")).toBe(rule.response.body);
    expect(response.responseHeaders).toEqual([
      { name: "Content-Type", value: "application/json" },
      { name: "X-Mock", value: "yes" },
      { name: "Cache-Control", value: "no-store" },
    ]);
  });
});
