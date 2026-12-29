import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockRule } from "../shared/types";
import { loadEditorDraft, parseEditorDraft, saveEditorDraft, storeDraftOnExit } from "./editor-draft-store";

let sessionState: Record<string, unknown>;

beforeEach(() => {
  sessionState = {};
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: sessionState[key] }),
        set: async (value: Record<string, unknown>) => Object.assign(sessionState, value),
        remove: async (key: string) => {
          delete sessionState[key];
        },
      },
    },
  });
});

describe("editor draft storage", () => {
  it("persists and restores a structurally complete v2 draft", async () => {
    const baseline = createRule("{}");
    const draft = { ...baseline, response: { ...baseline.response, body: '{"name":"Ada"}' } };

    await saveEditorDraft(7, draft, baseline, 3);

    await expect(loadEditorDraft(7)).resolves.toMatchObject({
      schemaVersion: 2,
      tabId: 7,
      draft,
      baseline,
      revision: 3,
    });
  });

  it("rejects shallow or malformed draft records", () => {
    expect(
      parseEditorDraft(
        {
          schemaVersion: 2,
          tabId: 7,
          draft: { id: "draft", match: {}, response: { body: "", headers: {} } },
          baseline: createRule("{}"),
          revision: 0,
          updatedAt: 1,
        },
        7,
      ),
    ).toBeNull();
  });

  it("refuses a draft pair that would consume the reserved session budget", async () => {
    const oversized = createRule("x".repeat(2_100_000));
    await expect(saveEditorDraft(7, oversized, oversized, 0)).rejects.toThrow("超过");
  });
});

function createRule(body: string): MockRule {
  return {
    id: "rule-1",
    name: "GET /api/user",
    enabled: false,
    match: {
      method: "GET",
      url: "https://example.com/api/user",
      type: "exact",
      originMode: "exact",
      queryMode: "exact",
    },
    response: {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body,
      bodyType: "json",
      bodySource: "captured",
    },
    source: { requestUrl: "https://example.com/api/user", requestId: "request-1" },
    createdAt: 1,
    updatedAt: 1,
  };
}

it("does not erase a side panel draft when the standalone editor saves", async () => {
  const rule = createRule("{}");
  await saveEditorDraft(7, createRule('{"a":1}'), rule, 1);
  await saveEditorDraft(7, createRule('{"b":2}'), rule, 1, true);
  expect((await loadEditorDraft(7))?.draft.response.body).toBe('{"a":1}');
  expect((await loadEditorDraft(7, true))?.draft.response.body).toBe('{"b":2}');
});

describe("drafts when leaving during a save", () => {
  const baseline = createRule("{}");
  const submitted = createRule('{"step":1}');
  const newer = createRule('{"step":2}');
  const saved = { rule: { ...submitted, revision: 3 }, revision: 8 };
  const snapshot = { draft: submitted, baseline, revision: 7 };

  it("removes the recovery copy when the exact draft was saved", async () => {
    await storeDraftOnExit(7, false, snapshot, { submitted, result: Promise.resolve(saved) });
    expect(await loadEditorDraft(7)).toBeNull();
  });

  it("can resume unsaved typing against the newly committed revision", async () => {
    await storeDraftOnExit(
      7,
      false,
      { ...snapshot, draft: newer },
      { submitted, result: Promise.resolve(saved) },
    );
    expect(await loadEditorDraft(7)).toMatchObject({
      draft: { ...newer, revision: 3 },
      baseline: saved.rule,
      revision: 8,
    });
  });

  it("keeps the recovery copy when saving the rule failed", async () => {
    const result = Promise.reject(new Error("storage unavailable"));
    await expect(storeDraftOnExit(7, false, snapshot, { submitted, result })).rejects.toThrow(
      "storage unavailable",
    );
    expect(await loadEditorDraft(7)).toMatchObject(snapshot);
  });

  it("leaves another editor's draft alone when an old save resolves", async () => {
    let release!: (value: typeof saved) => void;
    const result = new Promise<typeof saved>((resolve) => {
      release = resolve;
    });
    const flush = storeDraftOnExit(7, false, snapshot, { submitted, result });
    expect((await loadEditorDraft(7))?.pendingSaveId).toBeTruthy();
    await saveEditorDraft(7, newer, baseline, 9);
    release(saved);
    await flush;
    expect(await loadEditorDraft(7)).toMatchObject({ draft: newer, baseline, revision: 9 });
  });
});
