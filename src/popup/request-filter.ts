import type { DiscoveredRequest } from "../shared/types";
import type { Bookmark } from "./use-bookmarks";

export interface RequestFilters {
  query: string;
  method: string;
  status: string;
  source: string;
  pinned: boolean;
}

export const initialFilters: RequestFilters = {
  query: "",
  method: "all",
  status: "all",
  source: "all",
  pinned: false,
};

export function countActiveFilters({ method, status, source }: RequestFilters): number {
  return [method, status, source].filter((value) => value !== "all").length;
}

export function hasRequestFilters(filters: RequestFilters): boolean {
  return filters.pinned || !!filters.query.trim() || countActiveFilters(filters) > 0;
}

export function matchesSource(request: DiscoveredRequest, source: string) {
  if (source === "patch") return !!request.patched;
  if (source === "cache") return request.cacheSource === "disk" || request.cacheSource === "memory";
  if (source === "service-worker") return request.cacheSource === "service-worker";
  if (source === "unavailable") return !request.responseBody.available;
  return source === "all" || request.responseSource === source || request.context === source;
}

function matchesStatus(request: DiscoveredRequest, status: string) {
  if (status === "all") return true;
  if (status === "failed") return request.error !== null || (request.statusCode ?? 0) >= 400;
  if (status === "error") return request.error !== null;
  return String(request.statusCode).startsWith(status);
}

function matchesText(request: DiscoveredRequest, query: string): boolean {
  const fields = [
    request.method,
    request.url,
    request.operationName,
    request.transport,
    request.context,
    request.statusCode?.toString(),
    request.requestBody,
    request.error,
    request.contentType,
  ];
  if (fields.some((field) => field?.toLowerCase().includes(query))) return true;
  return [
    request.responseBody,
    request.lastLiveResponse?.responseBody,
    request.lastMockResponse?.responseBody,
  ].some((body) => body?.available && body.value.toLowerCase().includes(query));
}

export function filterRequests(
  requests: readonly DiscoveredRequest[],
  filters: RequestFilters,
  historyMode: boolean,
  bookmarkFor: (request: DiscoveredRequest) => Bookmark | undefined,
): DiscoveredRequest[] {
  const query = filters.query.trim().toLowerCase();
  const pinned: DiscoveredRequest[] = [];
  const others: DiscoveredRequest[] = [];

  // A bookmark key requires parsing a URL. Partition once, preserving the
  // original order within each group and the complete timeline in history.
  for (const request of requests) {
    if (filters.method !== "all" && request.method !== filters.method) continue;
    if (!matchesStatus(request, filters.status) || !matchesSource(request, filters.source)) continue;
    const bookmark = bookmarkFor(request);
    if (filters.pinned && !bookmark?.pinned) continue;
    if (query && !bookmark?.name.toLowerCase().includes(query) && !matchesText(request, query)) continue;
    if (!historyMode && bookmark?.pinned) pinned.push(request);
    else others.push(request);
  }
  return pinned.length ? pinned.concat(others) : others;
}
