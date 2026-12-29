import { t, useLanguage } from "../../i18n";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { json } from "@codemirror/lang-json";
import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import {
  closeSearchPanel,
  getSearchQuery,
  openSearchPanel,
  search,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

const syntax = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.propertyName, color: "var(--code-key)" },
    { tag: tags.string, color: "var(--code-string)" },
    { tag: tags.number, color: "var(--code-number)" },
    { tag: [tags.bool, tags.null, tags.atom], color: "var(--code-atom)" },
    { tag: tags.punctuation, color: "var(--code-punctuation)" },
    { tag: tags.invalid, color: "var(--bad)" },
  ]),
);

export interface CodeMirrorBodyEditorHandle {
  openSearch(): void;
  closeSearch(): void;
  focus(): void;
}

interface CodeMirrorBodyEditorProps {
  value: string;
  bodyType: "json" | "text";
  onChange: (value: string) => void;
}

export const CodeMirrorBodyEditor = forwardRef<CodeMirrorBodyEditorHandle, CodeMirrorBodyEditorProps>(
  function CodeMirrorBodyEditor({ value, bodyType, onChange }, forwardedRef) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const { locale } = useLanguage();
    const messages = useRef(new Compartment());
    const languageCompartment = useRef(new Compartment());
    const syncing = useRef(false);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    useImperativeHandle(
      forwardedRef,
      () => ({
        openSearch: () => {
          const view = viewRef.current;
          if (view !== null) openSearchPanel(view);
        },
        closeSearch: () => {
          const view = viewRef.current;
          if (view !== null) closeSearchPanel(view);
        },
        focus: () => viewRef.current?.focus(),
      }),
      [],
    );

    useEffect(() => {
      if (hostRef.current === null) return undefined;
      const view = new EditorView({
        parent: hostRef.current,
        state: EditorState.create({
          doc: value,
          extensions: [
            basicSetup,
            syntax,
            search({ top: true }),
            lintGutter(),
            languageCompartment.current.of(getLanguageExtensions(bodyType)),
            EditorView.lineWrapping,
            messages.current.of(editorMessages()),
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !syncing.current) {
                onChangeRef.current(update.state.doc.toString());
              }
            }),
          ],
        }),
      });
      viewRef.current = view;
      return () => {
        viewRef.current = null;
        view.destroy();
      };
      // The editor is intentionally created once; later effects synchronize value and language.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const view = viewRef.current;
      if (view === null) return;
      const current = view.state.doc.toString();
      if (current === value) return;
      syncing.current = true;
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
      syncing.current = false;
    }, [value]);

    useEffect(() => {
      const view = viewRef.current;
      if (view === null) return;
      view.dispatch({
        effects: languageCompartment.current.reconfigure(getLanguageExtensions(bodyType)),
      });
    }, [bodyType]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      // CodeMirror builds search controls when the panel opens. Keep the document,
      // selection, undo stack and search state while rebuilding just the controls.
      const query = searchPanelOpen(view.state) ? getSearchQuery(view.state) : null;
      const focused = document.activeElement;
      if (query) closeSearchPanel(view);
      view.dispatch({ effects: messages.current.reconfigure(editorMessages()) });
      if (query) {
        openSearchPanel(view);
        // Reopening with a match selected defaults to the selection and drops the replacement.
        view.dispatch({ effects: setSearchQuery.of(query) });
        if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
      }
    }, [locale]);

    return <div className="code-editor" ref={hostRef} />;
  },
);

function editorMessages() {
  return [
    EditorView.contentAttributes.of({
      "aria-label": t("Mock Response Body"),
      tabindex: "0",
      spellcheck: "false",
    }),
    EditorState.phrases.of({
      Find: t("搜索"),
      Replace: t("替换"),
      next: t("下一个"),
      previous: t("上一个"),
      all: t("全部"),
      "match case": t("区分大小写"),
      regexp: t("正则"),
      "by word": t("全词匹配"),
      replace: t("替换"),
      "replace all": t("全部替换"),
      close: t("关闭"),
      "Go to line": t("跳转到行"),
      go: t("跳转"),
      "Fold line": t("折叠行"),
      "Unfold line": t("展开行"),
      "folded code": t("已折叠的代码"),
      unfold: t("展开"),
      "Folded lines": t("已折叠行"),
      "Unfolded lines": t("已展开行"),
      to: t("至"),
      "Selection deleted": t("已删除所选内容"),
      "current match": t("当前匹配项"),
      "on line": t("所在行"),
      "replaced match on line $": t("已替换第 {0} 行的匹配项", "$"),
      "replaced $ matches": t("已替换 {0} 处", "$"),
      Completions: t("补全建议"),
      "Control character": t("控制字符"),
      Diagnostics: t("诊断"),
      "No diagnostics": t("没有诊断信息"),
    }),
  ];
}

function getLanguageExtensions(bodyType: "json" | "text") {
  return bodyType === "json" ? [json(), jsonSyntaxLinter] : [];
}

const jsonSyntaxLinter = linter(
  (view): Diagnostic[] => {
    const source = view.state.doc.toString();
    try {
      JSON.parse(source);
      return [];
    } catch (cause: unknown) {
      const message = cause instanceof Error ? cause.message : t("JSON 无效");
      const positionMatch = /position\s+(\d+)/i.exec(message);
      const position = Math.min(source.length, positionMatch === null ? 0 : Number(positionMatch[1]));
      return [
        {
          from: position,
          to: Math.min(source.length, position + 1),
          severity: "error",
          message,
        },
      ];
    }
  },
  { delay: 250 },
);
