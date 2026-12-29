import { HTTP_METHODS, type HeaderMap, type HttpMethod, type TrackedResourceType } from "./types";

const STATIC_EXTENSION =
  /\.(?:avif|bmp|css|eot|gif|ico|jpe?g|js|mjs|map|otf|png|svg|ttf|webp|woff2?)(?:$|[?#])/i;
const API_PATH_HINT = /(?:^|\/)(?:api|graphql|rest|rpc)(?:\/|$)/i;

export function toHttpMethod(method: string): HttpMethod | null {
  const normalized = method.toUpperCase();
  return HTTP_METHODS.find((candidate) => candidate === normalized) ?? null;
}

export function getHeader(headers: HeaderMap, targetName: string): string | null {
  const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === targetName.toLowerCase());
  return entry?.[1] ?? null;
}

export function getDisplayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return url;
  }
}

export function createDedupeKey(method: HttpMethod, url: string): string {
  try {
    const parsed = new URL(url);
    const query = [...parsed.searchParams.entries()]
      .sort(
        ([leftName, leftValue], [rightName, rightValue]) =>
          leftName.localeCompare(rightName) || leftValue.localeCompare(rightValue),
      )
      .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
      .join("&");
    return `${method}:${parsed.origin}${parsed.pathname}${query.length === 0 ? "" : `?${query}`}`;
  } catch {
    return `${method}:${url}`;
  }
}

export function isStaticAssetUrl(url: string): boolean {
  return STATIC_EXTENSION.test(url);
}

export function shouldKeepRequest(
  resourceType: TrackedResourceType,
  url: string,
  contentType: string | null,
): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  // Explicit script requests can carry API payloads even at static-looking URLs.
  if (resourceType === "xmlhttprequest") return true;
  if (/^\/favicon\.ico(?:\?|$)/i.test(getDisplayUrl(url))) return false;
  const mime = contentType?.toLowerCase() ?? "";
  if (mime.includes("json") || API_PATH_HINT.test(getDisplayUrl(url).split("?", 1)[0] ?? "")) return true;
  return !isStaticAssetUrl(url) && !/^(image|audio|video|font)\//.test(mime);
}

export function isJsonContentType(contentType: string | null): boolean {
  const normalized = contentType?.toLowerCase() ?? "";
  return /^(?:application|text)\/(?:[\w.-]+\+)?json(?:\s*;|$)/.test(normalized.trim());
}
