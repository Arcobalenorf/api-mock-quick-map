import { describe, expect, it } from "vitest";
import { diffJson } from "./response-diff";

describe("response diff", () => {
  it("distinguishes missing values from null and escapes JSON Pointer paths", () => {
    expect(diffJson({ "a/b": null, "~": 1 }, { "a/b": 2 }).changes).toEqual([
      { path: "/a~1b", before: "null", after: "2" },
      { path: "/~0", before: "1", after: "（不存在）" },
    ]);
  });
  it("ignores object key order and tracks array index changes", () => {
    expect(diffJson({ a: 1, b: [1, 2] }, { b: [1, 3], a: 1 }).changes).toEqual([
      { path: "/b/1", before: "2", after: "3" },
    ]);
  });
  it("bounds large diffs", () => {
    expect(diffJson([1, 2, 3], [4, 5, 6], 2)).toMatchObject({
      truncated: true,
      changes: [{ path: "/0" }, { path: "/1" }],
    });
  });
});
