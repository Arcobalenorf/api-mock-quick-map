import { describe, expect, it } from "vitest";
import {
  isBackgroundResponse,
  isBackgroundToPopupMessage,
  isPopupToBackgroundMessage,
} from "./message-guards";

describe("extension message validation", () => {
  const target = { tabId: 7, expectedOrigin: "https://example.com" };
  const capture = {
    enabled: true,
    connected: true,
    responseBodyCapture: "debugger",
    targetOrigin: target.expectedOrigin,
    notice: null,
  };

  it("checks the reply for the particular command, including commands that return no data to the UI", () => {
    const requests = { ok: true, requests: [] };
    expect(isBackgroundResponse(requests, "CLEAR_DISCOVERED_REQUESTS")).toBe(true);
    expect(isBackgroundResponse(requests, "CLEAR_RUNTIME_DIAGNOSTICS")).toBe(false);
    expect(
      isBackgroundResponse({ ...requests, state: { ...capture, connected: 1 } }, "GET_CAPTURE_STATE"),
    ).toBe(false);
    expect(isBackgroundResponse({ ok: false, error: "failed" }, "GET_CAPTURE_STATE")).toBe(true);
    expect(isBackgroundResponse({ ok: false, error: null }, "GET_CAPTURE_STATE")).toBe(false);
  });

  it("distinguishes updating the library from applying a rule to a running tab", () => {
    const saved = { ok: true, ruleState: { schemaVersion: 4, revision: 7, rules: [] } };
    expect(isBackgroundResponse(saved, "SAVE_RULE")).toBe(true);
    expect(isBackgroundResponse(saved, "APPLY_RULE")).toBe(false);
    expect(isBackgroundResponse({ ...saved, applied: false, applyError: "closed" }, "APPLY_RULE")).toBe(true);
    expect(isBackgroundResponse({ ...saved, applied: true, applyError: {} }, "APPLY_SCENARIO")).toBe(false);
    expect(isBackgroundResponse({ ...saved, buildVersion: 0.1 }, "GET_RULES")).toBe(false);
  });

  it("applies the same checks to direct replies and state notifications", () => {
    for (const state of [
      capture,
      { ...capture, options: { preserveLog: true, disableCache: false, bypassServiceWorker: true } },
    ]) {
      expect(isBackgroundResponse({ ok: true, state }, "SET_CAPTURE_STATE")).toBe(true);
      expect(isBackgroundToPopupMessage({ type: "CAPTURE_STATE_CHANGED", tabId: 7, state })).toBe(true);
    }
    for (const state of [
      { ...capture, options: {} },
      { ...capture, phase: "tomorrow" },
      { ...capture, notice: {} },
      null,
    ]) {
      expect(isBackgroundResponse({ ok: true, state }, "GET_CAPTURE_STATE")).toBe(false);
      expect(isBackgroundToPopupMessage({ type: "CAPTURE_STATE_CHANGED", tabId: 7, state })).toBe(false);
    }
  });

  it("rejects invalid IDs and non-canonical page origins before attempting a binding", () => {
    const binding = { type: "BIND_PANEL_TARGET", windowId: 1, ...target };
    expect(isPopupToBackgroundMessage(binding)).toBe(true);
    for (const tabId of [-1, 0, 0.5, NaN, Infinity, "7", Number.MAX_SAFE_INTEGER + 1]) {
      expect(isPopupToBackgroundMessage({ ...binding, tabId })).toBe(false);
    }
    for (const expectedOrigin of [
      "",
      "chrome://extensions",
      "https://example.com/x",
      "https://example.com?query",
    ]) {
      expect(isPopupToBackgroundMessage({ ...binding, expectedOrigin })).toBe(false);
    }
  });

  it("limits the active-window check to captures on a specified origin", () => {
    const start = { type: "SET_CAPTURE_STATE", enabled: true, activeWindowId: 0, ...target };
    expect(isPopupToBackgroundMessage(start)).toBe(true);
    expect(isPopupToBackgroundMessage({ ...start, expectedOrigin: undefined })).toBe(false);
    expect(isPopupToBackgroundMessage({ ...start, type: "SET_MOCK_STATE" })).toBe(false);
  });

  it("distinguishes a dictionary from an array and rejects missing payloads", () => {
    const request = { method: "GET", url: "https://example.com", headers: {} };
    const inspect = { type: "INSPECT_RUNTIME_MATCH", tabId: 4, request };
    expect(isPopupToBackgroundMessage(inspect)).toBe(true);
    expect(isPopupToBackgroundMessage({ ...inspect, request: { ...request, headers: [] } })).toBe(false);
    expect(isBackgroundResponse({ ok: true, stats: [] }, "GET_RULE_STATS")).toBe(false);
    expect(isBackgroundToPopupMessage({ type: "TEMPORARY_RESULT", tabId: 4 })).toBe(false);
    expect(isBackgroundToPopupMessage({ type: "TEMPORARY_RESULT", tabId: 4, active: false })).toBe(true);
  });

  it("checks rule revisions and optional scenario lists", () => {
    const state = { schemaVersion: 4, revision: 0, rules: [] };
    expect(isBackgroundToPopupMessage({ type: "RULES_CHANGED", state })).toBe(true);
    expect(isBackgroundResponse({ ok: true, ruleState: { ...state, revision: -1 } }, "GET_RULES")).toBe(
      false,
    );
    expect(isBackgroundResponse({ ok: true, ruleState: { ...state, scenarios: {} } }, "GET_RULES")).toBe(
      false,
    );
  });

  it("accepts localized copy names while supporting older messages", () => {
    for (const command of [
      { type: "DUPLICATE_SCENARIO", scenarioId: "1" },
      { type: "DUPLICATE_RULE", ruleId: "1" },
    ]) {
      const message = { ...command, expectedRevision: 2 };
      expect(isPopupToBackgroundMessage(message)).toBe(true);
      expect(isPopupToBackgroundMessage({ ...message, copyName: "複製的情境" })).toBe(true);
      expect(isPopupToBackgroundMessage({ ...message, copyName: "" })).toBe(false);
      expect(isPopupToBackgroundMessage({ ...message, copyName: {} })).toBe(false);
    }
  });
});
