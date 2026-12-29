import { describe, expect, it } from "vitest";
import { formatJsonIfFits, formatJsonSource } from "./format-json";

describe("JSON body formatting", () => {
  it("preserves exact number tokens, duplicate keys, ordering, and string escapes", () => {
    const source = String.raw`{"k":9007199254740993,"k":1.200e+40,"1":"a \"} ,: [ \u0000","arr":[null,true,false,{},[]]}`;
    const result = formatJsonSource(source);
    expect(result).toContain('"k": 9007199254740993,');
    expect(result).toContain('"k": 1.200e+40,');
    expect(result).toContain(String.raw`"a \"} ,: [ \u0000"`);
    expect(JSON.parse(result)).toEqual(JSON.parse(source));
    expect(formatJsonSource(result)).toBe(result);
  });
  it("keeps a near-limit UTF-8 response editable even when indentation would not fit", () => {
    const value = '{"v":"' + "你".repeat(666663) + '"}';
    expect(formatJsonIfFits(value)).toBe(value);
    expect(() => formatJsonSource(value)).toThrow("格式化后内容过大");
  });
  it("rejects invalid input and limits indentation expansion", () => {
    expect(() => formatJsonSource('{"ok":}')).toThrow();
    expect(() => formatJsonSource("[".repeat(200) + "]".repeat(200))).toThrow("格式化后内容过大");
  });
});
