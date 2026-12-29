import { describe, expect, it } from "vitest";
import { patchResponse, validateLiveResponse } from "./live-response";
import { encodeUtf8AsBase64 } from "./mock-response";

describe("real response rebuild", () => {
  it("preserves repeated server headers, avoids inventing CORS, and drops transfer metadata", () => {
    const headers = [
      { name: "Content-Length", value: "9" },
      { name: "Content-Encoding", value: "gzip" },
      { name: "ETag", value: "old" },
      { name: "Cache-Control", value: "public" },
      { name: "Vary", value: "Origin" },
      { name: "Vary", value: "Accept" },
    ];
    const patched = patchResponse(
      { responseStatusCode: 201, responseHeaders: headers },
      { body: encodeUtf8AsBase64('{"text":"猫"}'), base64Encoded: true },
      [{ op: "replace", path: "/text", value: '"你好"' }],
    );
    expect(patched.original).toBe('{"text":"猫"}');
    expect(patched.response).toEqual({
      body: encodeUtf8AsBase64('{"text":"你好"}'),
      responseCode: 201,
      responseHeaders: [headers[4], headers[5], { name: "Cache-Control", value: "no-store" }],
    });
  });

  it.each([204, 205, 206, 302, 304])("skips a missing or partial body (%s)", (status) => {
    expect(() => validateLiveResponse({ responseStatusCode: status })).toThrow();
  });
  it.each(["text/html", "text/event-stream", "application/json; charset=GBK"])(
    "rejects %s without reading the body",
    (type) => {
      expect(() =>
        validateLiveResponse({
          responseStatusCode: 200,
          responseHeaders: [{ name: "Content-Type", value: type }],
        }),
      ).toThrow();
    },
  );
});
