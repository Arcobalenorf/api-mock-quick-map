import { describe, expect, it, vi } from "vitest";
import { createRequest } from "../test/fixtures";
import { countActiveFilters, filterRequests, hasRequestFilters, initialFilters } from "./request-filter";

describe("request list filtering", () => {
  const first = createRequest("first", 4, "data");
  const second = { ...createRequest("second", 3, "ORIGINAL"), cacheSource: "disk" as const };
  const third = { ...createRequest("third", 2, "unavailable"), statusCode: 404, method: "POST" as const };
  const fourth = { ...createRequest("fourth", 1, "other"), statusCode: null, error: "timeout" };
  const requests = Object.freeze([first, second, third, fourth]);
  const bookmark = (request: typeof first) =>
    request === second || request === fourth ? { name: "Order List", pinned: true } : undefined;

  it("groups favorites stably and looks up each bookmark only once", () => {
    const mark = vi.fn(bookmark);
    expect(filterRequests(requests, initialFilters, false, mark)).toEqual([second, fourth, first, third]);
    expect(mark).toHaveBeenCalledTimes(requests.length);
    expect(filterRequests(requests, initialFilters, true, bookmark)).toEqual(requests);
  });

  it("combines an alias with source, method and favorites", () => {
    const filters = { ...initialFilters, query: "  oRDer  ", source: "cache", method: "GET", pinned: true };
    expect(countActiveFilters(filters)).toBe(2);
    expect(filterRequests(requests, filters, false, bookmark)).toEqual([second]);
    expect(filterRequests(requests, { ...filters, method: "POST" }, false, bookmark)).toEqual([]);
  });

  it("searches the original body even when the latest response was mocked", () => {
    const mock = {
      ...createRequest("mock", 5, "replaced", "mock"),
      lastLiveResponse: second.lastLiveResponse,
    };
    expect(filterRequests([mock], { ...initialFilters, query: "original" }, false, bookmark)).toEqual([mock]);
    expect(hasRequestFilters({ ...initialFilters, query: "  " })).toBe(false);
    expect(hasRequestFilters({ ...initialFilters, pinned: true })).toBe(true);
  });

  it("distinguishes HTTP failures from network failures", () => {
    const byStatus = (status: string) =>
      filterRequests(requests, { ...initialFilters, status }, true, bookmark);
    expect(byStatus("failed")).toEqual([third, fourth]);
    expect(byStatus("error")).toEqual([fourth]);
    expect(byStatus("4")).toEqual([third]);
    expect(byStatus("2")).toEqual([first, second]);
  });
});
