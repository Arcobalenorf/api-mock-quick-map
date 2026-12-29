export interface ValueDifference {
  path: string;
  before: string;
  after: string;
}

/** Bounded structural diff; array indices and JSON Pointer escaping are explicit. */
export function diffJson(
  before: unknown,
  after: unknown,
  limit = 200,
  missing = "（不存在）",
): { changes: ValueDifference[]; truncated: boolean } {
  const changes: ValueDifference[] = [];
  let truncated = false;
  const visit = (left: unknown, right: unknown, path: string, depth: number): void => {
    if (Object.is(left, right)) return;
    if (changes.length >= limit) {
      truncated = true;
      return;
    }
    if (
      depth < 50 &&
      isContainer(left) &&
      isContainer(right) &&
      Array.isArray(left) === Array.isArray(right)
    ) {
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        visit(
          Object.hasOwn(left, key) ? left[key] : undefined,
          Object.hasOwn(right, key) ? right[key] : undefined,
          `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
          depth + 1,
        );
        if (truncated) break;
      }
      return;
    }
    changes.push({ path: path || "/", before: describe(left, missing), after: describe(right, missing) });
  };
  visit(before, after, "", 0);
  return { changes, truncated };
}

function isContainer(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function describe(value: unknown, missing: string): string {
  if (value === undefined) return missing;
  const text = JSON.stringify(value);
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}
