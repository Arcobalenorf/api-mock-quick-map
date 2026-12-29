import type { HeaderMap } from "./types";

// Chrome storage and extension messages contain JSON values. Arrays must not
// pass dictionary checks, even when Object.values([]).every(...) is true.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isHeaderMap(value: unknown): value is HeaderMap {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

export function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

export function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
