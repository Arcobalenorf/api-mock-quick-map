import type { DiscoveredRequest, MockResponse, MockRule, MockScenario } from "../shared/types";
import { isJsonContentType } from "../shared/network-utils";
import { resolveScenario } from "./scenario";

// Capture the bytes the page actually saw. Never copy credentials, request
// headers, tokens from POST bodies, or Set-Cookie into a replay definition.
export function recordedResponse(request: DiscoveredRequest, timing: boolean): MockResponse {
  const delayMs =
    timing && request.completedAt !== null
      ? Math.min(30_000, Math.max(0, Math.round(request.completedAt - request.startedAt)))
      : 0;
  if (request.error)
    return {
      body: "",
      bodyType: "text",
      bodySource: "captured",
      headers: {},
      statusCode: 200,
      delayMs,
      failure: request.error.includes("TIMED_OUT")
        ? "TimedOut"
        : request.error.includes("CONNECTION_RESET")
          ? "ConnectionReset"
          : "Failed",
    };
  const statusCode = request.statusCode;
  if (!statusCode || !request.responseBody.available || request.responseBody.encoding !== "utf8") {
    throw new Error("缺少可回放的完整响应 · " + request.displayUrl);
  }
  if (statusCode >= 300 && statusCode < 400 && statusCode !== 304) throw new Error("重定向不支持回放");
  const body = request.responseBody.value;
  let json = false;
  if (isJsonContentType(request.contentType)) {
    try {
      JSON.parse(body);
      json = true;
    } catch {
      /* Replay invalid JSON exactly as text. */
    }
  }
  return {
    statusCode,
    body,
    bodyType: json ? "json" : "text",
    bodySource: "captured",
    delayMs,
    headers: { "Content-Type": request.contentType || "text/plain", "Cache-Control": "no-store" },
  };
}

interface ReplayOptions {
  pageOrigin: string;
  name: string;
  timing: boolean;
  now?: number;
  variantName: (step: number, status: string | number) => string;
}

export function createReplay(requests: readonly DiscoveredRequest[], options: ReplayOptions) {
  const { pageOrigin, name, timing, now = Date.now(), variantName } = options;
  if (!name.trim()) throw new Error("请输入场景名称");
  if (!requests.length || requests.length > 50) throw new Error("请选择 1–50 次调用");
  if (new Set(requests.map((row) => row.tabId)).size !== 1) throw new Error("只能使用同一标签页中的记录");
  const grouped = new Map<string, MockRule>();
  // The timeline lists newest first, so reverse before sorting to resolve ties.
  const calls = [...requests].reverse().sort((a, b) => a.startedAt - b.startedAt);
  for (const call of calls) {
    const result = recordedResponse(call, timing);
    const rule = grouped.get(call.dedupeKey);
    if (!rule) {
      const url = new URL(call.url);
      if (url.username || url.password) throw new Error("请勿保存包含登录凭据的链接");
      grouped.set(call.dedupeKey, {
        id: crypto.randomUUID(),
        enabled: false,
        pageOrigin,
        createdAt: now,
        updatedAt: now,
        name: [name.trim(), call.method, call.operationName || url.pathname].join(" · "),
        match: {
          method: call.method,
          url: call.url,
          type: "exact",
          originMode: "exact",
          queryMode: "exact",
          ...(call.operationName ? { bodyFields: { "/operationName": call.operationName } } : {}),
        },
        source: { requestUrl: null, requestId: null },
        response: result,
        variants: [],
        sequence: [],
      });
    } else {
      const variants = rule.variants!;
      const sequence = rule.sequence!;
      if (!sequence.length) sequence.push("default");
      const key = JSON.stringify(result);
      let id =
        JSON.stringify(rule.response) === key
          ? "default"
          : variants.find((variant) => JSON.stringify(variant.response) === key)?.id;
      if (!id) {
        if (variants.length >= 20) throw new Error("同一接口最多回放 21 个不同的响应，请减少选择");
        id = crypto.randomUUID();
        variants.push({
          id,
          name: variantName(sequence.length + 1, result.failure ?? result.statusCode),
          response: result,
        });
      }
      sequence.push(id);
    }
  }
  const rules = [...grouped.values()];
  const scenario: MockScenario = {
    id: crypto.randomUUID(),
    name: name.trim(),
    pageOrigin,
    strict: true,
    updatedAt: now,
    selections: rules.map((rule) => ({ ruleId: rule.id, variantId: "default" })),
  };
  resolveScenario(scenario, rules);
  return { format: "api-mock-bundle-v1", rules, scenarios: [scenario] };
}
