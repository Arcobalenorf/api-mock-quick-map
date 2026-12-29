import type { HttpMethod, MockRule, MockScenario, StoredRuleState } from "../shared/types";
import { normalizeScenario, resolveScenario } from "../domain/scenario";
import { normalizeMockRule, tryNormalizeMockRule } from "../shared/rule-validation";
import { rulesOverlap } from "../shared/rule-utils";
import { documentStore } from "./document-store";
import { MAX_RULE_DOCUMENT_BYTES } from "../shared/rule-bundle";

const RULES_KEY = "mockRuleState";
const MAX_RULE_BODY_BYTES = 2_000_000;
const MAX_RULE_STATE_BYTES = MAX_RULE_DOCUMENT_BYTES;
let migration: Promise<void> | undefined;
const DEFAULT_RULE_STATE: StoredRuleState = {
  schemaVersion: 4,
  revision: 0,
  rules: [],
};

export class UnsupportedRuleSchemaError extends Error {}
export class RuleRevisionConflictError extends Error {}

export class MockRuleRepository {
  private writeQueue = Promise.resolve();

  async getState(): Promise<StoredRuleState> {
    return readRuleState();
  }

  async list(): Promise<MockRule[]> {
    return sortRules((await this.getState()).rules);
  }

  async saveScenario(scene: MockScenario, expectedRevision: number): Promise<StoredRuleState> {
    const normalized = normalizeScenario(scene);
    return this.mutate(
      expectedRevision,
      (rules) => rules,
      (scenes) => [...scenes.filter((item) => item.id !== normalized.id), normalized],
    );
  }

  async removeScenario(id: string, expectedRevision: number): Promise<StoredRuleState> {
    return this.mutate(
      expectedRevision,
      (rules) => rules,
      (scenes) => scenes.filter((item) => item.id !== id),
    );
  }

  async duplicateScenario(id: string, expectedRevision: number, copyName?: string): Promise<StoredRuleState> {
    return this.mutate(
      expectedRevision,
      (rules) => rules,
      (scenes) => {
        const source = scenes.find((scene) => scene.id === id);
        if (source === undefined) throw new Error("要复制的场景不存在");
        const copy = normalizeScenario({
          ...structuredClone(source),
          id: crypto.randomUUID(),
          name: copyName ?? `${source.name} 副本`,
          updatedAt: Date.now(),
        });
        return [...scenes, copy];
      },
    );
  }

  async importBundle(value: unknown, expectedRevision: number): Promise<StoredRuleState> {
    if (typeof value !== "object" || value === null) throw new Error("导入文件无效");
    const bundle = value as { format?: unknown; rules?: unknown; scenarios?: unknown };
    if (
      bundle.format !== "api-mock-bundle-v1" ||
      !Array.isArray(bundle.rules) ||
      !Array.isArray(bundle.scenarios)
    )
      throw new Error("不支持的导入格式");
    const idMap = new Map<string, string>();
    const imported = bundle.rules.map((value: unknown) => {
      const rule = normalizeMockRule(value);
      if (idMap.has(rule.id)) throw new Error("导入文件含重复规则 ID");
      const id = crypto.randomUUID();
      idMap.set(rule.id, id);
      return { ...rule, id, enabled: false, revision: 1 };
    });
    const scenes = bundle.scenarios.map((value: unknown) => {
      const scene = normalizeScenario(value);
      return {
        ...scene,
        id: crypto.randomUUID(),
        selections: scene.selections.map((item) => {
          const ruleId = idMap.get(item.ruleId);
          if (ruleId === undefined) throw new Error("导入场景缺少引用的规则");
          return { ...item, ruleId };
        }),
      };
    });
    return this.mutate(
      expectedRevision,
      (rules) => [...rules, ...imported],
      (existing) => [...existing, ...scenes],
    );
  }

  async save(rule: MockRule, expectedRevision: number): Promise<StoredRuleState> {
    const normalized = normalizeMockRule(rule);
    return this.mutate(expectedRevision, (rules) => {
      assertNoEnabledConflict(rules, normalized);
      const previous = rules.find((candidate) => candidate.id === normalized.id);
      const next = {
        ...normalized,
        revision: (previous?.revision ?? 0) + 1,
        source: previous?.source ?? normalized.source,
      };
      return previous !== undefined
        ? rules.map((candidate) => (candidate.id === normalized.id ? next : candidate))
        : [next, ...rules];
    });
  }

  async remove(id: string, expectedRevision: number): Promise<StoredRuleState> {
    return this.mutate(expectedRevision, (rules) => rules.filter((rule) => rule.id !== id));
  }

  async setEnabled(id: string, enabled: boolean, expectedRevision: number): Promise<StoredRuleState> {
    const now = Date.now();
    return this.mutate(expectedRevision, (rules) => {
      const target = rules.find((rule) => rule.id === id);
      if (target === undefined) throw new Error("要更新的规则不存在");
      const updated = { ...target, enabled, updatedAt: now, revision: (target.revision ?? 0) + 1 };
      assertNoEnabledConflict(rules, updated);
      return rules.map((rule) => (rule.id === id ? updated : rule));
    });
  }

  async duplicate(id: string, expectedRevision: number, copyName?: string): Promise<StoredRuleState> {
    const now = Date.now();
    const state = await this.mutate(expectedRevision, (rules) => {
      const source = rules.find((rule) => rule.id === id);
      if (source === undefined) return rules;
      const duplicate: MockRule = {
        ...source,
        id: crypto.randomUUID(),
        revision: 1,
        name: copyName ?? `${source.name} Copy`,
        enabled: false,
        createdAt: now,
        updatedAt: now,
      };
      return [duplicate, ...rules];
    });
    return state;
  }

  private async mutate(
    expectedRevision: number,
    transform: (rules: MockRule[]) => MockRule[],
    transformScenarios: (scenes: MockScenario[]) => MockScenario[] = (scenes) => scenes,
  ): Promise<StoredRuleState> {
    let persisted = DEFAULT_RULE_STATE;
    const operation = this.writeQueue.then(async () => {
      const current = await readRuleState();
      if (current.revision !== expectedRevision) {
        throw new RuleRevisionConflictError(
          `规则已在其他窗口更新（当前 revision ${current.revision}，编辑基于 ${expectedRevision}），请重新打开后再保存`,
        );
      }
      const rules = transform(current.rules).map(normalizeMockRule);
      const scenarios = transformScenarios(current.scenarios ?? []);
      for (const scene of scenarios) resolveScenario(scene, rules);
      const next: StoredRuleState = {
        schemaVersion: 4,
        revision: current.revision + 1,
        rules,
        scenarios,
      };
      assertStorageBudget(next);
      if (typeof indexedDB === "undefined") {
        await chrome.storage.local.set({ [RULES_KEY]: next });
      } else {
        await documentStore.put("rules", next);
      }
      persisted = next;
    });
    this.writeQueue = operation.catch(() => undefined);
    await operation;
    return persisted;
  }
}

export const storageKeys = { rules: RULES_KEY } as const;

async function readRuleState(): Promise<StoredRuleState> {
  if (typeof indexedDB !== "undefined") {
    migration ??= (async () => {
      if ((await documentStore.get("rules")) !== undefined) return;
      const legacy = await chrome.storage.local.get(RULES_KEY);
      const state = parseStoredRuleState(legacy[RULES_KEY]);
      assertStorageBudget(state);
      await documentStore.put("rules", state);
      // Leave the old document intact as a migration backup.
      await chrome.storage.local.set({ ruleStorageLocation: "indexeddb-v1" });
    })().catch((cause: unknown) => {
      migration = undefined;
      throw cause;
    });
    await migration;
    return parseStoredRuleState(await documentStore.get("rules"));
  }
  const result = await chrome.storage.local.get(RULES_KEY);
  return parseStoredRuleState(result[RULES_KEY]);
}

export function parseStoredRuleState(value: unknown): StoredRuleState {
  if (value === undefined || value === null) return DEFAULT_RULE_STATE;
  if (typeof value !== "object") return DEFAULT_RULE_STATE;

  const candidate = value as {
    schemaVersion?: unknown;
    revision?: unknown;
    rules?: unknown;
    scenarios?: unknown;
  };
  if (typeof candidate.schemaVersion === "number" && candidate.schemaVersion > 4) {
    throw new UnsupportedRuleSchemaError(
      `规则数据 schema v${candidate.schemaVersion} 高于当前支持的 v4，请升级扩展后再操作`,
    );
  }
  if (!Array.isArray(candidate.rules)) return DEFAULT_RULE_STATE;

  if (candidate.schemaVersion === 4 || candidate.schemaVersion === 3) {
    const revision =
      typeof candidate.revision === "number" &&
      Number.isInteger(candidate.revision) &&
      candidate.revision >= 0
        ? candidate.revision
        : 0;
    return {
      schemaVersion: 4,
      revision,
      rules: resolveEnabledConflicts(candidate.rules.map(tryNormalizeMockRule).filter(isPresent)),
      scenarios: Array.isArray(candidate.scenarios) ? candidate.scenarios.map(normalizeScenario) : [],
    };
  }
  if (candidate.schemaVersion === 2) {
    return {
      schemaVersion: 4,
      revision: 0,
      rules: resolveEnabledConflicts(candidate.rules.map(tryNormalizeMockRule).filter(isPresent)),
    };
  }
  if (candidate.schemaVersion === 1) {
    return {
      schemaVersion: 4,
      revision: 0,
      rules: resolveEnabledConflicts(candidate.rules.map(migrateV1Rule).filter(isPresent)),
    };
  }
  if (typeof candidate.schemaVersion === "number") {
    throw new UnsupportedRuleSchemaError(
      `规则数据 schema v${candidate.schemaVersion} 高于当前支持的 v4，请升级扩展后再操作`,
    );
  }
  return DEFAULT_RULE_STATE;
}

function migrateV1Rule(value: unknown): MockRule | null {
  if (!isLegacyRule(value)) return null;
  const requestUrl = typeof value.source.requestUrl === "string" ? value.source.requestUrl : null;
  const absoluteUrl = getHttpUrl(requestUrl) ?? getHttpUrl(value.match.url);
  return tryNormalizeMockRule({
    id: value.id,
    name: value.name,
    enabled: value.enabled,
    match: {
      method: value.match.method,
      url: absoluteUrl ?? value.match.url,
      type: value.match.type,
      originMode: absoluteUrl === null ? "ignore" : "exact",
      queryMode: "exact",
    },
    response: value.response,
    source: {
      requestUrl,
      requestId: typeof value.source.requestId === "string" ? value.source.requestId : null,
    },
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  });
}

interface LegacyRuleShape {
  id: string;
  name: string;
  enabled: boolean;
  match: {
    method: HttpMethod;
    url: string;
    type: MockRule["match"]["type"];
  };
  response: MockRule["response"];
  source: { requestUrl?: unknown; requestId?: unknown };
  createdAt: number;
  updatedAt: number;
}

function isLegacyRule(value: unknown): value is LegacyRuleShape {
  if (typeof value !== "object" || value === null) return false;
  const rule = value as Partial<LegacyRuleShape>;
  return (
    typeof rule.id === "string" &&
    typeof rule.name === "string" &&
    typeof rule.enabled === "boolean" &&
    typeof rule.match === "object" &&
    rule.match !== null &&
    typeof rule.match.url === "string" &&
    typeof rule.response === "object" &&
    rule.response !== null &&
    typeof rule.source === "object" &&
    rule.source !== null &&
    typeof rule.createdAt === "number" &&
    typeof rule.updatedAt === "number"
  );
}

function assertNoEnabledConflict(rules: MockRule[], candidate: MockRule): void {
  if (!candidate.enabled) return;
  const conflict = rules.find(
    (rule) => rule.id !== candidate.id && rule.enabled && rulesOverlap(rule, candidate),
  );
  if (conflict !== undefined) {
    throw new Error(`存在匹配范围重叠的启用规则：${conflict.name}`);
  }
}

function resolveEnabledConflicts(rules: MockRule[]): MockRule[] {
  const enabledRules: MockRule[] = [];
  return sortRules(rules).map((rule) => {
    if (!rule.enabled) return rule;
    if (enabledRules.some((enabled) => rulesOverlap(enabled, rule))) {
      return { ...rule, enabled: false };
    }
    enabledRules.push(rule);
    return rule;
  });
}

function assertStorageBudget(state: StoredRuleState): void {
  for (const rule of state.rules) {
    const originalBody = rule.source.originalResponse?.responseBody;
    for (const response of [
      rule.response,
      ...(rule.variants ?? []).map((variant) => variant.response),
      ...(originalBody?.available ? [{ body: originalBody.value }] : []),
    ]) {
      const bytes = utf8Bytes(response.body);
      if (bytes > MAX_RULE_BODY_BYTES) {
        throw new Error(
          `规则 ${rule.name} 的响应 Body 为 ${formatBytes(bytes)}，超过 ${formatBytes(MAX_RULE_BODY_BYTES)} 上限`,
        );
      }
    }
  }
  const bytes = utf8Bytes(JSON.stringify(state));
  if (bytes > MAX_RULE_STATE_BYTES) {
    throw new Error(
      `Mock 规则共占用 ${formatBytes(bytes)}，超过 ${formatBytes(MAX_RULE_STATE_BYTES)} 存储预算`,
    );
  }
}

function sortRules(rules: MockRule[]): MockRule[] {
  return [...rules].sort((left, right) => right.updatedAt - left.updatedAt);
}

function getHttpUrl(value: string | null): string | null {
  if (value === null) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}
