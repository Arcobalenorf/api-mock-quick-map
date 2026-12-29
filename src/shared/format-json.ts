// JSON.parse validates syntax. Reformat the source tokens, not the parsed
// values: server IDs may exceed Number.MAX_SAFE_INTEGER.
export function formatJsonSource(source: string): string {
  JSON.parse(source);
  const tokens = /"(?:[^"\\]|\\.)*"|[^\s"{}[\],:]+|[{}[\],:]/g;
  let result = "";
  let indent = "";
  let previous = "";
  for (const [token] of source.matchAll(tokens)) {
    const opening = previous === "{" || previous === "[";
    const closing = token === "}" || token === "]";
    if (closing) indent = indent.slice(2);
    if (opening !== closing || previous === ",") result += "\n" + indent;
    if (previous === ":") result += " ";
    result += token;
    if (token === "{" || token === "[") indent += "  ";
    if (indent.length > 256 || result.length > 4_000_000) throw new Error("格式化后内容过大，已保留原文");
    previous = token;
  }
  // A valid captured response must remain usable when indentation alone
  // would push it above the response/rule limit.
  if (new TextEncoder().encode(result).length > 2_000_000) throw new Error("格式化后内容过大，已保留原文");
  return result;
}

export function formatJsonIfFits(source: string): string {
  try {
    return formatJsonSource(source);
  } catch {
    return source;
  }
}
