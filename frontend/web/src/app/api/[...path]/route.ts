/**
 * API Proxy Route — forwards all /api/* requests to the backend api-gateway on port 4300.
 * Preserves cookies, headers, method, and body. Handles SSE streams transparently.
 */

import { type NextRequest, NextResponse } from "next/server";

const BACKEND_BASE = process.env.BACKEND_URL ?? process.env.FLOWMIND_API_BASE_URL ?? "http://localhost:4300";

async function proxy(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const pathStr = path.join("/");
  // Use req.url (raw) to preserve encoded characters like %2F in query string values.
  // req.nextUrl.search normalizes the URL and decodes %2F → / which breaks storage:// references.
  const rawUrl = req.url;
  const qIdx = rawUrl.indexOf("?");
  const search = qIdx >= 0 ? rawUrl.slice(qIdx) : "";
  const targetUrl = `${BACKEND_BASE}/api/${pathStr}${search}`;

  // Forward all request headers, including Cookie for session auth
  const headers = new Headers();
  req.headers.forEach((value, key) => {
    // Skip headers that should not be forwarded
    if (["host", "connection", "transfer-encoding"].includes(key.toLowerCase())) return;
    headers.set(key, value);
  });

  // Determine if this is a streaming SSE request
  const isSSE = req.headers.get("accept")?.includes("text/event-stream");

  let body: BodyInit | null = null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    body = await req.arrayBuffer();
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: body ?? undefined,
      // @ts-expect-error — Node.js fetch supports duplex for streaming
      duplex: "half",
      signal: req.signal,
    });
  } catch (err: any) {
    const msg = err?.cause?.code === "ECONNREFUSED"
      ? "Backend service unavailable"
      : `Proxy error: ${err?.message ?? "unknown"}`;
    return NextResponse.json({ error: msg }, { status: 503 });
  }

  // For SSE streams, pipe the response body directly
  if (isSSE && upstream.body) {
    const responseHeaders = new Headers();
    upstream.headers.forEach((value, key) => {
      responseHeaders.set(key, value);
    });
    // Ensure CORS and streaming headers are set
    responseHeaders.set("Cache-Control", "no-cache");
    responseHeaders.set("X-Accel-Buffering", "no");

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  // For regular requests, buffer and return
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    // Forward Set-Cookie so session cookies propagate to the browser
    if (key.toLowerCase() === "set-cookie") {
      responseHeaders.append(key, value);
    } else if (!["transfer-encoding", "connection"].includes(key.toLowerCase())) {
      responseHeaders.set(key, value);
    }
  });

  const responseBody = await upstream.arrayBuffer();
  return new NextResponse(responseBody, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;

// Disable body parsing — we handle it manually
export const dynamic = "force-dynamic";
