import { useEffect, useState } from "react";

// A tab switch is a hint, never an instruction to start debugging.
// Read only the active ID in this panel's window. No URL lookup on activation.
export function useForegroundTab(enabled: boolean) {
  const [id, setId] = useState<number>();
  useEffect(() => {
    if (!enabled || !chrome.tabs.onActivated) return;
    let revision = 0;
    let activeId: number | undefined;
    const update = () => {
      const ticket = ++revision;
      void chrome.tabs
        .query({ currentWindow: true, active: true })
        .then(async ([tab]) => {
          if (ticket !== revision) return;
          // Never offer to record this extension's own detached workspace.
          activeId = tab?.id;
          const ours =
            tab?.id && (await chrome.runtime.getContexts({ contextTypes: ["TAB"], tabIds: [tab.id] }));
          if (ticket === revision) setId(ours && ours.length ? undefined : tab?.id);
        })
        .catch(() => {
          if (ticket === revision) setId(undefined);
        });
    };
    const navigated = (tabId: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (tabId === activeId && info.status === "complete") update();
    };
    chrome.tabs.onUpdated.addListener(navigated);
    chrome.tabs.onActivated.addListener(update);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      revision++;
      chrome.tabs.onUpdated.removeListener(navigated);
      chrome.tabs.onActivated.removeListener(update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [enabled]);
  return id;
}
