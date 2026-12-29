import type { MockRule, QueryMatchMode } from "../shared/types";

export function matchesRule(rule: MockRule, method: string, requestUrl: string): boolean {
  return rule.enabled && matchesRuleTarget(rule, method, requestUrl);
}

export function matchesRuleTarget(rule: MockRule, method: string, requestUrl: string): boolean {
  return explainTarget(rule, method, requestUrl).every((check) => check.matched);
}

export interface MatchCheck {
  missing?: boolean;
  field: string;
  matched: boolean;
  expected: string;
  actual: string;
}

export interface RequestContext {
  method: string;
  url: string;
  pageOrigin: string | null;
  headers?: Record<string, string>;
  body?: string | null;
}

export interface MatchExplanation {
  ruleId: string;
  matched: boolean;
  checks: MatchCheck[];
}

export function matchesPageScope(rule: MockRule, pageOrigin: string | null): boolean {
  return rule.pageOrigin == null || rule.pageOrigin === pageOrigin;
}

/** Editing also includes disabled rules, but must never guess among matches. */
export function findAssociatedRule(rules: readonly MockRule[], request: RequestContext): MockRule | null {
  const matches = rules.filter((rule) => matchesRequest(rule, request, false));
  return matches.length === 1 ? matches[0]! : null;
}

export function matchesRequest(rule: MockRule, request: RequestContext, enabledOnly = true): boolean {
  return (
    (!enabledOnly || rule.enabled) &&
    matchesPageScope(rule, request.pageOrigin) &&
    matchesRuleTarget(rule, request.method, request.url) &&
    evaluateConditions(rule, request).every((check) => check.actual === check.expected)
  );
}

/** The UI simulator and execution planner use exactly the same decision. */
export function explainRuleMatch(rule: MockRule, request: RequestContext): MatchExplanation {
  const checks: MatchCheck[] = [
    { field: "规则", matched: rule.enabled, expected: "启用", actual: rule.enabled ? "启用" : "关闭" },
    {
      field: "页面作用域",
      matched: matchesPageScope(rule, request.pageOrigin),
      expected: rule.pageOrigin ?? "所有页面（旧规则）",
      actual: request.pageOrigin ?? "未知页面",
    },
    ...explainTarget(rule, request.method, request.url),
    ...explainConditions(rule, request),
  ];
  return { ruleId: rule.id, matched: checks.every((check) => check.matched), checks };
}

function explainTarget(rule: MockRule, method: string, url: string): MatchCheck[] {
  const expected = parseMatchUrl(rule.match.url);
  const actual = parseMatchUrl(url);
  return [
    {
      field: "Method",
      matched: rule.match.method === method.toUpperCase(),
      expected: rule.match.method,
      actual: method.toUpperCase(),
    },
    {
      field: "匹配方式",
      matched: rule.match.type === "exact" || rule.match.type === "pattern",
      expected: "exact / pattern",
      actual: rule.match.type,
    },
    {
      field: "Path",
      matched:
        expected !== null &&
        actual !== null &&
        matchPath(expected.pathname, actual.pathname, rule.match.type),
      expected: expected?.pathname ?? "无效 URL",
      actual: actual?.pathname ?? "无效 URL",
    },
    {
      field: "API Origin",
      matched:
        expected !== null &&
        actual !== null &&
        (rule.match.originMode === "ignore" || (expected.absolute && expected.origin === actual.origin)),
      expected: rule.match.originMode === "ignore" ? "忽略" : (expected?.origin ?? "无效 URL"),
      actual: actual?.origin ?? "无效 URL",
    },
    {
      field: "Query",
      matched:
        expected !== null &&
        actual !== null &&
        matchesQuery(
          filteredQuery(expected.searchParams, rule),
          filteredQuery(actual.searchParams, rule),
          rule.match.queryMode,
        ),
      expected:
        rule.match.queryMode === "ignore"
          ? "忽略"
          : `${rule.match.queryMode === "subset" ? "包含" : "精确"} ${expected?.searchParams.toString() || "（空）"}`,
      actual: actual?.searchParams.toString() || "（空）",
    },
  ];
}

function matchPath(expected: string, actual: string, type: MockRule["match"]["type"]): boolean {
  if (type === "exact") return expected === actual;
  if (type !== "pattern") return false;
  const left = expected.split("/");
  const right = actual.split("/");
  return (
    left.length === right.length &&
    left.every((part, index) =>
      /^:[A-Za-z_][A-Za-z0-9_]*$/.test(part) ? right[index] !== "" : part === right[index],
    )
  );
}

function filteredQuery(params: URLSearchParams, rule: MockRule): URLSearchParams {
  const result = new URLSearchParams(params);
  for (const key of rule.match.ignoredQueryKeys ?? []) result.delete(key);
  return result;
}

interface ConditionValue {
  field: string;
  expected: unknown;
  actual: unknown;
  json: boolean;
}
const parsedBodies = new WeakMap<RequestContext, { raw: RequestContext["body"]; value: unknown }>();

function requestBody(request: RequestContext): unknown {
  const cached = parsedBodies.get(request);
  if (cached !== undefined && cached.raw === request.body) return cached.value;
  let value: unknown;
  try {
    value = JSON.parse(request.body ?? "");
  } catch {
    value = undefined;
  }
  parsedBodies.set(request, { raw: request.body, value });
  return value;
}

function evaluateConditions(rule: MockRule, request: RequestContext): ConditionValue[] {
  const checks: ConditionValue[] = [];
  for (const [name, expected] of Object.entries(rule.match.headers ?? {})) {
    const actual = Object.entries(request.headers ?? {}).find(
      ([key]) => key.toLowerCase() === name.toLowerCase(),
    )?.[1];
    checks.push({ field: `Header ${name}`, expected, actual, json: false });
  }
  const fields = Object.entries(rule.match.bodyFields ?? {});
  const body = fields.length === 0 ? undefined : requestBody(request);
  for (const [path, expected] of fields) {
    let actual: unknown = body;
    for (const part of path
      .slice(1)
      .split("/")
      .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))) {
      actual =
        typeof actual === "object" && actual !== null && Object.hasOwn(actual, part)
          ? (actual as Record<string, unknown>)[part]
          : undefined;
    }
    checks.push({ field: `Body ${path}`, expected, actual, json: true });
  }
  return checks;
}

function explainConditions(rule: MockRule, request: RequestContext): MatchCheck[] {
  return evaluateConditions(rule, request).map((check) => ({
    field: check.field,
    matched: check.actual === check.expected,
    ...(check.actual === undefined && { missing: true }),
    expected: describeCondition(check.expected, check.json),
    actual: describeCondition(check.actual, check.json),
  }));
}

function describeCondition(value: unknown, json: boolean): string {
  if (value === undefined) return "（缺失或 Body 不可用）";
  if (value !== null && typeof value === "object") return Array.isArray(value) ? "（数组）" : "（对象）";
  // Body predicates accept scalar values only. Never recursively stringify an
  // untrusted subtree just to explain why it does not match a scalar.
  const text = json
    ? JSON.stringify(typeof value === "string" ? value.slice(0, 2000) : value)
    : String(value).slice(0, 2000);
  return typeof value === "string" && value.length > 2000 ? `${text}…` : text;
}

export function createRuleMatchKey(rule: MockRule): string {
  const parsed = parseMatchUrl(rule.match.url);
  if (parsed === null || rule.match.type !== "exact") {
    return [
      rule.match.method,
      rule.match.type,
      rule.match.originMode,
      rule.match.queryMode,
      rule.match.url,
    ].join("|");
  }
  const origin = rule.match.originMode === "exact" && parsed.absolute ? parsed.origin : "*";
  const query = rule.match.queryMode === "ignore" ? "*" : canonicalizeQuery(parsed.searchParams);
  return [
    rule.match.method,
    rule.match.type,
    rule.match.originMode,
    origin,
    parsed.pathname,
    rule.match.queryMode,
    query,
  ].join("|");
}

export function rulesOverlap(left: MockRule, right: MockRule): boolean {
  if (left.pageOrigin != null && right.pageOrigin != null && left.pageOrigin !== right.pageOrigin)
    return false;
  if (left.match.method !== right.match.method || left.match.type === "regex" || right.match.type === "regex")
    return false;

  const leftUrl = parseMatchUrl(left.match.url);
  const rightUrl = parseMatchUrl(right.match.url);
  if (
    leftUrl === null ||
    rightUrl === null ||
    !pathsOverlap(left, right, leftUrl.pathname, rightUrl.pathname)
  )
    return false;

  for (const [key, value] of Object.entries(left.match.bodyFields ?? {})) {
    if (Object.hasOwn(right.match.bodyFields ?? {}, key) && right.match.bodyFields![key] !== value)
      return false;
  }
  for (const [key, value] of Object.entries(left.match.headers ?? {})) {
    const other = Object.entries(right.match.headers ?? {}).find(
      ([name]) => name.toLowerCase() === key.toLowerCase(),
    );
    if (other !== undefined && other[1] !== value) return false;
  }

  if (
    left.match.originMode === "exact" &&
    right.match.originMode === "exact" &&
    (!leftUrl.absolute || !rightUrl.absolute || leftUrl.origin !== rightUrl.origin)
  )
    return false;

  // Ignoring different keys broadens the intersection; reject conservatively.
  if (
    JSON.stringify(left.match.ignoredQueryKeys ?? []) !== JSON.stringify(right.match.ignoredQueryKeys ?? [])
  )
    return true;
  return queryRangesOverlap(
    filteredQuery(leftUrl.searchParams, left),
    left.match.queryMode,
    filteredQuery(rightUrl.searchParams, right),
    right.match.queryMode,
  );
}

function pathsOverlap(left: MockRule, right: MockRule, leftPath: string, rightPath: string): boolean {
  const a = leftPath.split("/");
  const b = rightPath.split("/");
  return (
    a.length === b.length &&
    a.every(
      (part, index) =>
        part === b[index] ||
        (left.match.type === "pattern" && /^:[A-Za-z_][A-Za-z0-9_]*$/.test(part) && b[index] !== "") ||
        (right.match.type === "pattern" && /^:[A-Za-z_][A-Za-z0-9_]*$/.test(b[index]!) && part !== ""),
    )
  );
}

interface ParsedMatchUrl {
  absolute: boolean;
  origin: string;
  pathname: string;
  searchParams: URLSearchParams;
}

function parseMatchUrl(url: string): ParsedMatchUrl | null {
  try {
    const parsed = new URL(url, "https://extension.invalid");
    return {
      absolute: parsed.origin !== "https://extension.invalid",
      origin: parsed.origin,
      pathname: parsed.pathname,
      searchParams: parsed.searchParams,
    };
  } catch {
    return null;
  }
}

function matchesQuery(expected: URLSearchParams, actual: URLSearchParams, mode: QueryMatchMode): boolean {
  if (mode === "ignore") {
    return true;
  }
  if (mode === "exact") {
    return canonicalizeQuery(expected) === canonicalizeQuery(actual);
  }

  const actualEntries = queryEntries(actual);
  for (const [name, expectedValues] of queryEntries(expected)) {
    const remainingActualValues = [...(actualEntries.get(name) ?? [])];
    for (const expectedValue of expectedValues) {
      const index = remainingActualValues.indexOf(expectedValue);
      if (index < 0) return false;
      remainingActualValues.splice(index, 1);
    }
  }
  return true;
}

function queryRangesOverlap(
  left: URLSearchParams,
  leftMode: QueryMatchMode,
  right: URLSearchParams,
  rightMode: QueryMatchMode,
): boolean {
  if (leftMode === "ignore" || rightMode === "ignore") {
    return true;
  }
  if (leftMode === "exact" && rightMode === "exact") {
    return canonicalizeQuery(left) === canonicalizeQuery(right);
  }
  if (leftMode === "exact") {
    return matchesQuery(right, left, rightMode);
  }
  if (rightMode === "exact") {
    return matchesQuery(left, right, leftMode);
  }
  return true;
}

function canonicalizeQuery(params: URLSearchParams): string {
  return [...params.entries()]
    .sort(
      ([leftName, leftValue], [rightName, rightValue]) =>
        leftName.localeCompare(rightName) || leftValue.localeCompare(rightValue),
    )
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join("&");
}

function queryEntries(params: URLSearchParams): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const [name, value] of params) {
    result.set(name, [...(result.get(name) ?? []), value]);
  }
  return result;
}
