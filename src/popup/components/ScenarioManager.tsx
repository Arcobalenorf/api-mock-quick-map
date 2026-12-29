import { diagnosticText } from "../../i18n/diagnostics";
import { t } from "../../i18n";
import { ActionDialog, type DialogAction } from "./ActionDialog";
import { Copy, Download, Layers, Plus, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import type { MockRule, MockScenario, StoredRuleState } from "../../shared/types";
import { matchesPageScope } from "../../domain/rule-matcher";
import {
  applyScenario,
  duplicateScenario,
  importBundle,
  removeScenario,
  saveScenario,
} from "../extension-api";
import { readRuleBundleFile, serializeRuleBundle, serializeScenarioBundle } from "../../shared/rule-bundle";

export function ScenarioManager({
  rules,
  scenarios,
  revision,
  tabId,
  pageOrigin,
  onState,
}: {
  rules: MockRule[];
  scenarios: MockScenario[];
  revision: number;
  tabId: number;
  pageOrigin: string | null;
  onState: (state: StoredRuleState) => void;
}): React.JSX.Element {
  const [dialog, setDialog] = useState<DialogAction | null>(null);
  const [editing, setEditing] = useState<MockScenario | null>(null);
  const [editingRevision, setEditingRevision] = useState(revision);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const visibleScenes = scenarios.filter((scene) => scene.pageOrigin === pageOrigin);
  const selected = selectedIds.filter((id) => visibleScenes.some((scene) => scene.id === id));
  const download = (selectionOnly: boolean): void => {
    try {
      const json = selectionOnly
        ? serializeScenarioBundle(rules, scenarios, selected)
        : serializeRuleBundle(rules, scenarios);
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = selectionOnly ? "api-mock-selected-scenarios.json" : "api-mock-scenarios.json";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(
        selectionOnly ? t("已导出 {0} 个场景及依赖规则", selected.length) : t("已导出全部规则与场景"),
      );
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : t("导出失败"));
    }
  };
  const perform = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNotice("");
    try {
      await operation();
    } catch (cause: unknown) {
      setNotice(cause instanceof Error ? cause.message : t("操作失败"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="scenario-manager">
      <div className="scenario-actions scene-toolbar">
        <button
          className="primary-button"
          disabled={busy || pageOrigin === null}
          onClick={() => {
            setEditingRevision(revision);
            setEditing({
              id: crypto.randomUUID(),
              name: t("新场景"),
              pageOrigin: pageOrigin!,
              selections: [],
              strict: false,
              updatedAt: Date.now(),
            });
          }}
        >
          <Plus size={14} />
          {t("新建场景")}
        </button>
        <button
          className="secondary-button"
          disabled={busy}
          aria-label={t("导出规则与场景")}
          title={t("导出全部规则与场景")}
          onClick={() => download(false)}
        >
          <Download size={14} />
          {t("导出")}
        </button>
        <label className="secondary-button import-button">
          <Upload size={14} />
          {t("导入")}
          <input
            type="file"
            accept=".json,application/json"
            disabled={busy}
            aria-label={t("导入规则与场景")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file === undefined) return;
              void perform(async () => {
                const state = await importBundle(await readRuleBundleFile(file), revision);
                onState(state);
                setNotice(t("已导入，规则默认关闭；应用场景后生效"));
              });
            }}
          />
        </label>
        {selected.length > 0 && (
          <button
            className="secondary-button export-selection"
            disabled={busy}
            onClick={() => download(true)}
          >
            {t("导出所选场景（{0}）", selected.length)}
          </button>
        )}
      </div>
      <p role="status">{diagnosticText(notice)}</p>
      <p>{t("场景只应用到当前 Tab。保存规则后，重新应用场景才能更新正在运行的响应。")}</p>
      {editing !== null && (
        <fieldset disabled={busy} className="scenario-editor">
          <label>
            {t("场景名称")}
            <input
              aria-label={t("场景名称")}
              value={editing.name}
              onChange={(event) => setEditing({ ...editing, name: event.target.value })}
            />
          </label>
          <small>
            {t("页面：")}
            {editing.pageOrigin}
          </small>
          <label>
            <input
              type="checkbox"
              checked={editing.strict}
              onChange={(event) => setEditing({ ...editing, strict: event.target.checked })}
            />{" "}
            {t("严格模式：Mock 执行失败时终止请求")}
          </label>
          {rules
            .filter((rule) => matchesPageScope(rule, editing.pageOrigin))
            .map((rule) => {
              const selection = editing.selections.find((item) => item.ruleId === rule.id);
              return (
                <div className="scenario-rule" key={rule.id}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={t("场景包含 {0}", rule.name)}
                      checked={selection !== undefined}
                      onChange={(event) =>
                        setEditing({
                          ...editing,
                          selections: event.target.checked
                            ? [
                                ...editing.selections,
                                { ruleId: rule.id, variantId: rule.activeVariantId ?? "default" },
                              ]
                            : editing.selections.filter((item) => item.ruleId !== rule.id),
                        })
                      }
                    />
                    {rule.name}
                  </label>
                  {selection !== undefined && (
                    <select
                      aria-label={t("场景响应 {0}", rule.name)}
                      value={selection.variantId}
                      onChange={(event) =>
                        setEditing({
                          ...editing,
                          selections: editing.selections.map((item) =>
                            item.ruleId === rule.id ? { ...item, variantId: event.target.value } : item,
                          ),
                        })
                      }
                    >
                      <option value="default">{t("默认响应")}</option>
                      {rule.variants?.map((variant) => (
                        <option value={variant.id} key={variant.id}>
                          {variant.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {(rule.sequence?.length ?? 0) > 0 && (
                    <small>{t("此规则已设置顺序响应，应用时从第一步开始。")}</small>
                  )}
                </div>
              );
            })}
          <div className="scenario-actions">
            <button
              className="primary-button"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  const state = await saveScenario({ ...editing, updatedAt: Date.now() }, editingRevision);
                  onState(state);
                  setEditing(null);
                  setNotice(t("场景已保存"));
                })
              }
            >
              {t("保存场景")}
            </button>
            <button className="secondary-button" disabled={busy} onClick={() => setEditing(null)}>
              {t("取消")}
            </button>
          </div>
        </fieldset>
      )}
      {!visibleScenes.length && !editing && (
        <div className="empty-state compact-empty">
          <Layers size={26} />
          <span>{t("还没有场景")}</span>
          <small>
            {t("将常用接口组合成一个场景，切换多条规则时只需应用一次。也可以从请求流水保存回放。")}
          </small>
        </div>
      )}
      <div className="scene-grid">
        {visibleScenes.map((scene) => (
          <section className="scenario-card" key={scene.id}>
            <div className="scene-title">
              <span className="scene-symbol">
                <Layers size={17} />
              </span>
              <strong>{scene.name}</strong>
              <label>
                <input
                  type="checkbox"
                  aria-label={t("导出场景 {0}", scene.name)}
                  checked={selected.includes(scene.id)}
                  onChange={(event) =>
                    setSelectedIds(
                      event.target.checked
                        ? [...selected, scene.id]
                        : selected.filter((id) => id !== scene.id),
                    )
                  }
                />
                {t("选择导出")}
              </label>
            </div>
            <small>
              {t("{0} 个接口", scene.selections.length)} ·{" "}
              {scene.strict ? t("严格模式") : t("失败时回退真实网络")}
            </small>
            <div className="scenario-actions">
              <button
                className="primary-button"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await applyScenario(scene.id, tabId, scene.pageOrigin);
                    setNotice(t("已应用场景「{0}」，等待请求命中", scene.name));
                  })
                }
              >
                {t("应用场景")}
              </button>
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => {
                  setEditing(scene);
                  setEditingRevision(revision);
                }}
              >
                {t("编辑")}
              </button>
              <button
                className="icon-button"
                title={t("复制场景")}
                aria-label={t("复制场景")}
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    onState(await duplicateScenario(scene.id, revision, t("{0} 副本", scene.name)));
                    setNotice(t("已复制场景「{0}」，副本共用原规则，可独立选择变体", scene.name));
                  })
                }
              >
                <Copy size={15} />
              </button>
              <button
                className="icon-button danger-button"
                title={t("删除场景")}
                aria-label={t("删除场景")}
                disabled={busy}
                onClick={() =>
                  setDialog({
                    title: t("删除这个场景？"),
                    confirm: t("删除场景"),
                    destructive: true,
                    message: t(
                      "将删除「{0}」，其中的规则会保留。当前标签页已加载的快照仍可运行。",
                      scene.name,
                    ),
                    onConfirm: () =>
                      void perform(async () => {
                        onState(await removeScenario(scene.id, revision));
                        if (editing?.id === scene.id) setEditing(null);
                        setNotice(t("场景已删除，当前 Tab 已加载的快照仍可运行"));
                      }),
                  })
                }
              >
                <Trash2 size={15} />
              </button>
            </div>
          </section>
        ))}
      </div>
      {dialog && <ActionDialog action={dialog} onDismiss={() => setDialog(null)} />}
    </div>
  );
}
