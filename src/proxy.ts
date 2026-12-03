import type { NextRequest } from "next/server";
// @ts-ignore -- workerd provides this module; the generated Cloudflare type declarations are not in the repo.
import { env } from "cloudflare:workers";

type AssetsBinding = {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> | Response;
};

const VIDEO_PATH = /^\/preview\/.+\.(?:mp4|m4v|mov|webm)$/i;
const DIGITS = /^\d+$/;

type ByteRange = { start: number; end: number } | "unsatisfiable" | null;

function parseRangeHeader(value: string, size: number): ByteRange {
  if (!value.startsWith("bytes=")) return null;
  const spec = value.slice("bytes=".length);
  if (spec.includes(",")) return null;
  const separator = spec.indexOf("-");
  if (separator < 0) return null;
  const first = spec.slice(0, separator);
  const second = spec.slice(separator + 1);

  if (first === "") {
    if (!DIGITS.test(second)) return null;
    const suffixLength = Number(second);
    if (!Number.isSafeInteger(suffixLength) || suffixLength === 0) return "unsatisfiable";
    return { start: Math.max(size - suffixLength, 0), end: size - 1 };
  }

  if (!DIGITS.test(first) || (second !== "" && !DIGITS.test(second))) return null;
  const start = Number(first);
  if (!Number.isSafeInteger(start)) return null;
  const end = second === "" ? size - 1 : Math.min(Number(second), size - 1);
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

function responseWithRanges(response: Response, body: BodyInit | null = response.body): Response {
  const headers = new Headers(response.headers);
  headers.set("Accept-Ranges", "bytes");
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function rangeMatchesValidator(ifRange: string | null, headers: Headers): boolean {
  if (!ifRange) return true;
  const validator = ifRange.trim();
  const etag = headers.get("ETag");
  if (etag && validator === etag) return true;
  const lastModified = headers.get("Last-Modified");
  return lastModified !== null && validator === lastModified;
}

export async function proxy(request: NextRequest) {
  if ((request.method !== "GET" && request.method !== "HEAD") || !VIDEO_PATH.test(request.nextUrl.pathname)) return;

  const assets = (env as { ASSETS?: AssetsBinding }).ASSETS;
  if (!assets) return;

  const rangeHeader = request.headers.get("range");
  const assetHeaders = new Headers(request.headers);
  assetHeaders.delete("range");
  const assetResponse = await assets.fetch(new Request(request.url, {
    // A ranged HEAD still needs the asset size, so read the empty body as a GET internally.
    method: rangeHeader ? "GET" : request.method,
    headers: assetHeaders,
  }));
  if (!assetResponse.ok) return assetResponse;

  if (!rangeHeader || !rangeMatchesValidator(request.headers.get("if-range"), assetResponse.headers)) {
    return responseWithRanges(assetResponse);
  }

  const bytes = await assetResponse.arrayBuffer();
  const size = bytes.byteLength;
  const range = parseRangeHeader(rangeHeader, size);
  if (range === null) return responseWithRanges(assetResponse, request.method === "HEAD" ? null : bytes);

  const headers = new Headers(assetResponse.headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Range", range === "unsatisfiable"
    ? `bytes */${size}`
    : `bytes ${range.start}-${range.end}/${size}`);

  if (range === "unsatisfiable") {
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, statusText: "Range Not Satisfiable", headers });
  }

  const length = range.end - range.start + 1;
  headers.set("Content-Length", String(length));
  const body = request.method === "HEAD" ? null : bytes.slice(range.start, range.end + 1);
  return new Response(body, { status: 206, statusText: "Partial Content", headers });
}

export const config = {
  matcher: "/preview/:path*",
};
