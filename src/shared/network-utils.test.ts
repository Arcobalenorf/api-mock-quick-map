import { describe, expect, it } from "vitest";
import { createDedupeKey, getDisplayUrl, shouldKeepRequest, toHttpMethod } from "./network-utils";

describe("network utilities", () => {
  it("accepts the required HTTP methods", () => {
    expect(toHttpMethod("patch")).toBe("PATCH");
    expect(toHttpMethod("OPTIONS")).toBe("OPTIONS");
    expect(toHttpMethod("head")).toBe("HEAD");
    expect(toHttpMethod("TRACE")).toBeNull();
  });

  it("keeps query variants isolated and canonicalizes parameter ordering", () => {
    expect(createDedupeKey("GET", "https://example.com/api/users?page=1")).not.toBe(
      createDedupeKey("GET", "https://example.com/api/users?page=2"),
    );
    expect(createDedupeKey("GET", "https://example.com/api/users?b=2&a=1")).toBe(
      createDedupeKey("GET", "https://example.com/api/users?a=1&b=2"),
    );
    expect(getDisplayUrl("https://example.com/api/users?page=2")).toBe("/api/users?page=2");
  });

  it("keeps explicit HTTP fetch/XHR even with an asset suffix", () => {
    expect(shouldKeepRequest("xmlhttprequest", "https://example.com/data", null)).toBe(true);
    expect(shouldKeepRequest("xmlhttprequest", "https://example.com/assets/logo.svg", "image/svg+xml")).toBe(
      true,
    );
    expect(shouldKeepRequest("xmlhttprequest", "data:text/plain,a", null)).toBe(false);
    expect(shouldKeepRequest("other", "https://example.com/favicon.ico", null)).toBe(false);
  });

  it("keeps JSON API requests classified as other", () => {
    expect(shouldKeepRequest("other", "https://example.com/rpc", "application/json")).toBe(true);
    expect(shouldKeepRequest("other", "https://example.com/video", "video/mp4")).toBe(false);
  });
});
