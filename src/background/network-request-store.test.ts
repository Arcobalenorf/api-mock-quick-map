import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequest } from "../test/fixtures";
import { NetworkRequestStore } from "./network-request-store";

let sessionState: Record<string, unknown>;

beforeEach(() => {
  sessionState = {};
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: sessionState[key] }),
        set: async (value: Record<string, unknown>) => {
          Object.assign(sessionState, value);
        },
        remove: async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete sessionState[key];
        },
      },
    },
  });
});

describe("network request store ordering", () => {
  it("keeps the newest network completion when async writes arrive out of order", async () => {
    const store = new NetworkRequestStore();
    const newer = createRequest("request-newer", 20, '{"version":"newer"}');
    const older = createRequest("request-older", 10, '{"version":"older"}');

    await store.upsert(newer);
    await store.upsert(older);

    const [stored] = await store.listForTab(1);
    expect(stored?.networkRequestId).toBe("request-newer");
    expect(stored?.responseBody).toEqual({
      available: true,
      value: '{"version":"newer"}',
      encoding: "utf8",
    });
    expect(stored?.occurrenceCount).toBe(2);
  });

  it("preserves live and Mock response snapshots independently", async () => {
    const store = new NetworkRequestStore();
    const live = createRequest("request-live", 10, '{"source":"live"}', "network");
    const mocked = createRequest("request-mock", 20, '{"source":"mock"}', "mock");

    await store.upsert(live);
    await store.upsert(mocked);

    const [stored] = await store.listForTab(1);
    expect(stored?.responseSource).toBe("mock");
    expect(stored?.responseBody).toEqual(mocked.responseBody);
    expect(stored?.lastLiveResponse?.responseBody).toEqual(live.responseBody);
    expect(stored?.lastMockResponse?.responseBody).toEqual(mocked.responseBody);
    expect(stored?.occurrenceCount).toBe(2);
  });

  it("normalizes v2 session records created before response snapshots existed", async () => {
    const legacy = createRequest("request-live", 10, '{"source":"live"}', "network");
    const { lastLiveResponse: _live, lastMockResponse: _mock, ...withoutSnapshots } = legacy;
    sessionState.discoveredRequestState = {
      schemaVersion: 2,
      requests: [withoutSnapshots],
    };

    const [stored] = await new NetworkRequestStore().listForTab(1);
    expect(stored?.lastLiveResponse?.networkRequestId).toBe("request-live");
    expect(stored?.lastMockResponse).toBeNull();
  });

  it("clears only the records belonging to the closed tab", async () => {
    const store = new NetworkRequestStore();
    await store.upsert(createRequest("tab-1", 10, "{}"));
    await store.upsert({
      ...createRequest("tab-2", 20, "{}"),
      id: "tab-2-id",
      tabId: 2,
    });

    await store.clearTab(1);

    expect(await store.listForTab(1)).toEqual([]);
    expect(await store.listForTab(2)).toHaveLength(1);
  });

  it("stores compact snapshots and enforces the per-Tab byte budget", async () => {
    const store = new NetworkRequestStore();
    const body = "x".repeat(1_500_000);
    for (let index = 0; index < 4; index += 1) {
      await store.upsert({
        ...createRequest(`large-${index}`, 10 + index, body),
        id: `large-id-${index}`,
        dedupeKey: `GET:https://example.com/api/${index}`,
        url: `https://example.com/api/${index}`,
        displayUrl: `/api/${index}`,
      });
    }

    const stored = sessionState["discoveredRequestStateV3:1"];
    const serializedBytes = new TextEncoder().encode(JSON.stringify(stored)).byteLength;
    expect(serializedBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect((stored as { requests: unknown[] }).requests).toHaveLength(4);
    expect((stored as { requests: Array<Record<string, unknown>> }).requests[0]).not.toHaveProperty(
      "responseBody",
    );
    const hydrated = await store.listForTab(1);
    expect(hydrated).toHaveLength(4);
    expect(hydrated.filter((request) => request.responseBody.available)).toHaveLength(2);
  });
});

it("coalesces bursts while respecting clear barriers", async () => {
  const store = new NetworkRequestStore();
  const writes = vi.spyOn(chrome.storage.session, "set");
  const first = Array.from({ length: 40 }, (_, index) =>
    store.upsert(createRequest("burst-" + index, index + 1, "{}")),
  );
  await Promise.all(first);
  expect(writes).toHaveBeenCalledTimes(1);
  expect((await store.listForTab(1))[0]).toMatchObject({ occurrenceCount: 40, networkRequestId: "burst-39" });
  await Promise.all([
    store.upsert(createRequest("old", 41, "{}")),
    store.clearTab(1),
    store.upsert(createRequest("new", 42, "{}")),
  ]);
  expect((await store.listForTab(1))[0]).toMatchObject({ occurrenceCount: 1, networkRequestId: "new" });
});

it("keeps endpoint metadata under upload and response pressure", async () => {
  const store = new NetworkRequestStore();
  const payload = "y".repeat(900_000);
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      store.upsert({
        ...createRequest("heavy-" + i, 10 + i, payload),
        requestBody: payload,
        dedupeKey: "POST:/submit/" + i,
      }),
    ),
  );
  const rows = await store.listForTab(1);
  expect(rows).toHaveLength(6);
  expect(rows[0]?.requestBody).toBe(payload);
  expect(rows[5]?.requestBodyOmitted).toBe(true);
  expect(rows[5]?.responseBody).toMatchObject({ available: false });
  expect(
    new TextEncoder().encode(JSON.stringify(sessionState["discoveredRequestStateV3:1"])).byteLength,
  ).toBeLessThanOrEqual(3 * 1024 * 1024);
});

describe("independent call history", () => {
  it("preserves each call and clears only the target tab", async () => {
    const store = new NetworkRequestStore();
    const calls = [
      createRequest("a", 4, "one"),
      createRequest("b", 8, "two", "mock"),
      { ...createRequest("c", 10, "third"), tabId: 3 },
    ];
    await Promise.all(calls.map((item) => store.upsert(item)));
    expect(store.historyForTab(1).map((row) => row.networkRequestId)).toEqual(["b", "a"]);
    expect(store.historyForTab(1)[0]?.lastLiveResponse).toBeNull();
    expect(store.historyForTab(1)[1]?.lastMockResponse).toBeNull();
    expect((await store.listForTab(1))[0]?.occurrenceCount).toBe(2);
    await store.clearTab(1);
    expect(store.historyForTab(1)).toHaveLength(0);
    expect(store.historyForTab(3)).toHaveLength(1);
  });
  it("bounds memory by count, keeping the most recent independent calls", async () => {
    const store = new NetworkRequestStore();
    await Promise.all(
      Array.from({ length: 270 }, (_, i) => store.upsert(createRequest(String(i), i, String(i)))),
    );
    expect(store.historyForTab(1)).toHaveLength(250);
    expect(store.historyForTab(1).at(-1)?.networkRequestId).toBe("20");
  });
});
