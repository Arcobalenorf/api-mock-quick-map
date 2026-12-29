// A toolbar click can expose Tab.url, but the user can also select a new
// target inside an open panel. In that case only use the exact page's origin.
// Never attach by targetId or retain other pages, titles, paths or queries.
export async function readTabAddress(tab: Pick<chrome.tabs.Tab, "id" | "url">): Promise<string | undefined> {
  if (tab.url !== undefined || tab.id === undefined) return tab.url;
  try {
    const page = (await chrome.debugger.getTargets()).find(
      (item) => item.type === "page" && item.tabId === tab.id,
    );
    if (!page?.url) return undefined;
    const url = new URL(page.url);
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
    // Keep the protocol for an actionable restricted-page error.
    return url.protocol;
  } catch {
    return undefined;
  }
}

export function parseHttpOrigin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}
