import type { RuntimeDiagnostic } from "../shared/types";

const DIAGNOSTIC_KEY_PREFIX = "runtimeDiagnosticsV1:";
const MAX_DIAGNOSTICS_PER_TAB = 20;
const MAX_DIAGNOSTIC_MESSAGE_LENGTH = 1_000;

interface StoredDiagnostics {
  schemaVersion: 1;
  tabId: number;
  diagnostics: RuntimeDiagnostic[];
}

export class RuntimeDiagnosticsStore {
  private writeQueue = Promise.resolve();

  async list(tabId: number): Promise<RuntimeDiagnostic[]> {
    return (await readState(tabId)).diagnostics;
  }

  async add(
    diagnostic: Omit<RuntimeDiagnostic, "id" | "occurredAt"> & {
      id?: string;
      occurredAt?: number;
    },
  ): Promise<RuntimeDiagnostic[]> {
    return this.mutate(diagnostic.tabId, (current) =>
      [
        {
          ...diagnostic,
          message: diagnostic.message.slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH),
          id: diagnostic.id ?? crypto.randomUUID(),
          occurredAt: diagnostic.occurredAt ?? Date.now(),
        },
        ...current,
      ].slice(0, MAX_DIAGNOSTICS_PER_TAB),
    );
  }

  async clear(tabId: number): Promise<void> {
    const operation = this.writeQueue.then(() => chrome.storage.session.remove(getKey(tabId)));
    this.writeQueue = operation.catch(() => undefined);
    await operation;
  }

  private async mutate(
    tabId: number,
    transform: (current: RuntimeDiagnostic[]) => RuntimeDiagnostic[],
  ): Promise<RuntimeDiagnostic[]> {
    let diagnostics: RuntimeDiagnostic[] = [];
    const operation = this.writeQueue.then(async () => {
      diagnostics = transform((await readState(tabId)).diagnostics);
      const state: StoredDiagnostics = { schemaVersion: 1, tabId, diagnostics };
      await chrome.storage.session.set({ [getKey(tabId)]: state });
    });
    this.writeQueue = operation.catch(() => undefined);
    await operation;
    return diagnostics;
  }
}

async function readState(tabId: number): Promise<StoredDiagnostics> {
  const key = getKey(tabId);
  const result = await chrome.storage.session.get(key);
  return parseStoredDiagnostics(result[key], tabId);
}

export function parseStoredDiagnostics(value: unknown, tabId: number): StoredDiagnostics {
  const empty: StoredDiagnostics = { schemaVersion: 1, tabId, diagnostics: [] };
  if (typeof value !== "object" || value === null) return empty;
  const state = value as { schemaVersion?: unknown; tabId?: unknown; diagnostics?: unknown };
  if (state.schemaVersion !== 1 || state.tabId !== tabId || !Array.isArray(state.diagnostics)) {
    return empty;
  }
  return {
    schemaVersion: 1,
    tabId,
    diagnostics: state.diagnostics
      .map(normalizeDiagnostic)
      .filter(isPresent)
      .sort((left, right) => right.occurredAt - left.occurredAt)
      .slice(0, MAX_DIAGNOSTICS_PER_TAB),
  };
}

function normalizeDiagnostic(value: unknown): RuntimeDiagnostic | null {
  if (typeof value !== "object" || value === null) return null;
  const diagnostic = value as Partial<RuntimeDiagnostic>;
  if (
    typeof diagnostic.id !== "string" ||
    typeof diagnostic.tabId !== "number" ||
    (diagnostic.level !== "info" && diagnostic.level !== "warning" && diagnostic.level !== "error") ||
    (diagnostic.code !== "DEBUGGER_ATTACH_FAILED" &&
      diagnostic.code !== "DEBUGGER_DETACHED" &&
      diagnostic.code !== "CAPTURE_INCOMPLETE" &&
      diagnostic.code !== "RUNTIME_RESTORE_FAILED" &&
      diagnostic.code !== "MOCK_FULFILL_FAILED") ||
    typeof diagnostic.message !== "string" ||
    diagnostic.message.length > MAX_DIAGNOSTIC_MESSAGE_LENGTH ||
    typeof diagnostic.occurredAt !== "number" ||
    (diagnostic.ruleId !== null && typeof diagnostic.ruleId !== "string")
  )
    return null;
  return diagnostic as RuntimeDiagnostic;
}

function getKey(tabId: number): string {
  return `${DIAGNOSTIC_KEY_PREFIX}${tabId}`;
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}
