export const SESSION_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024;

// Requests and editor drafts share chrome.storage.session. Keep explicit headroom
// for runtime preferences, diagnostics, indexes, and serialized object overhead.
export const REQUEST_SESSION_BUDGET_BYTES = 4 * 1024 * 1024;
export const REQUEST_TAB_BUDGET_BYTES = 3 * 1024 * 1024;
export const EDITOR_DRAFT_BUDGET_BYTES = 4 * 1024 * 1024;

export function measureSerializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
