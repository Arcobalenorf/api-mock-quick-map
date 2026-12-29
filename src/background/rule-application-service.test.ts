import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockRuleRepository } from "../storage/rule-repository";
import type { MockRule } from "../shared/types";
import { RuleApplicationService } from "./rule-application-service";

const rule: MockRule = {
  id: "user",
  name: "User",
  enabled: false,
  match: {
    method: "GET",
    url: "https://api.example.com/user",
    type: "exact",
    originMode: "exact",
    queryMode: "exact",
  },
  response: { statusCode: 200, body: "{}", bodyType: "json", bodySource: "manual", headers: {} },
  source: { requestUrl: null, requestId: null },
  createdAt: 1,
  updatedAt: 1,
};

beforeEach(() => {
  const storage: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: storage[key] }),
        set: async (next: Record<string, unknown>) => {
          Object.assign(storage, structuredClone(next));
        },
      },
    },
  });
});

function setup() {
  const repository = new MockRuleRepository();
  const ports = {
    synchronize: vi.fn<(rules: readonly MockRule[]) => Promise<void>>(async () => {}),
    publish: vi.fn(async () => {}),
    readOrigin: vi.fn(async () => "https://app.example.com"),
    start: vi.fn(async () => {}),
  };
  return { repository, ports, service: new RuleApplicationService(repository, ports) };
}

describe("apply command", () => {
  it("saves, scopes, loads and starts in one operation", async () => {
    const { service, ports } = setup();
    const result = await service.apply(rule, 0, 7, "https://app.example.com");
    expect(result).toMatchObject({
      applied: true,
      ruleState: {
        revision: 1,
        rules: [{ enabled: true, pageOrigin: "https://app.example.com", revision: 1 }],
      },
    });
    expect(ports.start).toHaveBeenCalledWith(7);
    expect(ports.synchronize.mock.invocationCallOrder[0]).toBeLessThan(
      ports.start.mock.invocationCallOrder[0]!,
    );
  });
  it("returns the saved revision after attach failure so retry works", async () => {
    const { service, ports } = setup();
    ports.start.mockRejectedValueOnce(new Error("DevTools occupied"));
    const first = await service.apply(rule, 0, 7, "https://app.example.com");
    expect(first).toMatchObject({ applied: false, error: "DevTools occupied", ruleState: { revision: 1 } });
    const second = await service.apply(
      first.ruleState.rules[0]!,
      first.ruleState.revision,
      7,
      "https://app.example.com",
    );
    expect(second.applied).toBe(true);
  });
  it("does not save or enable on a stale target", async () => {
    const { service, repository, ports } = setup();
    await expect(service.apply(rule, 0, 7, "https://old.example.com")).rejects.toThrow("跨域导航");
    expect((await repository.getState()).rules).toEqual([]);
    expect(ports.start).not.toHaveBeenCalled();
  });
  it("does not start after navigation during snapshot installation", async () => {
    const { service, ports } = setup();
    ports.readOrigin
      .mockResolvedValueOnce("https://app.example.com")
      .mockResolvedValue("https://other.example.com");
    expect(await service.apply(rule, 0, 7, "https://app.example.com")).toMatchObject({
      applied: false,
      ruleState: { revision: 1 },
    });
    expect(ports.start).not.toHaveBeenCalled();
  });
  it("serializes installation as well as storage to prevent old snapshots winning", async () => {
    const { service, repository, ports } = setup();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    ports.synchronize.mockImplementationOnce(async () => waiting);
    const first = service.commit(() => repository.save(rule, 0));
    const second = service.commit(() =>
      repository.save({ ...rule, response: { ...rule.response, body: '{"new":true}' } }, 1),
    );
    await vi.waitFor(() => expect(ports.synchronize).toHaveBeenCalledTimes(1));
    expect((await repository.getState()).revision).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(ports.synchronize.mock.calls[1]?.[0][0]?.response.body).toBe('{"new":true}');
  });
});

it("applies exactly the enabled rules for the current page without rewriting the library", async () => {
  const { repository, ports } = setup();
  const installDefaults = vi.fn(async () => {});
  const service = new RuleApplicationService(repository, { ...ports, installDefaults });
  const origin = "https://app.example.com";
  await repository.save({ ...rule, pageOrigin: origin, enabled: true }, 0);
  await repository.save({ ...rule, id: "off", pageOrigin: origin, enabled: false }, 1);
  await repository.save({ ...rule, id: "other", pageOrigin: "https://other.example", enabled: true }, 2);
  await expect(service.applyDefaults(7, origin, 2)).rejects.toThrow("规则已变化");
  expect(installDefaults).not.toHaveBeenCalled();
  const state = await service.applyDefaults(7, origin, 3);
  expect(state.revision).toBe(3);
  expect(installDefaults).toHaveBeenCalledWith(
    7,
    origin,
    [expect.objectContaining({ id: rule.id })],
    expect.anything(),
  );
  expect(ports.start).toHaveBeenCalledOnce();
});
