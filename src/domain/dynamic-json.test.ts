import { describe, expect, it } from "vitest";
import { dynamicTargets, renderDynamicJson } from "./dynamic-json";
import { normalizeMockResponse } from "../shared/rule-validation";

const context = {
  url: "https://app.test/api?page=13&v=%22%2C%22hidden%22%3Atrue",
  body: '{"rows":[{"code":9223372036854775807,"a/b":false}]}',
  count: 7,
  now: 1000,
  uuid: () => "sample-id",
};
describe("dynamic JSON values", () => {
  it("evaluates only full string values with a known source and retains their types", () => {
    const source =
      '{"{{count}}":"id-{{count}}","v":["{{timestamp}}","{{time}}","{{count}}","{{uuid}}","{{query:page}}","{{body:/rows/0/code}}","{{body:/rows/0/a~1b}}","{{other}}"]}';
    expect(renderDynamicJson(source, context)).toBe(
      '{"{{count}}":"id-{{count}}","v":[1000,"1970-01-01T00:00:01.000Z",7,"sample-id","13",9223372036854775807,false,"{{other}}"]}',
    );
  });
  it("does not inject JSON tokens or reflect an entire POST document", () => {
    const source = '{"v":"{{query:v}}","r":"{{body:/rows}}","s":"{{body:/absent}}","page":"{{query:other}}"}';
    expect(JSON.parse(renderDynamicJson(source, context))).toEqual({
      v: '","hidden":true',
      r: null,
      s: null,
      page: null,
    });
    expect(renderDynamicJson('"{{body:/a}}"', { ...context, body: "hi" })).toBe("null");
  });
  it("rejects dynamic mode on text and patch responses even on import", () => {
    const data = {
      body: "{}",
      bodyType: "json",
      bodySource: "manual",
      headers: {},
      statusCode: 200,
      dynamic: true,
    };
    expect(normalizeMockResponse(data).dynamic).toBe(true);
    expect(() => normalizeMockResponse({ ...data, bodyType: "text" })).toThrow("动态字段");
    expect(() => normalizeMockResponse({ ...data, edits: [{ op: "remove", path: "/name" }] })).toThrow(
      "动态字段",
    );
  });
  it("lists editable scalar pointers and bounds expanded data", () => {
    expect(dynamicTargets('{"a/b":[{"~v":null}]}')).toEqual([["/a~1b/0/~0v", "null"]]);
    expect(() => renderDynamicJson(JSON.stringify(Array(501).fill("{{count}}")), context)).toThrow("500");
  });
});
