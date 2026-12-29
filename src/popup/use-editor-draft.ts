import { useEffect, useLayoutEffect, useRef } from "react";
import {
  clearEditorDraft,
  saveEditorDraft,
  storeDraftOnExit,
  type DraftSnapshot,
  type PendingSave,
} from "./editor-draft-store";
import type { MockRule } from "../shared/types";

export function useEditorDraft(
  tabId: number,
  standalone: boolean,
  { draft, baseline, revision }: DraftSnapshot,
  onError: (error: unknown) => void,
) {
  const latest = useRef({ draft, baseline, revision });
  const pending = useRef<PendingSave | null>(null);
  const discarded = useRef<MockRule | null>(null);

  useLayoutEffect(() => {
    latest.current = { draft, baseline, revision };
  }, [draft, baseline, revision]);

  useEffect(() => {
    if (draft === baseline) {
      void clearEditorDraft(tabId, standalone).catch(onError);
      return;
    }
    const timeout = window.setTimeout(() => {
      if (discarded.current !== draft) {
        void saveEditorDraft(tabId, draft, baseline, revision, standalone).catch(onError);
      }
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [draft, baseline, revision, tabId, standalone, onError]);

  useEffect(
    () => () => {
      const snapshot = latest.current;
      if (snapshot.draft === snapshot.baseline || snapshot.draft === discarded.current) return;
      // The editor is gone. A failed save leaves the recovery copy intact.
      void storeDraftOnExit(tabId, standalone, snapshot, pending.current).catch(() => undefined);
    },
    [tabId, standalone],
  );

  const hasNewerEdits = () => latest.current.draft !== draft;

  async function trackSave<T extends { rule: MockRule; revision: number }>(result: Promise<T>) {
    pending.current = { submitted: draft, result };
    try {
      return await result;
    } finally {
      pending.current = null;
    }
  }

  async function discard() {
    if (hasNewerEdits()) return false;
    discarded.current = draft;
    try {
      await clearEditorDraft(tabId, standalone);
      return !hasNewerEdits();
    } catch (cause) {
      discarded.current = null;
      throw cause;
    }
  }

  return { hasNewerEdits, trackSave, discard };
}
