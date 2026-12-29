// Keep the original tokens so large integer IDs and decimal strings survive edits.
export interface JsonNode {
  kind: "object" | "array" | "string" | "boolean" | "number" | "null";
  raw: string;
  children: [string, JsonNode][];
}

export interface FieldEdit {
  op: "replace" | "add" | "remove" | "append";
  path: string;
  value?: string; // JSON source, including quotes for strings
  all?: boolean; // * at array levels only
}

const LIMIT = 2_000_000;
const encoder = new TextEncoder();
function checkSize(value: string) {
  const bytes = value.length > LIMIT ? value.length : encoder.encode(value).length;
  if (bytes > LIMIT) throw new Error("JSON 超过 2 MB");
  return bytes;
}

export function parseTree(source: string): JsonNode {
  return readTree(source).node;
}

function readTree(source: string) {
  const bytes = checkSize(source);
  let height = 0;
  try {
    JSON.parse(source);
  } catch {
    throw new Error("请提供有效的 JSON");
  }
  const tokens = source.matchAll(/"(?:[^"\\]|\\.)*"|[^\s"{}[\],:]+|[{}[\],:]/g);
  const next = (): string => tokens.next().value?.[0] ?? "";
  let count = 0;
  function parse(token: string, depth: number): JsonNode {
    height = Math.max(height, depth);
    if (depth > 100 || ++count > 100_000) throw new Error("结构过大或嵌套过深，请使用代码编辑");
    if (token !== "{" && token !== "[") {
      const kind =
        token[0] === '"'
          ? "string"
          : token === "null"
            ? "null"
            : token === "true" || token === "false"
              ? "boolean"
              : "number";
      return { kind, raw: token, children: [] };
    }
    const object = token === "{";
    const children: JsonNode["children"] = [];
    const names = new Set<string>();
    let part = next();
    while (part && part !== "}" && part !== "]") {
      const key = object ? (JSON.parse(part) as string) : String(children.length);
      if (object) {
        if (names.has(key)) throw new Error("存在重复字段，无法安全定位，请使用代码编辑");
        names.add(key);
        next();
        part = next();
      }
      children.push([key, parse(part, depth + 1)]);
      part = next();
      if (part === ",") part = next();
    }
    return { kind: object ? "object" : "array", raw: "", children };
  }
  const node = parse(next(), 0);
  return { node, count, height, bytes };
}

export function serializeTree(node: JsonNode): string {
  if (node.raw) return node.raw;
  return node.kind === "array"
    ? "[" + node.children.map(([, value]) => serializeTree(value)).join(",") + "]"
    : "{" +
        node.children.map(([key, value]) => JSON.stringify(key) + ":" + serializeTree(value)).join(",") +
        "}";
}

export function pointer(key: string) {
  return "/" + key.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function normalizeEdits(value: unknown): FieldEdit[] {
  return Array.from(prepareEdits(value), (item) => item.edit);
}

function* prepareEdits(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error("请配置 1–100 项字段修改");
  checkSize(JSON.stringify(value));
  for (const item of value as FieldEdit[]) {
    if (
      !item ||
      !["replace", "add", "remove", "append"].includes(item.op) ||
      typeof item.path !== "string" ||
      item.path.length > 4096 ||
      /~(?![01])/.test(item.path) ||
      !(item.path.startsWith("/") || (item.path === "" && ["replace", "append"].includes(item.op))) ||
      item.path.split("/").length > 101
    )
      throw new Error("无效的字段操作或 JSON Pointer 路径");
    const edit: FieldEdit = { path: item.path, op: item.op };
    if (item.all === true) edit.all = true;
    if (item.op !== "remove") {
      if (typeof item.value !== "string") throw new Error("缺少 JSON 值");
      edit.value = item.value;
    }
    yield { edit, template: edit.value === undefined ? null : readTree(edit.value) };
  }
}

// Mutable containers must never be shared between different wildcard matches.
function copyValue(node: JsonNode): JsonNode {
  return node.raw
    ? node
    : { ...node, children: node.children.map(([key, child]) => [key, copyValue(child)]) };
}

function countNodes(node: JsonNode): number {
  let total = 1;
  for (const [, child] of node.children) total += countNodes(child);
  return total;
}

export function applyEdits(source: string, edits: FieldEdit[]): string {
  let root = parseTree(source);
  let work = 0;
  // Budget the total expansion before copying, including repeated UTF-8 keys.
  let added = 0;
  let addedNodes = 0;
  for (const { edit, template } of prepareEdits(edits)) {
    const parts = edit.path
      .split("/")
      .slice(1)
      .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    const missing = () => new Error("字段不存在或类型不适用 " + (edit.path || "根节点"));
    const keyBytes = edit.op === "add" ? encoder.encode(JSON.stringify(parts.at(-1))).length + 2 : 0;
    const value = () => {
      if (!template) throw missing();
      added += template.bytes + keyBytes + (edit.op === "append" ? 1 : 0);
      if (added > LIMIT) throw new Error("批量修改超过 2 MB");
      addedNodes += template.count;
      if (addedNodes > 100_000 || parts.length + template.height + Number(edit.op === "append") > 100) {
        throw new Error("修改后结构过大或嵌套过深");
      }
      return copyValue(template.node);
    };
    const visit = (node: JsonNode, index: number): JsonNode => {
      if (++work > 250_000) throw new Error("批量操作过多");
      if (index === parts.length) {
        if (edit.op === "replace") return value();
        if (edit.op !== "append" || node.kind !== "array") throw missing();
        node.children.push([String(node.children.length), value()]);
        return node;
      }
      const key = parts[index];
      if (key === undefined) throw missing();
      if (edit.all && node.kind === "array" && key === "*") {
        if (index === parts.length - 1 && edit.op === "remove") node.children.length = 0;
        else for (const child of node.children) child[1] = visit(child[1], index + 1);
        return node;
      }
      const at = node.children.findIndex(([name]) => name === key);
      const entry = node.children[at];
      if (index === parts.length - 1 && edit.op === "add") {
        if (node.kind !== "object") throw missing();
        if (entry) throw new Error("字段已存在 " + edit.path);
        node.children.push([key, value()]);
      } else if (!entry) throw missing();
      else if (index === parts.length - 1 && edit.op === "remove") {
        node.children.splice(at, 1);
        if (node.kind === "array")
          node.children.forEach((entry, i) => {
            entry[0] = String(i);
          });
      } else {
        entry[1] = visit(entry[1], index + 1);
      }
      return node;
    };
    root = visit(root, 0);
  }
  if (countNodes(root) > 100_000) throw new Error("修改后结构过大");
  const result = serializeTree(root);
  checkSize(result);
  return result;
}
