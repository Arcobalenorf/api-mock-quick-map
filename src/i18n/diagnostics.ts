import { currentLocale, t, uiLabel, type Message } from "./index";

// The background, domain layer and older saved diagnostics use the original
// messages. Translate only these known formats at the presentation boundary.
// Rule names, URLs, JSON pointers and Chrome errors are opaque arguments.
const formats = [
  "Tab {0} 的调试会话尚未附加",
  "Chrome 拒绝通过 tabId 直接附加网页 Tab {0}（{1}）。请确认 Popup 显示 v{2}，并关闭该页面的 DevTools 或其他调试扩展后重试",
  "实际选中的 Tab {0} 是{1}，请切回目标网页后点击侧栏顶部的刷新绑定按钮",
  "页面在启用过程中从 {0} 跳转到 {1}，请重试",
  "页面已从 {0} 切换到 {1}",
  "页面刷新后无法恢复记录和 Mock：{0}",
  "调试会话已断开（{0}）",
  "场景「{0}」引用的规则不存在",
  "规则「{0}」不适用于场景页面",
  "规则「{0}」的响应变体不存在",
  "场景中存在匹配范围重叠的规则：{0}",
  "Header 值无效：{0}",
  "Header 名称无效：{0}",
  "Header 名称重复：{0}",
  "Header 值包含非法控制字符：{0}",
  "JSON 无效：{0}",
  "规则已在其他窗口更新（当前 revision {0}，编辑基于 {1}），请重新打开后再保存",
  "规则数据 schema v{0} 高于当前支持的 v4，请升级扩展后再操作",
  "存在匹配范围重叠的启用规则：{0}",
  "规则 {0} 的响应 Body 为 {1}，超过 {2} 上限",
  "Mock 规则共占用 {0}，超过 {1} 存储预算",
] as const satisfies readonly Message[];

const templates = formats.map((key) => {
  const parts = key.split(/\{\d+\}/);
  const prefix = parts.shift() ?? "";
  const suffix = parts.pop() ?? "";
  return { key, prefix, suffix, separators: parts.reverse() };
});

function extract(value: string, { prefix, suffix, separators }: (typeof templates)[number]) {
  if (!value.startsWith(prefix) || !value.endsWith(suffix)) return;
  let end = value.length - suffix.length;
  const args: string[] = [];
  for (const separator of separators) {
    const index = value.lastIndexOf(separator, end - separator.length);
    if (index < prefix.length || index + separator.length > end) return;
    args.unshift(value.slice(index + separator.length, end));
    end = index;
  }
  return end >= prefix.length ? [value.slice(prefix.length, end), ...args] : undefined;
}

export function diagnosticText(value: string, depth = 0): string {
  if (!value || currentLocale() === "zh-CN" || depth >= 4) return value;
  const simple = uiLabel(value);
  if (simple !== value) return simple;

  const nested = (message: string) => diagnosticText(message, depth + 1);
  for (const action of ["无法启用", "无法关闭", "无法启动", "无法停止"] as const) {
    const capture = action === "无法启用" || action === "无法关闭";
    const prefix = action + (capture ? "响应捕获：" : " Mock：");
    if (value.startsWith(prefix)) {
      return t(capture ? "{0}响应捕获：{1}" : "{0} Mock：{1}", t(action), nested(value.slice(prefix.length)));
    }
  }
  for (const prefix of ["字段不存在或类型不适用 ", "字段已存在 ", "缺少可回放的完整响应 · "] as const) {
    if (value.startsWith(prefix)) {
      const data = value.slice(prefix.length);
      return t(prefix) + (data === "根节点" ? t("根节点") : data);
    }
  }
  for (const result of ["已阻止响应", "已放行"] as const) {
    const prefix = "局部修改失败，" + result + " · ";
    if (value.startsWith(prefix))
      return t("局部修改失败，") + t(result) + " · " + nested(value.slice(prefix.length));
  }
  const frame = "部分子页面或 Worker 无法调试（";
  if (value.startsWith(frame)) {
    const split = value.indexOf("）：", frame.length);
    if (split >= 0) return t(frame) + value.slice(frame.length, split) + t("）：") + value.slice(split + 2);
  }
  for (const template of templates) {
    const { key } = template;
    const args = extract(value, template);
    if (!args || args[0] === undefined) continue;
    if (key === "页面刷新后无法恢复记录和 Mock：{0}") args[0] = nested(args[0]);
    if (key.startsWith("实际选中的 Tab") && args[1] !== undefined) {
      args[1] = args[1].endsWith(": 页面") ? t("{0} 页面", args[1].slice(0, -3)) : uiLabel(args[1]);
    }
    return t(key, ...args);
  }
  return value;
}
