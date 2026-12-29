import { describe, expect, it } from "vitest";
import { applyEdits, normalizeEdits, parseTree, pointer, serializeTree } from "./json-patch";
import { diffBody, generateResponseType } from "./json-tools";
import { normalizeMockResponse } from "../shared/rule-validation";

describe("lossless JSON field edits", () => {
  const input = String.raw`{"id":9223372036854775807,"value":-0.00100e+8,"\/":"\\\"😃","nested":{"a/b~c":"\u0061"},"rows":[{"v":1},{"v":null}]}`;
  it("retains original numeric and string tokens and supports JSON Pointer escaping", () => {
    const edited = applyEdits(input, [
      { op: "replace", path: "/nested" + pointer("a/b~c"), value: '"你好"' },
    ]);
    expect(edited).toBe(input.replace('"\\u0061"', '"你好"').replace('"\\/"', '"/"'));
    expect(serializeTree(parseTree('  [ \n{},null, [true,false] , "x y"]'))).toBe(
      '[{},null,[true,false],"x y"]',
    );
  });
  it("applies array additions, removals, replacements and wildcard edits in order", () => {
    const edited = applyEdits(input, [
      { op: "append", path: "/rows", value: '{"v":true}' },
      { op: "remove", path: "/rows/0" },
      { op: "replace", path: "/rows/*/v", value: "42", all: true },
      { op: "add", path: "/rows/*/note", value: '"safe"', all: true },
      { op: "remove", path: "/rows/1/note" },
    ]);
    expect(JSON.parse(edited).rows).toEqual([{ v: 42, note: "safe" }, { v: 42 }]);
    expect(applyEdits("[1]", [{ op: "append", path: "", value: "2" }])).toBe("[1,2]");
  });
  it("bounds UTF-8 wildcard expansion, tree size and total depth before returning a result", () => {
    const many = JSON.stringify(Array.from({ length: 300 }, () => ({})));
    expect(() =>
      applyEdits(many, [{ op: "add", path: "/*/" + "格".repeat(3000), value: "0", all: true }]),
    ).toThrow("2 MB");
    expect(() =>
      applyEdits(many, [{ op: "replace", path: "/*", value: JSON.stringify(Array(400).fill(1)), all: true }]),
    ).toThrow("结构");
    expect(() =>
      applyEdits("[0]", [{ op: "replace", path: "/0", value: "[".repeat(100) + "1" + "]".repeat(100) }]),
    ).toThrow("嵌套");
  });
  it("keeps copies independent and clears array entries with a terminal wildcard", () => {
    expect(
      applyEdits("[1,2]", [
        { op: "replace", path: "/*", value: '{"values":[1]}', all: true },
        { op: "remove", path: "/0/values/*", all: true },
        { op: "append", path: "/1/values", value: "2" },
      ]),
    ).toBe('[{"values":[]},{"values":[1,2]}]');
  });
  it("handles special object keys as literal data", () => {
    const value = applyEdits('{"*":1,"":0}', [
      { op: "add", path: "/__proto__", value: '{"test":true}' },
      { op: "replace", path: "/*", value: "2" },
      { op: "replace", path: "/", value: "3" },
    ]);
    expect(value).toBe('{"*":2,"":3,"__proto__":{"test":true}}');
    expect(Object.hasOwn({}, "test")).toBe(false);
  });
  it("rejects missing or duplicate fields without exposing a partial result", () => {
    expect(() =>
      applyEdits('[{"a":1},{}]', [{ op: "replace", path: "/*/a", value: "2", all: true }]),
    ).toThrow("不存在");
    expect(() => applyEdits('{"a":1}', [{ op: "add", path: "/a", value: "2" }])).toThrow("已存在");
    expect(() => parseTree('{"a":1,"\\u0061":2}')).toThrow("重复");
    expect(() => parseTree("[".repeat(102) + "]".repeat(102))).toThrow("嵌套");
    expect(() => parseTree('"' + "你".repeat(700_000) + '"')).toThrow("2 MB");
  });
  it.each([
    [],
    [null],
    [{ op: "remove", path: "" }],
    [{ op: "foo", path: "/" }],
    [{ op: "replace", path: "/a~2", value: "2" }],
    [{ op: "add", path: "/k", value: "bad" }],
  ])("refuses invalid operations %j", (...items) => expect(() => normalizeEdits(items)).toThrow());
  it("refuses patches with failures and validates imported patch operations", () => {
    const data = {
      statusCode: 200,
      headers: {},
      body: "{}",
      bodyType: "json",
      bodySource: "manual",
      edits: [{ op: "remove", path: "/token" }],
    };
    expect(normalizeMockResponse(data).edits).toEqual(data.edits);
    expect(() => normalizeMockResponse({ ...data, edits: [] })).toThrow();
    expect(() => normalizeMockResponse({ ...data, failure: "TimedOut" })).toThrow();
    expect(() => normalizeMockResponse({ ...data, bodyType: "text" })).toThrow();
  });
});

describe("body tools", () => {
  it("compares long integers, equivalent string escapes and missing fields exactly", () => {
    expect(
      diffBody('{"v":9007199254740992,"x":"a"}', '{"v":9007199254740993,"x":"\\u0061","a/b":null}').changes,
    ).toEqual([
      { path: "/v", before: "9007199254740992", after: "9007199254740993" },
      { path: "/a~1b", before: "（不存在）", after: "null" },
    ]);
    expect(diffBody("1", "2", 0).truncated).toBe(true);
  });
  it("generates optional and heterogeneous types without including sample values", () => {
    const type = generateResponseType('[{"user-id":1,"nick":"private value","data":[]},{"user-id":null}]');
    expect(type).toContain('"user-id": number | null;');
    expect(type).toContain("nick?: string;");
    expect(type).toContain("data?: Array<unknown>;");
    expect(type).not.toContain("private value");
  });
});
