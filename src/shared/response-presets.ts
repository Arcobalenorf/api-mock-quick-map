import type { MockResponse, TemporaryDuration } from "./types";

export const durations: Record<TemporaryDuration, string> = {
  once: "下一次",
  five: "接下来 5 次",
  tenMinutes: "10 分钟",
  session: "直到停止",
};

export const presets = {
  list: "空数组 []",
  object: "空对象 {}",
  null: "空值 null",
  empty: "204 无内容",
  401: "401 未登录",
  403: "403 无权限",
  404: "404 未找到",
  429: "429 限流",
  500: "500 服务异常",
  503: "503 不可用",
  delay: "延迟 3 秒",
  timeout: "超时失败",
  offline: "网络失败",
};

export type Preset = keyof typeof presets;
export function presetResponse(response: MockResponse, preset: string): MockResponse {
  if (!Object.hasOwn(presets, preset)) throw new Error("未知预设");
  if (preset === "delay") return { ...response, delayMs: 3000, failure: null };
  const status = Number(preset);
  const empty = preset === "empty";
  return {
    bodyType: empty ? "text" : "json",
    bodySource: "manual",
    body: empty
      ? ""
      : preset === "list"
        ? "[]"
        : preset === "null"
          ? "null"
          : status
            ? JSON.stringify({ code: status, message: presets[status as Preset].split(" ")[1] }, null, 2)
            : "{}",
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    statusCode: empty ? 204 : status || 200,
    delayMs: 0,
    failure: preset === "timeout" ? "TimedOut" : preset === "offline" ? "Failed" : null,
  };
}
