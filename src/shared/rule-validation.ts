import {
  HTTP_METHODS,
  type DiscoveredResponseSnapshot,
  type HeaderMap,
  type MockResponse,
  type ResponseVariant,
  type MockRule,
} from "./types";

import { isNullableString, isRecord } from "./value-guards";
import { renderDynamicJson } from "../domain/dynamic-json";
import { normalizeEdits } from "../domain/json-patch";

const HTTP_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export class InvalidMockRuleError extends Error {}

export function normalizeMockRule(value: unknown): MockRule {
  if (typeof value !== "object" || value === null) {
    throw new InvalidMockRuleError("规则必须是对象");
  }
  const rule = value as Partial<MockRule>;
  if (typeof rule.match !== "object" || rule.match === null) {
    throw new InvalidMockRuleError("规则匹配条件无效");
  }
  const match = rule.match as Partial<MockRule["match"]>;
  const response = normalizeMockResponse(rule.response);
  const source = rule.source as Partial<MockRule["source"]> | undefined;

  if (typeof rule.id !== "string" || rule.id.trim().length === 0) {
    throw new InvalidMockRuleError("规则 ID 无效");
  }
  if (typeof rule.name !== "string") {
    throw new InvalidMockRuleError("规则名称无效");
  }
  if (typeof rule.enabled !== "boolean") {
    throw new InvalidMockRuleError("规则启用状态无效");
  }
  const method = HTTP_METHODS.find((candidate) => candidate === match.method);
  if (method === undefined) {
    throw new InvalidMockRuleError("规则 Method 无效");
  }
  const variants = normalizeVariants(rule.variants);
  if (method === "HEAD" && (response.edits || variants.some((item) => item.response.edits))) {
    throw new InvalidMockRuleError("HEAD 请求没有响应体，无法局部修改");
  }
  const url = typeof match.url === "string" ? match.url.trim() : "";
  if (url.length === 0) throw new InvalidMockRuleError("规则 URL 不能为空");
  if (match.type !== "exact" && match.type !== "pattern" && match.type !== "regex") {
    throw new InvalidMockRuleError("规则匹配类型无效");
  }
  if (match.originMode !== "exact" && match.originMode !== "ignore") {
    throw new InvalidMockRuleError("规则 Origin 匹配模式无效");
  }
  if (match.queryMode !== "ignore" && match.queryMode !== "exact" && match.queryMode !== "subset")
    throw new InvalidMockRuleError("规则 Query 匹配模式无效");
  if (match.originMode === "exact" && getHttpUrl(url) === null) {
    throw new InvalidMockRuleError("精确 Origin 匹配需要完整的 HTTP 或 HTTPS URL");
  }
  if (typeof source !== "object" || source === null) {
    throw new InvalidMockRuleError("规则来源无效");
  }
  if (!isNullableString(source.requestUrl) || !isNullableString(source.requestId)) {
    throw new InvalidMockRuleError("规则来源字段无效");
  }
  if (
    typeof rule.createdAt !== "number" ||
    !Number.isFinite(rule.createdAt) ||
    typeof rule.updatedAt !== "number" ||
    !Number.isFinite(rule.updatedAt)
  )
    throw new InvalidMockRuleError("规则时间戳无效");

  if (
    rule.pageOrigin != null &&
    (typeof rule.pageOrigin !== "string" || getHttpUrl(rule.pageOrigin) !== `${rule.pageOrigin}/`)
  ) {
    throw new InvalidMockRuleError("页面作用域必须是 HTTP 或 HTTPS Origin");
  }
  if (rule.revision !== undefined && (!Number.isSafeInteger(rule.revision) || rule.revision < 0)) {
    throw new InvalidMockRuleError("规则版本无效");
  }
  return {
    id: rule.id.trim(),
    pageOrigin: rule.pageOrigin ?? null,
    revision: rule.revision ?? 0,
    variants,
    activeVariantId: normalizeVariantId(rule.activeVariantId ?? "default", variants),
    sequence: normalizeSequence(rule.sequence, variants),
    name: rule.name.trim() || `${method} ${url}`,
    enabled: rule.enabled,
    match: {
      method,
      url,
      type: match.type,
      originMode: match.originMode,
      queryMode: match.queryMode,
      ...(match.ignoredQueryKeys === undefined
        ? {}
        : { ignoredQueryKeys: normalizeStringList(match.ignoredQueryKeys) }),
      ...(match.headers === undefined ? {} : { headers: normalizeHeaders(match.headers) }),
      ...(match.bodyFields === undefined ? {} : { bodyFields: normalizeBodyFields(match.bodyFields) }),
    },
    response,
    source: {
      requestUrl: source.requestUrl,
      requestId: source.requestId,
      originalResponse: normalizeOriginalResponse(source.originalResponse),
    },
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
  };
}

function normalizeOriginalResponse(value: unknown): DiscoveredResponseSnapshot | null {
  if (value == null) return null;
  if (typeof value !== "object") throw new InvalidMockRuleError("原始响应快照无效");
  const snapshot = value as Partial<DiscoveredResponseSnapshot>;
  const body = snapshot.responseBody;
  if (
    typeof snapshot.networkRequestId !== "string" ||
    !(
      snapshot.statusCode === null ||
      (typeof snapshot.statusCode === "number" && Number.isInteger(snapshot.statusCode))
    ) ||
    !isNullableString(snapshot.contentType) ||
    !isNullableString(snapshot.error) ||
    !(
      snapshot.completedAt === null ||
      (typeof snapshot.completedAt === "number" && Number.isFinite(snapshot.completedAt))
    ) ||
    body == null ||
    typeof body !== "object" ||
    !(body.available === true
      ? typeof body.value === "string" && (body.encoding === "utf8" || body.encoding === "base64")
      : body.available === false &&
        [
          "recording-disabled",
          "debugger-body-not-available",
          "response-body-too-large",
          "binary-response-unsupported",
        ].includes(body.reason))
  )
    throw new InvalidMockRuleError("原始响应快照无效");
  return {
    ...structuredClone(snapshot as DiscoveredResponseSnapshot),
    responseHeaders: normalizeHeaders(snapshot.responseHeaders),
  };
}

export function tryNormalizeMockRule(value: unknown): MockRule | null {
  try {
    return normalizeMockRule(value);
  } catch {
    return null;
  }
}

export function normalizeHeaders(value: unknown): HeaderMap {
  if (!isRecord(value)) {
    throw new InvalidMockRuleError("响应 Headers 无效");
  }
  const entries: [string, string][] = [];
  const normalizedNames = new Set<string>();
  for (const [rawName, headerValue] of Object.entries(value)) {
    if (typeof headerValue !== "string") {
      throw new InvalidMockRuleError(`Header 值无效：${rawName}`);
    }
    const name = rawName.trim();
    if (name.length === 0) throw new InvalidMockRuleError("Header 名称不能为空");
    if (!HTTP_HEADER_NAME.test(name)) {
      throw new InvalidMockRuleError(`Header 名称无效：${rawName}`);
    }
    const normalizedName = name.toLowerCase();
    if (normalizedNames.has(normalizedName)) {
      throw new InvalidMockRuleError(`Header 名称重复：${name}`);
    }
    if (hasInvalidHeaderValue(headerValue)) {
      throw new InvalidMockRuleError(`Header 值包含非法控制字符：${name}`);
    }
    normalizedNames.add(normalizedName);
    entries.push([name, headerValue]);
  }
  return Object.fromEntries(entries);
}

function hasInvalidHeaderValue(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if ((code < 32 && code !== 9) || code === 127) return true;
  }
  return false;
}

export function getHttpUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function normalizeMockResponse(value: unknown): MockResponse {
  if (typeof value !== "object" || value === null) throw new InvalidMockRuleError("响应无效");
  const response = value as Partial<MockResponse>;
  if (
    typeof response?.statusCode !== "number" ||
    !Number.isInteger(response.statusCode) ||
    response.statusCode < 100 ||
    response.statusCode > 599
  )
    throw new InvalidMockRuleError("状态码必须是 100 到 599 之间的整数");
  if (typeof response.body !== "string") {
    throw new InvalidMockRuleError("响应 Body 无效");
  }
  if (response.bodyType !== "json" && response.bodyType !== "text") {
    throw new InvalidMockRuleError("响应 Body 类型无效");
  }
  if (response.bodySource !== "captured" && response.bodySource !== "manual") {
    throw new InvalidMockRuleError("响应 Body 来源无效");
  }
  if (response.bodyType === "json") {
    try {
      JSON.parse(response.body);
    } catch (cause: unknown) {
      throw new InvalidMockRuleError(cause instanceof Error ? `JSON 无效：${cause.message}` : "JSON 无效");
    }
  }

  if (
    response.delayMs !== undefined &&
    (!Number.isInteger(response.delayMs) || response.delayMs < 0 || response.delayMs > 30000)
  ) {
    throw new InvalidMockRuleError("延迟必须是 0 到 30000 毫秒之间的整数");
  }
  if (response.failure != null && !["Failed", "TimedOut", "ConnectionReset"].includes(response.failure)) {
    throw new InvalidMockRuleError("网络失败类型无效");
  }
  if (response.edits !== undefined && (response.bodyType !== "json" || response.failure != null)) {
    throw new InvalidMockRuleError("仅可局部修改正常返回的 JSON 响应");
  }
  if (response.dynamic !== undefined && typeof response.dynamic !== "boolean")
    throw new InvalidMockRuleError("动态响应设置无效");
  if (response.dynamic) {
    if (response.bodyType !== "json" || response.edits)
      throw new InvalidMockRuleError("动态字段仅支持整包 JSON 替换");
    renderDynamicJson(response.body, { count: 1, now: 0, uuid: () => "", url: "/" });
  }
  return {
    ...(response.dynamic ? { dynamic: true } : {}),
    ...(response.edits === undefined ? {} : { edits: normalizeEdits(response.edits) }),
    statusCode: response.statusCode,
    headers: normalizeHeaders(response.headers),
    body: response.body,
    bodyType: response.bodyType,
    bodySource: response.bodySource,
    delayMs: response.delayMs ?? 0,
    failure: response.failure ?? null,
  };
}

function normalizeVariants(value: unknown): ResponseVariant[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20)
    throw new InvalidMockRuleError("每条规则最多保存 20 个响应变体");
  const ids = new Set<string>(["default"]);
  return value.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) throw new InvalidMockRuleError("响应变体无效");
    const variant = entry as Partial<ResponseVariant>;
    if (
      typeof variant.id !== "string" ||
      !variant.id ||
      ids.has(variant.id) ||
      typeof variant.name !== "string" ||
      !variant.name.trim()
    ) {
      throw new InvalidMockRuleError("响应变体名称或 ID 无效 / 重复");
    }
    ids.add(variant.id);
    return { id: variant.id, name: variant.name.trim(), response: normalizeMockResponse(variant.response) };
  });
}

function normalizeVariantId(id: unknown, variants: ResponseVariant[]): string {
  if (typeof id !== "string" || (id !== "default" && !variants.some((variant) => variant.id === id))) {
    throw new InvalidMockRuleError("选择的响应变体不存在");
  }
  return id;
}

function normalizeSequence(value: unknown, variants: ResponseVariant[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) throw new InvalidMockRuleError("响应序列最多 50 步");
  return value.map((id: unknown) => normalizeVariantId(id, variants));
}

function normalizeStringList(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    !value.every((item: unknown) => typeof item === "string" && item.length <= 200)
  ) {
    throw new InvalidMockRuleError("参数列表无效");
  }
  return [...new Set(value as string[])].filter((value) => value.length > 0);
}

function normalizeBodyFields(value: unknown): Record<string, string | number | boolean | null> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new InvalidMockRuleError("Body 条件必须是 JSON 对象");
  for (const [path, expected] of Object.entries(value)) {
    if (
      !path.startsWith("/") ||
      (expected !== null &&
        typeof expected !== "string" &&
        typeof expected !== "boolean" &&
        !(typeof expected === "number" && Number.isFinite(expected)))
    ) {
      throw new InvalidMockRuleError("Body 条件使用 JSON Pointer 路径，值必须是字符串、数字、布尔或 null");
    }
  }
  return value as Record<string, string | number | boolean | null>;
}
