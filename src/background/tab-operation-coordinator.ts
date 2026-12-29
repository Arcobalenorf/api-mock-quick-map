export class TabOperationCancelledError extends Error {
  constructor() {
    super("页面状态已变化，旧操作已取消，请在当前页面重试");
  }
}

export interface TabOperationScope {
  isCurrent(): boolean;
  assertCurrent(): void;
}

interface TabOperations {
  generation: number;
  closed: boolean;
  tail: Promise<unknown>;
}

/** Lifecycle barriers and application commands share a queue for each Tab. */
export class TabOperationCoordinator {
  private readonly tabs = new Map<number, TabOperations>();

  wasTouched(tabId: number): boolean {
    return this.tabs.has(tabId);
  }
  isClosed(tabId: number): boolean {
    return this.tabs.get(tabId)?.closed ?? false;
  }

  invalidate(tabId: number): void {
    this.get(tabId).generation += 1;
  }

  close(tabId: number): void {
    const tab = this.get(tabId);
    tab.generation += 1;
    tab.closed = true;
  }

  run<T>(tabId: number, operation: (scope: TabOperationScope) => Promise<T>): Promise<T> {
    const tab = this.get(tabId);
    const generation = tab.generation;
    const scope: TabOperationScope = {
      isCurrent: () => !tab.closed && tab.generation === generation,
      assertCurrent: () => {
        if (tab.closed || tab.generation !== generation) throw new TabOperationCancelledError();
      },
    };
    return this.enqueue(tab, async () => {
      scope.assertCurrent();
      return operation(scope);
    });
  }

  /** Cleanup must finish even if a later navigation supersedes its generation. */
  barrier<T>(tabId: number, operation: () => Promise<T>): Promise<T> {
    return this.enqueue(this.get(tabId), operation);
  }

  private get(tabId: number): TabOperations {
    let tab = this.tabs.get(tabId);
    if (tab === undefined) {
      tab = { generation: 0, closed: false, tail: Promise.resolve() };
      this.tabs.set(tabId, tab);
    }
    return tab;
  }

  private enqueue<T>(tab: TabOperations, operation: () => Promise<T>): Promise<T> {
    const result = tab.tail.then(operation);
    tab.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
