import { parseTree, pointer, serializeTree, type JsonNode } from "./json-patch";
import type { ValueDifference } from "./response-diff";

export function diffBody(before: string, after: string, limit = 200, missing = "（不存在）") {
  const changes: ValueDifference[] = [];
  const text = (node?: JsonNode) => (node ? short(serializeTree(node)) : missing);
  const walk = (a: JsonNode | undefined, b: JsonNode | undefined, path: string) => {
    if (changes.length > limit) return;
    if (a && b && a.kind === b.kind) {
      if (!a.raw && !b.raw) {
        const left = new Map(a.children);
        const right = new Map(b.children);
        for (const key of new Set([...left.keys(), ...right.keys()])) {
          walk(left.get(key), right.get(key), path + pointer(key));
          if (changes.length > limit) break;
        }
        return;
      }
      if (a.raw === b.raw || (a.kind === "string" && JSON.parse(a.raw) === JSON.parse(b.raw))) return;
    }
    changes.push({ path: path || "/", before: text(a), after: text(b) });
  };
  if (before !== after) {
    try {
      walk(parseTree(before), parseTree(after), "");
    } catch {
      changes.push({ path: "/", before: short(before), after: short(after) });
    }
  }
  return { changes: changes.slice(0, limit), truncated: changes.length > limit };
}

function short(value: string) {
  return value.length > 2000 ? value.slice(0, 2000) + "…" : value;
}

/** Infer structure from all samples. Do not include examples or run any code. */
export function generateResponseType(source: string): string {
  let fields = 0;
  function infer(nodes: JsonNode[], depth: number): string {
    if (depth > 24 || fields > 2000) throw new Error("结构过大，无法生成可读类型");
    const types = new Set(nodes.map((node) => node.kind));
    const indent = "  ".repeat(depth);
    const names = [...types].map((type) => {
      if (type === "array") {
        const items = nodes
          .filter((node) => node.kind === type)
          .flatMap((node) => node.children.map(([, child]) => child));
        return "Array<" + infer(items, depth + 1) + ">";
      }
      if (type !== "object") return type;
      const objects = nodes.filter((node) => node.kind === type);
      const gathered = new Map<string, JsonNode[]>();
      for (const object of objects) {
        for (const [key, value] of object.children) {
          const group = gathered.get(key);
          if (group) group.push(value);
          else {
            if (++fields > 2000) throw new Error("字段太多，无法生成可读类型");
            gathered.set(key, [value]);
          }
        }
      }
      if (!gathered.size) return "Record<string, unknown>";
      const entries = [...gathered].map(([key, values]) => {
        const name = /^[$A-Z_a-z][$\w]*$/.test(key) ? key : JSON.stringify(key);
        return (
          indent +
          "  " +
          name +
          (values.length < objects.length ? "?" : "") +
          ": " +
          infer(values, depth + 1) +
          ";"
        );
      });
      return "{\n" + entries.join("\n") + "\n" + indent + "}";
    });
    return names.join(" | ") || "unknown";
  }
  return "export type ApiResponse = " + infer([parseTree(source)], 0) + ";";
}
