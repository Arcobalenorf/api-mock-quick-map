import type { TabRuntimeController } from "./tab-runtime-controller";
import type { TabScenarioStore } from "./tab-scenario-store";
import type { TabOperationCoordinator } from "./tab-operation-coordinator";

interface LifecyclePorts {
  ready: () => Promise<void>;
  runtime: Pick<TabRuntimeController, "getOrigin" | "handleNavigation" | "removeTab" | "setMockEnabled">;
  snapshots: Pick<TabScenarioStore, "get" | "removeOutsideOrigin" | "remove">;
  release: (tabId: number) => void;
  onNavigation: (tabId: number) => Promise<void>;
  onRemoved: (tabId: number) => Promise<void>;
}

export class TabLifecycleService {
  constructor(
    private readonly tabs: TabOperationCoordinator,
    private readonly ports: LifecyclePorts,
  ) {}

  stopMock(tabId: number): Promise<void> {
    this.tabs.invalidate(tabId);
    const transition = this.ports.runtime.setMockEnabled(tabId, false).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    return this.tabs.barrier(tabId, async () => {
      await this.ports.ready();
      const result = await transition;
      if (!result.ok) throw result.error;
    });
  }

  navigate(tabId: number, url: string): Promise<void> {
    let origin: string | null = null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") origin = parsed.origin;
    } catch {
      /* Unsupported destinations invalidate existing sessions. */
    }
    const previous = this.ports.runtime.getOrigin(tabId) ?? this.ports.snapshots.get(tabId)?.pageOrigin;
    if (previous !== undefined && previous !== null && previous === origin) return Promise.resolve();

    this.tabs.invalidate(tabId);
    // Suspend immediately; reserve application-level cleanup before accepting
    // any newer command. Observe rejection now while an older apply unwinds.
    const transition = this.ports.runtime.handleNavigation(tabId, url).then(
      (stopped) => ({ ok: true as const, stopped }),
      (error: unknown) => ({ ok: false as const, stopped: true, error }),
    );
    return this.tabs.barrier(tabId, async () => {
      await this.ports.ready();
      const result = await transition;
      let changed = false;
      try {
        changed = await this.ports.snapshots.removeOutsideOrigin(tabId, url);
      } finally {
        if (result.stopped || changed) {
          this.ports.release(tabId);
        }
        await this.ports.onNavigation(tabId);
      }
      if (!result.ok) throw result.error;
    });
  }

  remove(tabId: number): Promise<void> {
    this.tabs.close(tabId);
    this.ports.release(tabId);
    const transition = this.ports.runtime.removeTab(tabId).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    return this.tabs.barrier(tabId, async () => {
      await this.ports.ready();
      const results = await Promise.allSettled([
        transition.then((result) => {
          if (!result.ok) throw result.error;
        }),
        this.ports.snapshots.remove(tabId),
        this.ports.onRemoved(tabId),
      ]);
      const failure = results.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    });
  }
}
