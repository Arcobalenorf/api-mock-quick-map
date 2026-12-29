import { diagnosticText } from "../../i18n/diagnostics";
import { uiLabel, t, currentLocale, formatDecimal } from "../../i18n";
import { ActionDialog, type DialogAction } from "./ActionDialog";
import { Appearance } from "./Appearance";
import { ResponseSettings } from "./ResponseSettings";
import { JsonTree } from "./JsonTree";
import { MatchSettings } from "./MatchSettings";
import { applyEdits, parseTree, type FieldEdit } from "../../domain/json-patch";
import { durations, presets, presetResponse } from "../../shared/response-presets";
import type { DiscoveredRequest, TemporaryDuration } from "../../shared/types";
import { activeResponse } from "../../shared/rule-utils";
import {
  prepareSubmission,
  updateActiveResponse,
  updateContentType,
  type EditorAction,
  type ResponseUpdate,
} from "../editor-model";
import { getHttpUrl } from "../../shared/rule-validation";
import { formatJsonIfFits, formatJsonSource } from "../../shared/format-json";
import {
  ArrowLeft,
  Code2,
  GitBranch,
  ListTree,
  Maximize2,
  Minimize2,
  Globe,
  Zap,
  Check,
  RotateCcw,
  Save,
  Search,
  WandSparkles,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { HTTP_METHODS, type MockRule, type RuleRuntimeStat } from "../../shared/types";
import { useEditorDraft } from "../use-editor-draft";
import { CodeMirrorBodyEditor, type CodeMirrorBodyEditorHandle } from "./CodeMirrorBodyEditor";

interface MockEditorProps {
  request?: DiscoveredRequest;
  standalone?: boolean;
  onTemporary: (rule: MockRule, duration: TemporaryDuration) => Promise<void>;
  stat?: RuleRuntimeStat;
  running?: boolean;
  rule: MockRule;
  baselineRule?: MockRule;
  ruleRevision: number;
  tabId: number;
  pageOrigin: string | null;
  onBack: (trial?: { draft: MockRule; baseline: MockRule; revision: number }) => void;
  onSave: (
    rule: MockRule,
    expectedRevision: number,
    apply?: boolean,
  ) => Promise<{
    rule: MockRule;
    revision: number;
    applied?: boolean;
    error?: string | null;
  }>;
}

type EditorNotice = { tone: "success" | "error"; message: string } | null;

export function MockEditor({
  rule,
  stat,
  running,
  request,
  onTemporary,
  standalone = false,
  baselineRule = rule,
  ruleRevision,
  tabId,
  pageOrigin,
  onBack,
  onSave,
}: MockEditorProps): React.JSX.Element {
  const [dialog, setDialog] = useState<DialogAction | null>(null);
  const [tree, setTree] = useState(false);
  const [duration, setDuration] = useState<TemporaryDuration>("once");
  const [focused, setFocused] = useState(false);
  const [appliedAt, setAppliedAt] = useState<number | null>(null);
  const [draft, setDraft] = useState<MockRule>(rule);
  const [savedRule, setSavedRule] = useState<MockRule>(baselineRule);
  const [savedRevision, setSavedRevision] = useState(ruleRevision);
  const [notice, setNotice] = useState<EditorNotice>(null);
  const [saving, setSaving] = useState(false);
  const [matchResetVersion, setMatchResetVersion] = useState(0);
  const bodyEditorRef = useRef<CodeMirrorBodyEditorHandle>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const draftError = useCallback((cause: unknown) => {
    setNotice({ tone: "error", message: cause instanceof Error ? cause.message : t("无法保存编辑草稿") });
  }, []);
  const recovery = useEditorDraft(
    tabId,
    standalone,
    { draft, baseline: savedRule, revision: savedRevision },
    draftError,
  );
  const dirty = draft !== savedRule;

  const variantId = draft.activeVariantId ?? "default";
  const response = activeResponse(draft);
  const patch = response.edits !== undefined;
  const showTree = patch || (tree && response.bodyType === "json");
  const preview = useMemo(() => {
    if (!response.edits?.length) return { body: response.body };
    try {
      return { body: applyEdits(response.body, response.edits) };
    } catch (cause) {
      return { body: response.body, error: (cause as Error).message };
    }
  }, [response.body, response.edits]);

  const chooseView = (view: "code" | "tree" | "patch", confirmed = false) => {
    if (view === "patch" && !patch) {
      if (response.dynamic && !confirmed)
        return setDialog({
          title: t("切换到局部修改？"),
          confirm: t("切换模式"),
          message: t("局部修改会请求真实服务器，并关闭动态替换。动态占位符不会被解析。"),
          onConfirm: () => chooseView(view, true),
        });
      try {
        parseTree(response.body);
      } catch (cause) {
        setNotice({ tone: "error", message: (cause as Error).message });
        return;
      }
      updateResponse((current) => ({
        ...current,
        bodyType: "json",
        failure: null,
        edits: [],
        dynamic: false,
      }));
    }
    if (view !== "patch" && patch) {
      if (response.edits?.length && !confirmed)
        return setDialog({
          title: t("转为固定响应？"),
          confirm: t("转为固定响应"),
          message: t("当前预览会变成固定响应，之前的字段修改步骤将被移除。接口命中后将直接返回固定数据。"),
          onConfirm: () => chooseView(view, true),
        });
      updateResponse((current) => ({
        ...current,
        body: formatJsonIfFits(preview.body),
        bodySource: "manual",
        edits: undefined,
      }));
    }
    setTree(view !== "code");
    setNotice(null);
  };

  const changeField = (edit: FieldEdit) => {
    const edits = [...(response.edits ?? []), edit];
    const body = applyEdits(response.body, edits);
    updateResponse((current) =>
      patch ? { ...current, edits } : { ...current, body: formatJsonIfFits(body), bodySource: "manual" },
    );
    setNotice(null);
  };

  const updateResponse = (update: ResponseUpdate) => {
    setDraft((current) => updateActiveResponse(current, update));
  };

  const updateBodyType = (bodyType: "json" | "text"): void => {
    updateResponse((current) => ({
      ...current,
      bodyType,
      dynamic: bodyType === "json" && current.dynamic,
      headers: updateContentType(current.headers, bodyType),
    }));
    setNotice(null);
  };

  const formatJson = (): void => {
    try {
      const formatted = formatJsonSource(response.body);
      updateResponse((current) => ({ ...current, body: formatted }));
      setNotice({ tone: "success", message: t("JSON 已格式化") });
    } catch (cause: unknown) {
      setNotice({
        tone: "error",
        message:
          cause instanceof SyntaxError
            ? getJsonError(cause)
            : cause instanceof Error
              ? cause.message
              : String(cause),
      });
    }
  };

  const validateJson = (): boolean => {
    try {
      JSON.parse(response.body);
      setNotice({ tone: "success", message: t("JSON 格式有效") });
      return true;
    } catch (cause: unknown) {
      setNotice({ tone: "error", message: getJsonError(cause) });
      return false;
    }
  };

  const save = async (action: EditorAction = "save"): Promise<void> => {
    if (saving) return;
    const unfinished = shellRef.current?.querySelector(".tree-change");
    if (unfinished) {
      unfinished.scrollIntoView({ block: "nearest" });
      setNotice({ tone: "error", message: t("请先确认或取消正在编辑的字段") });
      return;
    }
    if (patch && (!response.edits?.length || preview.error)) {
      setNotice({ tone: "error", message: preview.error ?? t("请先在树中修改至少一个字段") });
      return;
    }
    const invalid = shellRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(":invalid");
    if (invalid) {
      setFocused(false);
      const disclosure = invalid.closest("details");
      if (disclosure) disclosure.open = true;
      requestAnimationFrame(() => invalid.reportValidity());
      return;
    }
    if (draft.match.url.trim().length === 0) {
      setNotice({ tone: "error", message: t("URL 不能为空") });
      return;
    }
    if (draft.match.originMode === "exact" && getHttpUrl(draft.match.url.trim()) === null) {
      setNotice({ tone: "error", message: t("精确 Origin 匹配需要完整的 HTTP 或 HTTPS URL") });
      return;
    }
    if (!Number.isInteger(response.statusCode) || response.statusCode < 100 || response.statusCode > 599) {
      setNotice({ tone: "error", message: t("状态码必须是 100 到 599 之间的整数") });
      return;
    }
    if (response.bodyType === "json" && !validateJson()) {
      return;
    }
    const submittedAt = Date.now();
    setSaving(true);
    try {
      const nextRule = prepareSubmission(draft, action, submittedAt);
      if (action === "temporary") {
        await onTemporary(nextRule, duration);
        // The trial only runs the visible response. Retain the entire draft,
        // including other variants and sequence, for the user to save later.
        if (!(await recovery.discard())) {
          setNotice({ tone: "success", message: t("本次临时规则已生效，之后的修改尚未应用") });
          return;
        }
        onBack(dirty ? { draft, baseline: savedRule, revision: savedRevision } : undefined);
        return;
      }
      const persisted = await recovery.trackSave(onSave(nextRule, savedRevision, action === "apply"));
      if (persisted.applied) setAppliedAt(submittedAt);
      const hasNewerEdits = recovery.hasNewerEdits();
      setDraft((current) =>
        current === draft ? persisted.rule : { ...current, revision: persisted.rule.revision },
      );
      setSavedRule(persisted.rule);
      setSavedRevision(persisted.revision);
      setNotice(
        persisted.applied === false
          ? {
              tone: "error",
              message: t(
                "规则已保存，但未应用：{0}。可再次点击应用。",
                diagnosticText(persisted.error ?? t("连接失败")),
              ),
            }
          : {
              tone: "success",
              message: hasNewerEdits
                ? t("本次内容已保存，之后的新修改尚未保存")
                : persisted.applied
                  ? t("已应用到当前 Tab，等待请求命中")
                  : t("规则已保存"),
            },
      );
    } catch (cause: unknown) {
      setNotice({
        tone: "error",
        message: cause instanceof Error ? cause.message : t("保存失败"),
      });
    } finally {
      setSaving(false);
    }
  };

  const closeEditor = (): void => {
    void recovery
      .discard()
      .then((discarded) => {
        if (discarded) onBack();
      })
      .catch(draftError);
  };
  const leaveEditor = (): void => {
    if (!dirty) return closeEditor();
    setDialog({
      title: t("放弃未保存的修改？"),
      confirm: t("放弃修改"),
      destructive: true,
      message: t("返回后将丢弃这次编辑。要保留草稿，请取消并先保存到规则库。"),
      onConfirm: closeEditor,
    });
  };

  const handleShortcut = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if ((event.metaKey || event.ctrlKey) && (event.key === "Enter" || event.key.toLowerCase() === "s")) {
      event.preventDefault();
      if (event.repeat) return;
      if (event.key === "Enter" && pageOrigin !== null) void save("apply");
      else if (event.key !== "Enter") void save();
    } else if (event.key === "Escape" && focused) setFocused(false);
  };

  return (
    <div
      className={focused ? "editor-shell focus-mode" : "editor-shell"}
      ref={shellRef}
      onKeyDownCapture={(event) => {
        // Handle Mod+Enter before CodeMirror consumes it to insert a blank line.
        if (event.key === "Enter" && event.target instanceof HTMLElement && event.target.isContentEditable) {
          handleShortcut(event);
        }
      }}
      onKeyDown={handleShortcut}
    >
      <header className="editor-header">
        <button
          type="button"
          className="icon-button"
          aria-label={t("返回")}
          title={t("返回")}
          disabled={saving}
          onClick={leaveEditor}
        >
          <ArrowLeft size={18} />
        </button>
        <div className="editor-title">
          <strong>{t("Mock Editor")}</strong>
          <span className={dirty ? "editor-dirty" : running ? "editor-running" : ""} title={draft.match.url}>
            {dirty ? t("未保存") : running ? t("运行中") : t("编辑响应")} · {draft.match.method}
          </span>
        </div>
        <div className="editor-actions">
          <Appearance />
          <button
            type="button"
            className="secondary-button reset-editor"
            title={t("重置")}
            aria-label={t("重置")}
            onClick={() => {
              setDraft(savedRule);
              setMatchResetVersion((version) => version + 1);
              setNotice({ tone: "success", message: t("已重置到打开时的内容") });
            }}
          >
            <RotateCcw size={15} />
            <span>{t("重置")}</span>
          </button>
          <button
            type="button"
            className="secondary-button"
            title={t("保存到规则库（Ctrl / ⌘ + S）")}
            disabled={saving}
            onClick={() => void save()}
          >
            <Save size={15} />
            {saving ? t("保存中") : t("保存")}
          </button>
          <button
            type="button"
            className="primary-button"
            title={t("保存并应用（Ctrl / ⌘ + Enter）")}
            disabled={saving || pageOrigin === null}
            onClick={() => void save("apply")}
          >
            {t("应用到当前 Tab")}
          </button>
        </div>
      </header>

      <div className="editor-content">
        <div className="editor-main">
          <section className="editor-target" aria-label={t("接口信息")}>
            <div className="scope-summary">
              <Globe size={13} />
              <strong>{draft.pageOrigin ?? t("所有页面（旧规则）")}</strong>
              {t("应用时绑定当前页面")}
            </div>
            <section className="editor-fields" aria-label={t("匹配条件")}>
              <label className="field method-field">
                <span>{t("Method")}</span>
                <select
                  className={"method-" + draft.match.method.toLowerCase()}
                  value={draft.match.method}
                  onChange={(event) => {
                    const method = event.target.value as MockRule["match"]["method"];
                    setDraft((current) => ({ ...current, match: { ...current.match, method } }));
                  }}
                >
                  {HTTP_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field url-field">
                <span>URL</span>
                <input
                  title={draft.match.url}
                  value={draft.match.url}
                  spellCheck={false}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      match: { ...current.match, url: event.target.value },
                    }))
                  }
                />
              </label>
              <label className="field status-field">
                <span>{t("Status")}</span>
                <input
                  type="number"
                  min={100}
                  max={599}
                  disabled={patch}
                  title={patch ? t("跟随服务器真实状态") : t("响应状态码")}
                  value={response.statusCode}
                  onChange={(event) =>
                    updateResponse((current) => ({ ...current, statusCode: Number(event.target.value) }))
                  }
                />
              </label>
            </section>

            {draft.match.bodyFields?.["/operationName"] && (
              <div className="condition-note">
                GraphQL · {String(draft.match.bodyFields["/operationName"])} {t("· 仅匹配此操作")}
              </div>
            )}
            {(draft.match.method === "HEAD" || [204, 205, 304].includes(response.statusCode)) && (
              <div className="condition-note">{t("当前方法或状态码不返回正文")}</div>
            )}
          </section>
          <div className="editor-surface">
            <div className="edit-mode">
              <div className="segmented-control" aria-label={t("编辑模式")}>
                <button
                  type="button"
                  aria-pressed={!showTree}
                  className={!showTree ? "segment-active" : ""}
                  onClick={() => chooseView("code")}
                >
                  <Code2 size={14} />
                  {t("代码")}
                </button>
                <button
                  type="button"
                  disabled={response.bodyType !== "json"}
                  aria-pressed={showTree && !patch}
                  className={showTree && !patch ? "segment-active" : ""}
                  onClick={() => chooseView("tree")}
                >
                  <ListTree size={14} />
                  {t("树形")}
                </button>
                <button
                  type="button"
                  disabled={draft.match.method === "HEAD" || response.bodyType !== "json"}
                  aria-pressed={patch}
                  className={patch ? "segment-active" : ""}
                  onClick={() => chooseView("patch")}
                >
                  <GitBranch size={14} />
                  {t("局部修改")}
                </button>
              </div>
              <select
                aria-label={t("快速预设")}
                value=""
                onChange={(event) => {
                  const value = event.target.value;
                  if (!value) return;
                  const applyPreset = () => {
                    updateResponse((current) => presetResponse(current, value));
                    setTree(false);
                    setNotice({ tone: "success", message: t("预设已填入，可继续编辑或临时应用") });
                  };
                  if (patch && value !== "delay" && response.edits?.length) {
                    setDialog({
                      title: t("用预设替换局部修改？"),
                      confirm: t("使用预设"),
                      message: t("已有字段修改会被移除，响应将切换到所选的固定预设。"),
                      onConfirm: applyPreset,
                    });
                  } else applyPreset();
                }}
              >
                <option value="">{t("快速预设")}</option>
                {Object.entries(presets).map(([id, name]) => (
                  <option value={id} key={id}>
                    {uiLabel(name)}
                  </option>
                ))}
              </select>
              {showTree && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={focused ? t("退出专注编辑") : t("专注编辑正文")}
                  onClick={() => setFocused((value) => !value)}
                >
                  {focused ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>
              )}
            </div>
            {patch && (
              <section className="patch-notice">
                <div>
                  <strong>{t("会请求真实服务器")}</strong>{" "}
                  {t("· 仅修改选定字段，状态码和其他数据跟随真实响应。")}
                  {!["GET", "HEAD", "OPTIONS"].includes(draft.match.method) && (
                    <b> {t("此操作可能写入真实数据。")}</b>
                  )}
                </div>
                {!!response.edits?.length && (
                  <div className="patch-steps">
                    <details>
                      <summary>{t("已修改 {0} 项", response.edits.length)}</summary>
                      {response.edits.map((edit, index) => (
                        <code key={index}>
                          {edit.op} {edit.path || "/"} {edit.value?.slice(0, 100)}
                        </code>
                      ))}
                    </details>
                    <button
                      className="link-button"
                      type="button"
                      onClick={() => {
                        updateResponse((current) => ({ ...current, edits: current.edits?.slice(0, -1) }));
                        setNotice(null);
                      }}
                    >
                      {t("撤销上一步")}
                    </button>
                    <button
                      className="link-button"
                      type="button"
                      onClick={() => {
                        updateResponse((current) => ({ ...current, edits: [] }));
                        setNotice(null);
                      }}
                    >
                      {t("清空修改")}
                    </button>
                  </div>
                )}
                {preview.error && <span className="notice-error">{diagnosticText(preview.error)}</span>}
              </section>
            )}
            {!showTree && (
              <section className="response-toolbar" aria-label={t("响应编辑工具")}>
                <div className="segmented-control" aria-label={t("响应类型")}>
                  <button
                    type="button"
                    aria-pressed={response.bodyType === "json"}
                    className={response.bodyType === "json" ? "segment-active" : ""}
                    onClick={() => updateBodyType("json")}
                  >
                    JSON
                  </button>
                  <button
                    type="button"
                    aria-pressed={response.bodyType === "text"}
                    className={response.bodyType === "text" ? "segment-active" : ""}
                    onClick={() => updateBodyType("text")}
                  >
                    {t("Text")}
                  </button>
                </div>
                <span className="source-label">
                  {response.bodySource === "captured" ? t("已捕获") : t("手动内容")}
                </span>
                {response.bodyType === "json" && (
                  <div className="json-actions">
                    <button
                      type="button"
                      className="tool-button"
                      title={t("格式化")}
                      aria-label={t("格式化")}
                      onClick={formatJson}
                    >
                      <WandSparkles size={14} />
                      <span>{t("格式化")}</span>
                    </button>
                    <button
                      type="button"
                      className="tool-button"
                      title={t("校验")}
                      aria-label={t("校验")}
                      onClick={validateJson}
                    >
                      <Check size={14} />
                      <span>{t("校验")}</span>
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="tool-button"
                  title={t("搜索或替换 Body")}
                  aria-label={t("搜索")}
                  onClick={() => bodyEditorRef.current?.openSearch()}
                >
                  <Search size={14} />
                  <span>{t("搜索")}</span>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title={focused ? t("退出专注编辑") : t("专注编辑正文")}
                  aria-label={focused ? t("退出专注编辑") : t("专注编辑正文")}
                  onClick={() => setFocused((value) => !value)}
                >
                  {focused ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>
              </section>
            )}

            {showTree ? (
              <JsonTree
                key={variantId + (patch ? "-patch" : "-tree")}
                source={preview.body}
                changed={response.edits}
                onEdit={changeField}
              />
            ) : (
              <CodeMirrorBodyEditor
                ref={bodyEditorRef}
                value={response.body}
                bodyType={response.bodyType}
                onChange={(body) => {
                  updateResponse((current) => ({ ...current, body, bodySource: "manual" }));
                  setNotice(null);
                }}
              />
            )}
          </div>
        </div>
        <aside className="editor-settings" aria-label={t("规则设置")}>
          <MatchSettings
            draft={draft}
            request={request}
            pageOrigin={pageOrigin}
            initialUrl={request?.url ?? rule.source.requestUrl ?? rule.match.url}
            resetVersion={matchResetVersion}
            onChange={(match) => setDraft((current) => ({ ...current, match }))}
          />
          <ResponseSettings
            draft={draft}
            request={request}
            previewBody={preview.body}
            setDraft={setDraft}
            onDialog={setDialog}
            onError={(message) => setNotice(message ? { tone: "error", message } : null)}
          />
        </aside>
      </div>
      <div className="editor-bottom">
        <div className="temporary-bar">
          <Zap size={15} />
          <span title={t("仅临时应用当前变体，不执行顺序响应，不写入规则库")}>
            {draft.sequence?.length ? t("仅当前变体") : patch ? t("临时改字段") : t("临时替换")}
          </span>
          <select
            aria-label={t("临时生效范围")}
            value={duration}
            onChange={(event) => setDuration(event.target.value as TemporaryDuration)}
          >
            {Object.entries(durations).map(([value, label]) => (
              <option key={value} value={value}>
                {uiLabel(label)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="secondary-button"
            disabled={saving || !pageOrigin}
            onClick={() => void save("temporary")}
          >
            {t("临时应用")}
          </button>
        </div>
        <footer className="editor-footer" role="status">
          <span className={notice ? "notice-" + notice.tone : "editor-hint"}>
            {notice?.tone === "success" &&
            !dirty &&
            appliedAt !== null &&
            running &&
            stat?.lastHitAt != null &&
            stat.lastHitAt >= appliedAt &&
            stat.lastHitRevision === savedRule.revision
              ? t("已命中 v") +
                stat.lastHitRevision +
                " · " +
                new Date(stat.lastHitAt).toLocaleTimeString(currentLocale())
              : notice
                ? diagnosticText(notice.message)
                : dirty
                  ? t("未保存 · ⌘ / Ctrl + Enter 应用")
                  : t("修改后应用到当前 Tab")}
          </span>
          <span>{formatBodySize(preview.body)}</span>
        </footer>
      </div>
      {dialog && <ActionDialog action={dialog} onDismiss={() => setDialog(null)} />}
    </div>
  );
}

function getJsonError(cause: unknown): string {
  return cause instanceof Error ? t("JSON 无效：{0}", cause.message) : t("JSON 无效");
}

function formatBodySize(value: string): string {
  const bytes = new TextEncoder().encode(value).byteLength;
  return bytes < 1024 ? bytes + " B" : formatDecimal(bytes / 1024) + " KiB";
}
