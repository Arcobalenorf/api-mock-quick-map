import type { RuntimePreference } from "./tab-runtime-controller";

const RUNTIME_PREFERENCES_KEY = "tabRuntimePreferencesV1";

export interface PersistedRuntimePreference extends RuntimePreference {
  tabId: number;
  origin: string;
  updatedAt: number;
}

interface StoredRuntimePreferences {
  schemaVersion: 1;
  tabs: Record<string, PersistedRuntimePreference>;
}

export class RuntimePreferenceStore {
  private writeQueue = Promise.resolve();

  async list(): Promise<PersistedRuntimePreference[]> {
    return Object.values(await readState());
  }

  async save(tabId: number, preference: RuntimePreference, origin: string | null): Promise<void> {
    if ((!preference.captureEnabled && !preference.mockEnabled) || origin === null) {
      await this.remove(tabId);
      return;
    }
    await this.mutate((tabs) => ({
      ...tabs,
      [String(tabId)]: {
        tabId,
        origin,
        ...preference,
        updatedAt: Date.now(),
      },
    }));
  }

  async remove(tabId: number): Promise<void> {
    await this.mutate((tabs) => {
      const next = { ...tabs };
      delete next[String(tabId)];
      return next;
    });
  }

  private async mutate(
    transform: (
      tabs: Record<string, PersistedRuntimePreference>,
    ) => Record<string, PersistedRuntimePreference>,
  ): Promise<void> {
    const operation = this.writeQueue.then(async () => {
      const next: StoredRuntimePreferences = {
        schemaVersion: 1,
        tabs: transform(await readState()),
      };
      await chrome.storage.session.set({ [RUNTIME_PREFERENCES_KEY]: next });
    });
    this.writeQueue = operation.catch(() => undefined);
    return operation;
  }
}

async function readState(): Promise<Record<string, PersistedRuntimePreference>> {
  const result = await chrome.storage.session.get(RUNTIME_PREFERENCES_KEY);
  return parseRuntimePreferences(result[RUNTIME_PREFERENCES_KEY]);
}

export function parseRuntimePreferences(value: unknown): Record<string, PersistedRuntimePreference> {
  if (typeof value !== "object" || value === null) return {};
  const candidate = value as { schemaVersion?: unknown; tabs?: unknown };
  if (candidate.schemaVersion !== 1 || typeof candidate.tabs !== "object" || candidate.tabs === null)
    return {};

  const tabs: Record<string, PersistedRuntimePreference> = {};
  for (const [key, entry] of Object.entries(candidate.tabs)) {
    if (typeof entry !== "object" || entry === null) continue;
    const preference = entry as Partial<PersistedRuntimePreference>;
    if (
      typeof preference.tabId !== "number" ||
      String(preference.tabId) !== key ||
      typeof preference.origin !== "string" ||
      !isHttpOrigin(preference.origin) ||
      typeof preference.captureEnabled !== "boolean" ||
      typeof preference.mockEnabled !== "boolean" ||
      typeof preference.updatedAt !== "number" ||
      !Number.isFinite(preference.updatedAt) ||
      (!preference.captureEnabled && !preference.mockEnabled)
    )
      continue;
    tabs[key] = preference as PersistedRuntimePreference;
  }
  return tabs;
}

function isHttpOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === value;
  } catch {
    return false;
  }
}
