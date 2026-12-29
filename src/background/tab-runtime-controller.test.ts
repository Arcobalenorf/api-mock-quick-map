import { describe, expect, it, vi } from "vitest";
import {
  TabRuntimeController,
  type RuntimePreference,
  type TabRuntimeDriver,
} from "./tab-runtime-controller";

function createHarness(
  options: {
    readOrigin?: () => Promise<string>;
    restoreTimeoutMs?: number;
    restoreRetryDelayMs?: number;
  } = {},
) {
  const actual: RuntimePreference = { captureEnabled: false, mockEnabled: false };
  const driver: TabRuntimeDriver = {
    isCaptureEnabled: () => actual.captureEnabled,
    isMockEnabled: () => actual.mockEnabled,
    enableCapture: vi.fn(async () => {
      actual.captureEnabled = true;
    }),
    disableCapture: vi.fn(async () => {
      actual.captureEnabled = false;
    }),
    enableMock: vi.fn(async () => {
      actual.mockEnabled = true;
    }),
    disableMock: vi.fn(async () => {
      actual.mockEnabled = false;
    }),
    detach: vi.fn(async () => {
      actual.captureEnabled = false;
      actual.mockEnabled = false;
    }),
    synchronizeRules: vi.fn(async () => undefined),
  };
  let origin = "https://example.com";
  const changed = vi.fn();
  const persistDesired = vi.fn(async () => undefined);
  const controller = new TabRuntimeController({
    driver,
    readOrigin: options.readOrigin ?? vi.fn(async () => origin),
    describeError: vi.fn(async (cause) => (cause instanceof Error ? cause.message : String(cause))),
    onChanged: changed,
    persistDesired,
    restoreTimeoutMs: options.restoreTimeoutMs,
    restoreRetryDelayMs: options.restoreRetryDelayMs,
  });
  return {
    actual,
    controller,
    driver,
    changed,
    persistDesired,
    setOrigin: (value: string) => {
      origin = value;
    },
  };
}

describe("TabRuntimeController", () => {
  it("does not resurrect a saved preference when navigation interrupts startup", async () => {
    const { controller, driver, actual, persistDesired, setOrigin } = createHarness();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(driver.enableMock).mockImplementationOnce(async () => {
      await blocked;
      actual.mockEnabled = true;
    });
    const starting = controller.setMockEnabled(7, true);
    await vi.waitFor(() => expect(driver.enableMock).toHaveBeenCalled());
    setOrigin("https://other.example.com");
    const navigation = controller.handleNavigation(7, "https://other.example.com");
    release();
    await Promise.all([starting, navigation]);
    expect(controller.getDesired(7).mockEnabled).toBe(false);
    expect(controller.getPhase(7, "mockEnabled")).toBe("off");
    expect(persistDesired).toHaveBeenLastCalledWith(7, { captureEnabled: false, mockEnabled: false }, null);
  });
  it("serializes concurrent preferences and converges both modes", async () => {
    const { actual, controller, driver } = createHarness();
    await Promise.all([controller.setCaptureEnabled(7, true), controller.setMockEnabled(7, true)]);

    expect(actual).toEqual({ captureEnabled: true, mockEnabled: true });
    expect(driver.enableCapture).toHaveBeenCalledTimes(1);
    expect(driver.enableMock).toHaveBeenCalledTimes(1);
  });

  it("keeps Mock desired when capture is disabled during reload recovery", async () => {
    const { actual, controller } = createHarness();
    await Promise.all([controller.setCaptureEnabled(7, true), controller.setMockEnabled(7, true)]);
    actual.captureEnabled = false;
    actual.mockEnabled = false;
    controller.handleDetached(7, "target_closed");

    await controller.setCaptureEnabled(7, false);

    expect(controller.getDesired(7)).toEqual({ captureEnabled: false, mockEnabled: true });
    expect(actual).toEqual({ captureEnabled: false, mockEnabled: true });
  });

  it("stops both modes and records a notice after cross-Origin navigation", async () => {
    const { actual, controller } = createHarness();
    await controller.setMockEnabled(7, true);

    await expect(controller.handleNavigation(7, "https://other.example/page")).resolves.toBe(true);

    expect(actual).toEqual({ captureEnabled: false, mockEnabled: false });
    expect(controller.getDesired(7)).toEqual({ captureEnabled: false, mockEnabled: false });
    expect(controller.getNotice(7)).toContain("自动停止");
  });

  it("moves to an off error state when same-Origin restoration times out", async () => {
    const { actual, controller, persistDesired } = createHarness({
      readOrigin: async () => {
        throw new Error("target unavailable");
      },
      restoreTimeoutMs: 5,
      restoreRetryDelayMs: 1,
    });

    await controller.restoreDesired(7, { captureEnabled: true, mockEnabled: true }, "https://example.com");

    expect(actual).toEqual({ captureEnabled: false, mockEnabled: false });
    expect(controller.getDesired(7)).toEqual({ captureEnabled: false, mockEnabled: false });
    expect(controller.getNotice(7)).toContain("无法恢复");
    expect(persistDesired).toHaveBeenLastCalledWith(7, { captureEnabled: false, mockEnabled: false }, null);
  });
});
