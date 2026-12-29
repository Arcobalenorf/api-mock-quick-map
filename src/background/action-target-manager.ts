import { parseHttpOrigin, readTabAddress } from "../shared/tab-address";

const ACTION_TARGETS_KEY = "sidePanelTargetsV1";

interface StoredActionTarget {
  tabId: number;
  capturedAt: number;
}

type StoredActionTargets = Record<string, StoredActionTarget>;

export class ActionTargetManager {
  private writeQueue = Promise.resolve();

  async openForTab(tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined || tab.windowId < 0) {
      throw new Error("Chrome 未提供有效的点击来源 Tab");
    }

    const storeTarget = this.storeTarget(tab.windowId, tab.id);
    // Use the manifest's window-wide panel so switching tabs keeps it visible.
    // Open synchronously while the toolbar gesture is still active.
    const openPanel = chrome.sidePanel.open({ windowId: tab.windowId });
    try {
      await Promise.all([storeTarget, openPanel]);
      await chrome.runtime
        .sendMessage({
          type: "ACTION_TARGET_CHANGED",
          tabId: tab.id,
          windowId: tab.windowId,
        })
        .catch(() => undefined);
    } catch (cause: unknown) {
      await this.removeTarget(tab.windowId, tab.id).catch(() => undefined);
      throw cause;
    }
  }

  async bindCurrent(windowId: number, tabId: number, expectedOrigin: string): Promise<void> {
    await this.mutate(async (targets) => {
      await assertCurrentPage(windowId, tabId, expectedOrigin);
      return { ...targets, [String(windowId)]: { tabId, capturedAt: Date.now() } };
    });
  }

  async resolve(windowId: number): Promise<number> {
    const targets = await readTargets();
    const target = targets[String(windowId)];
    if (target === undefined) {
      throw new Error("侧栏尚未绑定网页，请连接当前网页");
    }
    try {
      const tab = await chrome.tabs.get(target.tabId);
      if (tab.windowId !== windowId) throw new Error("标签页已移至其他窗口");
    } catch {
      await this.removeTarget(windowId, target.tabId).catch(() => undefined);
      throw new Error("原标签页已关闭或移出本窗口，请连接当前网页");
    }
    return target.tabId;
  }

  async removeTab(tabId: number): Promise<void> {
    await this.mutate((targets) =>
      Object.fromEntries(Object.entries(targets).filter(([, target]) => target.tabId !== tabId)),
    );
  }

  private async storeTarget(windowId: number, tabId: number): Promise<void> {
    await this.mutate((targets) => ({
      ...targets,
      [String(windowId)]: { tabId, capturedAt: Date.now() },
    }));
  }

  private async removeTarget(windowId: number, tabId: number): Promise<void> {
    await this.mutate((targets) => {
      if (targets[String(windowId)]?.tabId !== tabId) return targets;
      const next = { ...targets };
      delete next[String(windowId)];
      return next;
    });
  }

  private async mutate(
    transform: (targets: StoredActionTargets) => StoredActionTargets | Promise<StoredActionTargets>,
  ): Promise<void> {
    const operation = this.writeQueue.then(async () => {
      const next = await transform(await readTargets());
      await chrome.storage.session.set({ [ACTION_TARGETS_KEY]: next });
    });
    this.writeQueue = operation.catch(() => undefined);
    return operation;
  }
}

export async function assertCurrentPage(
  windowId: number,
  tabId: number,
  expectedOrigin: string,
): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  if (
    tab.windowId !== windowId ||
    !tab.active ||
    parseHttpOrigin(await readTabAddress(tab)) !== expectedOrigin
  ) {
    throw new Error("当前网页已变化，请重新切换");
  }
}

async function readTargets(): Promise<StoredActionTargets> {
  const result = await chrome.storage.session.get(ACTION_TARGETS_KEY);
  const value: unknown = result[ACTION_TARGETS_KEY];
  if (typeof value !== "object" || value === null) return {};

  const targets: StoredActionTargets = {};
  for (const [windowId, entry] of Object.entries(value)) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as { tabId?: unknown; capturedAt?: unknown };
    if (typeof candidate.tabId !== "number" || typeof candidate.capturedAt !== "number") {
      continue;
    }
    targets[windowId] = { tabId: candidate.tabId, capturedAt: candidate.capturedAt };
  }
  return targets;
}
