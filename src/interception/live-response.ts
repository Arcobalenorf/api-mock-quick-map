import { applyEdits, type FieldEdit } from "../domain/json-patch";
import { encodeUtf8AsBase64, type FulfillHeader } from "./mock-response";

export interface PausedResponse {
  responseStatusCode?: number;
  responseStatusText?: string;
  responseHeaders?: FulfillHeader[];
  responseErrorReason?: string;
}

// The browser decodes the body. Its original transfer metadata and validators
// no longer describe our edited UTF-8 bytes. Keep repeated headers and CORS.
const REBUILT =
  /^(?:cache-control|connection|content-encoding|content-length|content-range|content-md5|digest|content-digest|repr-digest|etag|expires|last-modified|keep-alive|te|trailer|transfer-encoding|upgrade|accept-ranges)$/i;

export function validateLiveResponse(meta: PausedResponse) {
  const status = meta.responseStatusCode;
  if (
    meta.responseErrorReason ||
    !status ||
    status < 200 ||
    [204, 205, 206].includes(status) ||
    (status >= 300 && status < 400)
  ) {
    throw new Error("此次响应没有可修改的完整 JSON");
  }
  const headers = meta.responseHeaders ?? [];
  const get = (name: string) => headers.find((item) => item.name.toLowerCase() === name)?.value;
  const type = get("content-type") ?? "";
  if (
    type &&
    !/^text\/plain(?:\s*;|$)/i.test(type.trim()) &&
    !/^(?:application|text)\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(type.trim())
  ) {
    throw new Error("局部修改仅支持 JSON 响应");
  }
  if (/charset\s*=/i.test(type) && !/charset\s*=\s*["']?utf-?8\b/i.test(type)) {
    throw new Error("局部修改仅支持 UTF-8 编码");
  }
  if (Number(get("content-length")) > 2_000_000) throw new Error("局部修改仅支持 2 MB 以内的 JSON");
  return { status, headers };
}

export function patchResponse(meta: PausedResponse, result: unknown, edits: FieldEdit[]) {
  const { status, headers } = validateLiveResponse(meta);
  const payload = result as { body?: string; base64Encoded?: boolean } | undefined;
  if (typeof payload?.body !== "string") throw new Error("未取得真实响应正文");
  if (payload.body.length > 2_700_000) throw new Error("响应过大，无法局部修改");
  const original = payload.base64Encoded
    ? new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(atob(payload.body), (ch) => ch.charCodeAt(0)),
      )
    : payload.body.replace(/^\uFEFF/, "");
  const edited = applyEdits(original, edits);
  const responseHeaders = headers.filter((header) => !REBUILT.test(header.name));
  responseHeaders.push({ name: "Cache-Control", value: "no-store" });
  return {
    original,
    response: {
      responseCode: status,
      ...(meta.responseStatusText ? { responsePhrase: meta.responseStatusText } : {}),
      responseHeaders,
      body: encodeUtf8AsBase64(edited),
    },
  };
}
