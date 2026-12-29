import { Settings2 } from "lucide-react";
import { t } from "../../i18n";
import { activeResponse } from "../../shared/rule-utils";
import type { DiscoveredRequest, MockResponse, MockRule } from "../../shared/types";
import { removeActiveVariant, updateActiveResponse, type ResponseUpdate } from "../editor-model";
import type { DialogAction } from "./ActionDialog";
import { DynamicFields } from "./DynamicFields";
import { ResponseDiff } from "./ResponseDiff";
import { ResponseHeaders } from "./ResponseHeaders";

interface ResponseSettingsProps {
  draft: MockRule;
  request?: DiscoveredRequest;
  previewBody: string;
  setDraft: (update: (current: MockRule) => MockRule) => void;
  onDialog: (action: DialogAction) => void;
  onError: (message: string | null) => void;
}

export function ResponseSettings({
  draft,
  request,
  previewBody,
  setDraft,
  onDialog,
  onError,
}: ResponseSettingsProps) {
  const response = activeResponse(draft);
  const patch = response.edits !== undefined;
  const variantId = draft.activeVariantId ?? "default";
  const options = [{ id: "default", name: t("默认响应") }, ...(draft.variants ?? [])];
  const sequence = (draft.sequence ?? [])
    .map((id) => options.find((option) => option.id === id)?.name)
    .join(" → ");

  const changeResponse = (update: ResponseUpdate) => {
    setDraft((current) => updateActiveResponse(current, update));
    onError(null);
  };

  const addVariant = () =>
    onDialog({
      title: t("添加响应变体"),
      confirm: t("创建变体"),
      input: { label: t("变体名称"), value: t("空数据") },
      message: t("复制当前响应后，可以独立编辑新变体。"),
      onConfirm: (name) => {
        const variant = { id: crypto.randomUUID(), name, response: structuredClone(response) };
        setDraft((current) => ({
          ...current,
          activeVariantId: variant.id,
          variants: [...(current.variants ?? []), variant],
        }));
      },
    });

  return (
    <section className="setting-section">
      <h3>
        <Settings2 size={16} />
        {t("响应设置")}
      </h3>
      <section className="variant-toolbar" aria-label={t("响应变体")}>
        <label>
          {t("响应变体")}
          <select
            aria-label={t("当前响应变体")}
            value={variantId}
            onChange={(event) => {
              const activeVariantId = event.target.value;
              setDraft((current) => ({ ...current, activeVariantId }));
            }}
          >
            {options.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="secondary-button" onClick={addVariant}>
          {t("添加变体")}
        </button>
        {variantId !== "default" && (
          <button type="button" className="secondary-button" onClick={() => setDraft(removeActiveVariant)}>
            {t("删除变体")}
          </button>
        )}
        <details className="response-behavior inspector-disclosure">
          <summary>{t("响应行为 · 延迟 / 失败 / 顺序响应")}</summary>
          <div className="variant-toolbar">
            <label>
              {t("延迟 ms")}
              <input
                type="number"
                aria-label={t("响应延迟")}
                min={0}
                max={30000}
                value={response.delayMs ?? 0}
                onChange={(event) => {
                  const delayMs = Number(event.target.value);
                  changeResponse((current) => ({ ...current, delayMs }));
                }}
              />
            </label>
            <label>
              {t("结果")}
              <select
                aria-label={t("响应结果")}
                disabled={patch}
                value={response.failure ?? "response"}
                onChange={(event) => {
                  const value = event.target.value;
                  const failure = value === "response" ? null : (value as MockResponse["failure"]);
                  changeResponse((current) => ({ ...current, failure }));
                }}
              >
                <option value="response">{t("返回响应")}</option>
                <option value="Failed">{t("网络失败")}</option>
                <option value="TimedOut">{t("超时失败")}</option>
                <option value="ConnectionReset">{t("连接重置")}</option>
              </select>
            </label>
            <label className="sequence-field">
              {t("顺序响应（每次命中前进一步，最后一步重复）")}
              <select
                aria-label={t("添加序列步骤")}
                value=""
                onChange={(event) => {
                  const id = event.target.value;
                  if (id)
                    setDraft((current) => ({ ...current, sequence: [...(current.sequence ?? []), id] }));
                }}
              >
                <option value="">{t("选择要追加的响应")}</option>
                {options.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <span>{sequence || t("固定使用当前变体")}</span>
            </label>
            {!!draft.sequence?.length && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => setDraft((current) => ({ ...current, sequence: [] }))}
              >
                {t("清空序列")}
              </button>
            )}
          </div>
        </details>
      </section>
      {!patch && response.bodyType === "json" && !response.failure && (
        <DynamicFields
          key={variantId}
          request={request}
          response={response}
          url={draft.match.url}
          onChange={(next) => changeResponse(() => next)}
        />
      )}
      {!patch && (
        <ResponseHeaders
          headers={response.headers}
          onError={onError}
          onChange={(headers) => changeResponse((current) => ({ ...current, headers }))}
        />
      )}
      <ResponseDiff
        original={draft.source.originalResponse ?? null}
        response={response}
        previewBody={previewBody}
      />
    </section>
  );
}
