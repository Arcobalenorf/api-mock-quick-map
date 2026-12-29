import { useEffect, useState } from "react";
import type { DiscoveredRequest } from "../shared/types";

export interface Bookmark {
  pinned: boolean;
  name: string;
}
const PREFIX = "quickMapBookmark:";

// Group a starred endpoint across pagination and timestamps. Never store query
// strings, headers, request or response data in the bookmark list.
export function bookmarkKey(pageOrigin: string | null, request: DiscoveredRequest) {
  try {
    const url = new URL(request.url);
    return (
      PREFIX +
      JSON.stringify([pageOrigin, request.method, url.origin, url.pathname, request.operationName ?? ""])
    );
  } catch {
    return "";
  }
}

export function useBookmarks(pageOrigin: string | null, onError: (error: unknown) => void) {
  const [data, setData] = useState<Record<string, Bookmark>>({});
  useEffect(() => {
    if (!chrome.storage.local) return;
    let active = true;
    const changedKeys = new Set<string>();
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      const entries = Object.entries(changes).filter(([key]) => key.startsWith(PREFIX));
      if (!entries.length) return;
      for (const [key] of entries) changedKeys.add(key);
      setData((previous) => {
        const next = { ...previous };
        for (const [key, change] of entries) {
          if (isBookmark(change.newValue)) next[key] = change.newValue;
          else delete next[key];
        }
        return next;
      });
    };
    chrome.storage.onChanged.addListener(changed);
    void chrome.storage.local
      .get(null)
      .then((items) => {
        if (!active) return;
        const loaded: Record<string, Bookmark> = {};
        for (const [key, value] of Object.entries(items)) {
          if (key.startsWith(PREFIX) && isBookmark(value) && !changedKeys.has(key)) loaded[key] = value;
        }
        setData((current) => ({ ...loaded, ...current }));
      })
      .catch(onError);
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [onError]);
  const update = (request: DiscoveredRequest, changes: Partial<Bookmark>) => {
    const key = bookmarkKey(pageOrigin, request);
    if (!key || !pageOrigin) return;
    const next = { ...(data[key] ?? { pinned: false, name: "" }), ...changes };
    const task =
      next.name || next.pinned ? chrome.storage.local.set({ [key]: next }) : chrome.storage.local.remove(key);
    void task.catch(onError);
  };
  return { data, update };
}

function isBookmark(value: unknown): value is Bookmark {
  return (
    !!value &&
    typeof value === "object" &&
    "name" in value &&
    typeof value.name === "string" &&
    "pinned" in value &&
    typeof value.pinned === "boolean"
  );
}
