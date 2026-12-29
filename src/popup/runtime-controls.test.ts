import { afterEach, describe, expect, it, vi } from "vitest";
import type { CaptureState } from "../shared/types";
import { fixtureRule } from "../test/fixtures";
import { getTabById, setCaptureState, setMockState, setCaptureOptions } from "./extension-api";
import { createRuntimeControls } from "./runtime-controls";
import type { Workspace } from "./use-workspace";

vi.mock("./extension-api", () => ({
  getTabById: vi.fn(),
  setCaptureState: vi.fn(),
  setMockState: vi.fn(),
  setCaptureOptions: vi.fn(),
}));

const tab = {
  id: 42,
  url: "https://app.example.com/home",
  origin: "https://app.example.com",
  debuggerAccess: true,
  debuggerAccessReason: null,
  label: "app.example.com",
};
const capture: CaptureState = {
  enabled: true,
  connected: true,
  targetOrigin: tab.origin,
  responseBodyCapture: "debugger",
  notice: null,
  options: { disableCache: false, bypassServiceWorker: false, preserveLog: true },
};

function setup() {
  const reload = vi.fn();
  vi.stubGlobal("chrome", { tabs: { reload } });
  const notify = vi.fn();
  const change = {
    isCurrent: vi.fn(() => true),
    currentCapture: vi.fn(() => capture),
    finishCapture: vi.fn((state: CaptureState) => state),
    finishMock: vi.fn(),
  };
  const runRuntimeChange: Workspace["runRuntimeChange"] = (_channel, action) => action(tab, change);
  const workspace = {
    activeTab: tab,
    rules: [fixtureRule(), fixtureRule({ enabled: false }), fixtureRule({ pageOrigin: "https://else.test" })],
    ruleRevision: 3,
    runRuntimeChange,
    setActiveTab: vi.fn(),
    acceptRuleState: vi.fn(),
    capture,
  };
  vi.mocked(getTabById).mockResolvedValue(tab);
  vi.mocked(setCaptureState).mockResolvedValue(capture);
  return { controls: createRuntimeControls(workspace, notify), change, reload, notify };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("runtime controls", () => {
  it("rejects starting a recording or Mock on a different site", async () => {
    const { controls, reload } = setup();
    vi.mocked(getTabById).mockResolvedValue({ ...tab, origin: "https://other.test" });
    await expect(controls.toggleCapture(true, true)).rejects.toThrow();
    await expect(controls.toggleMock(true)).rejects.toThrow();
    expect(setCaptureState).not.toHaveBeenCalled();
    expect(setMockState).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload after capture stops during the final address lookup", async () => {
    const { controls, change, reload } = setup();
    change.currentCapture.mockReturnValue({ ...capture, enabled: false, connected: false });
    await controls.toggleCapture(true, true);
    expect(setCaptureState).toHaveBeenCalledWith(tab.id, true, tab.origin);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads only when requested and the page still matches", async () => {
    const { controls, reload } = setup();
    await controls.toggleCapture(true);
    expect(reload).not.toHaveBeenCalled();
    await controls.toggleCapture(true, true);
    expect(reload).toHaveBeenCalledExactlyOnceWith(tab.id, { bypassCache: true });
    vi.mocked(getTabById)
      .mockResolvedValueOnce(tab)
      .mockResolvedValueOnce({ ...tab, origin: "https://else.test" });
    await controls.toggleCapture(true, true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("preserves the other capture options and uses the returned snapshot", async () => {
    const { controls, change } = setup();
    const options = { disableCache: true, bypassServiceWorker: false, preserveLog: true };
    const reply = { ...capture, options };
    vi.mocked(setCaptureOptions).mockResolvedValue(reply);
    await controls.changeOption("disableCache", true);
    expect(setCaptureOptions).toHaveBeenCalledWith(tab.id, tab.origin, options);
    expect(change.finishCapture).toHaveBeenCalledWith(reply);
    expect(capture.options?.disableCache).toBe(false);
  });

  it("counts only enabled rules that apply to the target site", () => {
    expect(setup().controls.enabledCount).toBe(1);
  });
});
