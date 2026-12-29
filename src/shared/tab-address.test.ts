import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHttpOrigin, readTabAddress } from "./tab-address";

afterEach(() => vi.unstubAllGlobals());

describe("selected page addresses", () => {
  it("prefers the URL from the action and does not discover other targets", async () => {
    const getTargets = vi.fn();
    vi.stubGlobal("chrome", { debugger: { getTargets } });
    const url = "https://site.test/path";
    expect(await readTabAddress({ id: 5, url })).toBe(url);
    expect(await readTabAddress({ id: 7, url: "chrome://settings" })).toBe("chrome://settings");
    expect(getTargets).not.toHaveBeenCalled();
  });

  it("keeps only the exact page's origin when Chrome omits Tab.url", async () => {
    const getTargets = vi.fn().mockResolvedValue([
      { type: "page", tabId: 8, url: "https://other.test" },
      { type: "worker", tabId: 7, url: "https://worker.test" },
      { type: "page", tabId: 7, url: "https://site.test:9443/private?x=1#frag" },
    ]);
    vi.stubGlobal("chrome", { debugger: { getTargets } });
    expect(await readTabAddress({ id: 7 })).toBe("https://site.test:9443");
    expect(await readTabAddress({ id: 9 })).toBeUndefined();
  });

  it("fails closed on missing or restricted targets", async () => {
    const getTargets = vi
      .fn()
      .mockResolvedValueOnce([{ type: "page", tabId: 7, url: "chrome://settings/" }])
      .mockRejectedValueOnce(new Error("unavailable"));
    vi.stubGlobal("chrome", { debugger: { getTargets } });
    expect(parseHttpOrigin(await readTabAddress({ id: 7 }))).toBeNull();
    expect(await readTabAddress({ id: 7 })).toBeUndefined();
  });
});
