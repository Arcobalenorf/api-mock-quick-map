import { parseTree, pointer, serializeTree, type JsonNode } from "./json-patch";

export const dynamicSources = {
  timestamp: "当前时间戳（毫秒）",
  time: "ISO 时间",
  uuid: "随机 UUID",
  count: "第几次命中",
  query: "Query 参数",
  body: "请求 JSON 字段",
};
export type DynamicSource = keyof typeof dynamicSources;
export interface DynamicContext {
  url: string;
  body?: string | null;
  count: number;
  now: number;
  uuid: () => string;
}

export function dynamicTargets(source: string): [string, string][] {
  const root = parseTree(source);
  const targets: [string, string][] = [];
  const visit = (node: JsonNode, path: string) => {
    if (targets.length >= 500) return;
    if (node.raw) targets.push([path, node.raw.slice(0, 50)]);
    else for (const [name, child] of node.children) visit(child, path + pointer(name));
  };
  visit(root, "");
  return targets;
}

function resolveField(node: JsonNode | null, path: string) {
  if (!node || !path.startsWith("/") || path.length > 1024) return "null";
  let cursor = node;
  for (const part of path.slice(1).split("/")) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    const entry = cursor.children.find(([name]) => name === key);
    if (!entry) return "null";
    cursor = entry[1];
  }
  // Only transfer a single scalar, never an entire request object.
  return cursor.raw || "null";
}

/** Opt-in, whole-string substitutions. No evaluation and no interpolation in keys. */
export function renderDynamicJson(source: string, context: DynamicContext) {
  const root = parseTree(source);
  let query: URLSearchParams | undefined;
  let request: JsonNode | null | undefined;
  let replacements = 0;
  let bytesLeft = 2_000_000;
  const resolve = (name: string): string => {
    if (name === "timestamp") return String(context.now);
    if (name === "time") return JSON.stringify(new Date(context.now).toISOString());
    if (name === "uuid") return JSON.stringify(context.uuid());
    if (name === "count") return String(context.count);
    if (name.startsWith("query:")) {
      query ??= new URL(context.url, "https://example.invalid").searchParams;
      return JSON.stringify(query.get(name.slice(6)));
    }
    if (name.startsWith("body:")) {
      if (request === undefined) {
        try {
          request = parseTree(context.body ?? "");
        } catch {
          request = null;
        }
      }
      return resolveField(request, name.slice(5));
    }
    return "null";
  };
  const encoder = new TextEncoder();
  const visit = (node: JsonNode) => {
    if (node.kind === "string" && node.raw.startsWith('"{{')) {
      const match = /^\{\{(timestamp|time|uuid|count|query:[^{}]+|body:\/[^{}]*)\}\}$/.exec(
        JSON.parse(node.raw),
      );
      if (match?.[1]) {
        if (++replacements > 500) throw new Error("最多设置 500 个动态字段");
        const value = resolve(match[1]);
        bytesLeft -= encoder.encode(value).byteLength;
        if (bytesLeft < 0) throw new Error("动态值过大");
        node.raw = value;
      }
    } else for (const [, child] of node.children) visit(child);
  };
  visit(root);
  const result = serializeTree(root);
  if (encoder.encode(result).byteLength > 2_000_000) throw new Error("生成的 JSON 超过 2 MB");
  return result;
}
