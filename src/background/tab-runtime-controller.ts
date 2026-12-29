import type { RuntimePhase } from "../shared/types";

export interface RuntimePreference {
  captureEnabled: boolean;
  mockEnabled: boolean;
}

export interface TabRuntimeDriver {
  isCaptureEnabled(tabId: number): boolean;
  isMockEnabled(tabId: number): boolean;
  enableCapture(tabId: number): Promise<void>;
  disableCapture(tabId: number): Promise<void>;
  enableMock(tabId: number): Promise<void>;
  disableMock(tabId: number): Promise<void>;
  detach(tabId: number): Promise<void>;
  synchronizeRules(): Promise<void>;
}

interface TabRuntimeControllerOptions {
  driver: TabRuntimeDriver;
  readOrigin: (tabId: number) => Promise<string>;
  describeError: (cause: unknown, tabId: number) => Promise<string>;
  onChanged: (tabId: number) => void;
  onMockStarted?: (tabId: number) => void;
  persistDesired: (tabId: number, preference: RuntimePreference, origin: string | null) => Promise<void>;
  onDiagnostic?: (tabId: number, message: string) => void;
  restoreTimeoutMs?: number;
  restoreRetryDelayMs?: number;
  scheduleRestore?: (tabId: number, operation: () => Promise<void>) => void;
}

const RESTORE_TIMEOUT_MS = 10_000;

export class TabRuntimeController {
  private readonly desiredStates = new Map<number, RuntimePreference>();
  private readonly origins = new Map<number, string>();
  private readonly notices = new Map<number, string>();
  private readonly queues = new Map<number, Promise<void>>();
  private readonly revisions = new Map<number, number>();
  private readonly restoreTokens = new Map<number, number>();
  private readonly restoring = new Set<number>();
  private readonly failed = new Set<number>();

  constructor(private readonly options: TabRuntimeControllerOptions) {}

  getDesired(tabId: number): RuntimePreference {
    return this.desiredStates.get(tabId) ?? emptyPreference();
  }

  getOrigin(tabId: number): string | null {
    return this.origins.get(tabId) ?? null;
  }

  getNotice(tabId: number): string | null {
    return this.notices.get(tabId) ?? null;
  }

  getPhase(tabId: number, mode: keyof RuntimePreference): RuntimePhase {
    const enabled = this.getDesired(tabId)[mode];
    const actual = this.getActual(tabId)[mode];
    if (enabled && actual) return "running";
    if (enabled && this.restoring.has(tabId)) return "restoring";
    if (enabled) return "connecting";
    if (actual) return "stopping";
    return this.failed.has(tabId) ? "failed" : "off";
  }

  async setCaptureEnabled(tabId: number, enabled: boolean): Promise<void> {
    await this.updatePreference(tabId, { captureEnabled: enabled });
  }

  async setMockEnabled(tabId: number, enabled: boolean): Promise<void> {
    await this.updatePreference(tabId, { mockEnabled: enabled });
  }

  async restoreDesired(tabId: number, preference: RuntimePreference, expectedOrigin: string): Promise<void> {
    if (!preference.captureEnabled && !preference.mockEnabled) return;
    this.storeDesired(tabId, preference);
    this.origins.set(tabId, expectedOrigin);
    const token = this.beginRestore(tabId);
    this.notices.set(tabId, "正在恢复记录和 Mock...");
    this.options.onChanged(tabId);
    await this.restoreAfterReload(tabId, expectedOrigin, token);
  }

  handleDetached(tabId: number, reason: string): void {
    this.bumpRevision(tabId);
    const desired = this.getDesired(tabId);
    if (
      reason === "target_closed" &&
      this.origins.has(tabId) &&
      (desired.captureEnabled || desired.mockEnabled)
    ) {
      this.desiredStates.set(tabId, desired);
      const token = this.beginRestore(tabId);
      this.notices.set(tabId, "页面刷新，正在恢复记录和 Mock...");
      this.options.onChanged(tabId);
      const origin = this.origins.get(tabId)!;
      const restore = (): Promise<void> => this.restoreAfterReload(tabId, origin, token);
      if (this.options.scheduleRestore !== undefined) this.options.scheduleRestore(tabId, restore);
      else void restore();
      return;
    }

    this.cancelRestore(tabId);
    this.failed.add(tabId);
    this.desiredStates.delete(tabId);
    this.origins.delete(tabId);
    this.notices.set(tabId, detachNotice(reason));
    void this.options.persistDesired(tabId, emptyPreference(), null);
    this.options.onDiagnostic?.(tabId, this.notices.get(tabId)!);
    this.options.onChanged(tabId);
  }

  async handleNavigation(tabId: number, url: string): Promise<boolean> {
    const attachedOrigin = this.origins.get(tabId);
    const nextOrigin = parseHttpOrigin(url);
    if (attachedOrigin !== undefined && nextOrigin === attachedOrigin) return false;
    const desired = this.getDesired(tabId);
    const actual = this.getActual(tabId);
    if (
      attachedOrigin === undefined &&
      !desired.captureEnabled &&
      !desired.mockEnabled &&
      !actual.captureEnabled &&
      !actual.mockEnabled
    )
      return false;

    this.cancelRestore(tabId);
    this.bumpRevision(tabId);
    this.desiredStates.delete(tabId);
    this.origins.delete(tabId);
    this.notices.set(tabId, "已切换网站，原网页的记录和 Mock 已自动停止");
    this.failed.delete(tabId);
    // Reserve the whole transition before awaiting persistence. A newer start
    // must not overtake this detach while storage is still in flight.
    await this.enqueue(tabId, async () => {
      try {
        await this.options.persistDesired(tabId, emptyPreference(), null);
      } finally {
        await this.options.driver.detach(tabId);
      }
    });
    this.options.onChanged(tabId);
    return true;
  }

  async removeTab(tabId: number): Promise<void> {
    this.cancelRestore(tabId);
    this.bumpRevision(tabId);
    this.desiredStates.delete(tabId);
    this.origins.delete(tabId);
    this.notices.delete(tabId);
    this.failed.delete(tabId);
    await this.enqueue(tabId, async () => {
      try {
        await this.options.persistDesired(tabId, emptyPreference(), null);
      } finally {
        await this.options.driver.detach(tabId);
      }
    });
    this.queues.delete(tabId);
  }

  private async updatePreference(tabId: number, update: Partial<RuntimePreference>): Promise<void> {
    this.cancelRestore(tabId);
    this.failed.delete(tabId);
    const previous = this.getDesired(tabId);
    const next = { ...previous, ...update };
    const revision = this.bumpRevision(tabId);
    this.storeDesired(tabId, next);
    this.options.onChanged(tabId);

    await this.enqueue(tabId, async () => {
      if (this.revisions.get(tabId) !== revision) return;
      try {
        await this.reconcile(tabId);
        if (this.revisions.get(tabId) !== revision) return;
        await this.options.persistDesired(tabId, next, this.getOrigin(tabId));
        if (update.mockEnabled === true && !previous.mockEnabled) {
          this.options.onMockStarted?.(tabId);
        }
        this.notices.delete(tabId);
      } catch (cause: unknown) {
        if (this.revisions.get(tabId) !== revision) return;
        this.failed.add(tabId);
        if (this.revisions.get(tabId) === revision) {
          this.storeDesired(tabId, previous);
          await this.reconcile(tabId).catch(() => undefined);
          await this.options.persistDesired(tabId, previous, this.getOrigin(tabId)).catch(() => undefined);
        }
        const message = await this.options.describeError(cause, tabId);
        this.notices.set(tabId, message);
        this.options.onDiagnostic?.(tabId, message);
        throw new Error(message, { cause });
      } finally {
        this.options.onChanged(tabId);
      }
    });
  }

  private async reconcile(tabId: number): Promise<void> {
    const revision = this.revisions.get(tabId);
    const desired = this.getDesired(tabId);
    const before = this.getActual(tabId);
    const started: RuntimePreference = emptyPreference();

    try {
      if (desired.captureEnabled || desired.mockEnabled) {
        const initialOrigin = await this.options.readOrigin(tabId);
        // Scope is available before Fetch.enable can pause the first request.
        this.origins.set(tabId, initialOrigin);
        if (desired.captureEnabled && !before.captureEnabled) {
          await this.options.driver.enableCapture(tabId);
          started.captureEnabled = true;
        }
        if (desired.mockEnabled && !before.mockEnabled) {
          await this.options.driver.synchronizeRules();
          await this.options.driver.enableMock(tabId);
          started.mockEnabled = true;
        }
        const currentOrigin = await this.options.readOrigin(tabId);
        if (this.revisions.get(tabId) !== revision) throw new Error("操作已被新的页面状态替代");
        if (currentOrigin !== initialOrigin) {
          throw new Error(`页面在启用过程中从 ${initialOrigin} 跳转到 ${currentOrigin}，请重试`);
        }
        this.origins.set(tabId, currentOrigin);
      }

      if (!desired.captureEnabled && this.options.driver.isCaptureEnabled(tabId)) {
        await this.options.driver.disableCapture(tabId);
      }
      if (!desired.mockEnabled && this.options.driver.isMockEnabled(tabId)) {
        await this.options.driver.disableMock(tabId);
      }
      if (!desired.captureEnabled && !desired.mockEnabled) {
        this.origins.delete(tabId);
        await this.options.driver.detach(tabId);
      }
    } catch (cause: unknown) {
      if (started.captureEnabled) {
        await this.options.driver.disableCapture(tabId).catch(() => undefined);
      }
      if (started.mockEnabled) {
        await this.options.driver.disableMock(tabId).catch(() => undefined);
      }
      throw cause;
    }
  }

  private async restoreAfterReload(tabId: number, expectedOrigin: string, token: number): Promise<void> {
    const deadline = Date.now() + (this.options.restoreTimeoutMs ?? RESTORE_TIMEOUT_MS);
    let lastError: unknown = new Error("等待新页面调试目标超时");

    while (Date.now() < deadline && this.isCurrentRestore(tabId, token)) {
      try {
        const currentOrigin = await this.options.readOrigin(tabId);
        if (currentOrigin !== expectedOrigin) {
          throw new Error(`页面已从 ${expectedOrigin} 切换到 ${currentOrigin}`);
        }
        await this.enqueue(tabId, async () => {
          if (!this.isCurrentRestore(tabId, token)) return;
          await this.reconcile(tabId);
        });
        if (!this.isCurrentRestore(tabId, token)) return;
        this.origins.set(tabId, expectedOrigin);
        this.notices.delete(tabId);
        this.restoring.delete(tabId);
        this.options.onChanged(tabId);
        return;
      } catch (cause: unknown) {
        lastError = cause;
        if (!this.isCurrentRestore(tabId, token)) return;
        await this.enqueue(tabId, async () => {
          if (this.isCurrentRestore(tabId, token))
            await this.options.driver.detach(tabId).catch(() => undefined);
        });
        await delay(this.options.restoreRetryDelayMs ?? 50);
      }
    }

    if (!this.isCurrentRestore(tabId, token)) return;
    const message = await this.options.describeError(lastError, tabId);
    if (!this.isCurrentRestore(tabId, token)) return;
    this.cancelRestore(tabId);
    this.bumpRevision(tabId);
    this.desiredStates.delete(tabId);
    this.origins.delete(tabId);
    await this.enqueue(tabId, async () => {
      await this.options.persistDesired(tabId, emptyPreference(), null).catch(() => undefined);
      await this.options.driver.detach(tabId).catch(() => undefined);
    });
    this.notices.set(tabId, `页面刷新后无法恢复记录和 Mock：${message}`);
    this.failed.add(tabId);
    this.options.onDiagnostic?.(tabId, this.notices.get(tabId)!);
    this.options.onChanged(tabId);
  }

  private getActual(tabId: number): RuntimePreference {
    return {
      captureEnabled: this.options.driver.isCaptureEnabled(tabId),
      mockEnabled: this.options.driver.isMockEnabled(tabId),
    };
  }

  private storeDesired(tabId: number, state: RuntimePreference): void {
    if (!state.captureEnabled && !state.mockEnabled) {
      this.desiredStates.delete(tabId);
      return;
    }
    this.desiredStates.set(tabId, state);
  }

  private enqueue(tabId: number, operation: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(tabId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.queues.set(tabId, current);
    return current.finally(() => {
      if (this.queues.get(tabId) === current) this.queues.delete(tabId);
    });
  }

  private bumpRevision(tabId: number): number {
    const next = (this.revisions.get(tabId) ?? 0) + 1;
    this.revisions.set(tabId, next);
    return next;
  }

  private beginRestore(tabId: number): number {
    this.restoring.add(tabId);
    this.failed.delete(tabId);
    const token = (this.restoreTokens.get(tabId) ?? 0) + 1;
    this.restoreTokens.set(tabId, token);
    return token;
  }

  private cancelRestore(tabId: number): void {
    this.restoring.delete(tabId);
    this.restoreTokens.set(tabId, (this.restoreTokens.get(tabId) ?? 0) + 1);
  }

  private isCurrentRestore(tabId: number, token: number): boolean {
    return this.restoreTokens.get(tabId) === token;
  }
}

function emptyPreference(): RuntimePreference {
  return { captureEnabled: false, mockEnabled: false };
}

function parseHttpOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function detachNotice(reason: string): string {
  if (reason === "canceled_by_user") return "调试会话已被浏览器或 DevTools 终止";
  if (reason === "target_closed") return "目标页面已关闭";
  return `调试会话已断开（${reason}）`;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
