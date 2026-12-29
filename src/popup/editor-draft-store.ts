import { t } from "../i18n";
import { EDITOR_DRAFT_BUDGET_BYTES, measureSerializedBytes } from "../shared/storage-budgets";
import { HTTP_METHODS, type MockRule } from "../shared/types";
import { isHeaderMap, isNonNegativeInteger, isNullableString } from "../shared/value-guards";

const EDITOR_DRAFT_PREFIX = "mockEditorDraftV1:";

export interface DraftSnapshot {
  draft: MockRule;
  baseline: MockRule;
  revision: number;
}

export interface StoredEditorDraft extends DraftSnapshot {
  schemaVersion: 2;
  tabId: number;
  pendingSaveId?: string;
  updatedAt: number;
}

export async function loadEditorDraft(tabId: number, standalone = false): Promise<StoredEditorDraft | null> {
  const key = getKey(tabId, standalone);
  const result = await chrome.storage.session.get(key);
  return parseEditorDraft(result[key], tabId);
}

export async function saveEditorDraft(
  tabId: number,
  draft: MockRule,
  baseline: MockRule,
  revision: number,
  standalone = false,
  pendingSaveId?: string,
): Promise<void> {
  const state: StoredEditorDraft = {
    schemaVersion: 2,
    tabId,
    draft,
    baseline,
    revision,
    updatedAt: Date.now(),
    ...(pendingSaveId ? { pendingSaveId } : {}),
  };
  const bytes = measureSerializedBytes(state);
  if (bytes > EDITOR_DRAFT_BUDGET_BYTES) {
    throw new Error(
      t("编辑草稿为 {0}，超过 {1} 的恢复预算", formatBytes(bytes), formatBytes(EDITOR_DRAFT_BUDGET_BYTES)),
    );
  }
  await chrome.storage.session.set({ [getKey(tabId, standalone)]: state });
}

export interface PendingSave {
  submitted: MockRule;
  result: Promise<{ rule: MockRule; revision: number }>;
}

// Save immediately on teardown. If a library write is still in flight, only
// update the recovery entry we created, never a new editor's later changes.
export async function storeDraftOnExit(
  tabId: number,
  standalone: boolean,
  snapshot: DraftSnapshot,
  pending: PendingSave | null,
): Promise<void> {
  const { draft, baseline, revision } = snapshot;
  const pendingSaveId = pending ? crypto.randomUUID() : undefined;
  await saveEditorDraft(tabId, draft, baseline, revision, standalone, pendingSaveId);
  if (!pending) return;

  const saved = await pending.result;
  const stored = await loadEditorDraft(tabId, standalone);
  if (!stored || stored.pendingSaveId !== pendingSaveId) return;
  if (draft === pending.submitted) {
    await clearEditorDraft(tabId, standalone);
    return;
  }
  const edited = { ...draft, revision: saved.rule.revision };
  await saveEditorDraft(tabId, edited, saved.rule, saved.revision, standalone);
}

export async function clearEditorDraft(tabId: number, standalone = false): Promise<void> {
  await chrome.storage.session.remove(getKey(tabId, standalone));
}

export function parseEditorDraft(value: unknown, tabId: number): StoredEditorDraft | null {
  if (typeof value !== "object" || value === null) return null;
  const state = value as Partial<StoredEditorDraft>;
  if (
    state.schemaVersion !== 2 ||
    (state.pendingSaveId !== undefined && typeof state.pendingSaveId !== "string") ||
    state.tabId !== tabId ||
    !isRuleDraft(state.draft) ||
    !isRuleDraft(state.baseline) ||
    !isNonNegativeInteger(state.revision) ||
    !Number.isFinite(state.updatedAt)
  )
    return null;
  return state as StoredEditorDraft;
}

function isRuleDraft(value: unknown): value is MockRule {
  if (typeof value !== "object" || value === null) return false;
  const rule = value as Partial<MockRule>;
  if (
    typeof rule.id !== "string" ||
    typeof rule.name !== "string" ||
    typeof rule.enabled !== "boolean" ||
    typeof rule.match !== "object" ||
    rule.match === null ||
    typeof rule.response !== "object" ||
    rule.response === null ||
    typeof rule.source !== "object" ||
    rule.source === null
  )
    return false;

  return (
    HTTP_METHODS.includes(rule.match.method as MockRule["match"]["method"]) &&
    typeof rule.match.url === "string" &&
    (rule.match.type === "exact" || rule.match.type === "pattern" || rule.match.type === "regex") &&
    (rule.match.originMode === "exact" || rule.match.originMode === "ignore") &&
    (rule.match.queryMode === "ignore" ||
      rule.match.queryMode === "exact" ||
      rule.match.queryMode === "subset") &&
    typeof rule.response.statusCode === "number" &&
    isHeaderMap(rule.response.headers) &&
    typeof rule.response.body === "string" &&
    (rule.response.bodyType === "json" || rule.response.bodyType === "text") &&
    (rule.response.bodySource === "captured" || rule.response.bodySource === "manual") &&
    isNullableString(rule.source.requestUrl) &&
    isNullableString(rule.source.requestId) &&
    typeof rule.createdAt === "number" &&
    typeof rule.updatedAt === "number"
  );
}

function getKey(tabId: number, standalone: boolean): string {
  return `${EDITOR_DRAFT_PREFIX}${tabId}${standalone ? ":workbench" : ""}`;
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}
