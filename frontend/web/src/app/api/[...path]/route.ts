import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function handle(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const configuredBackendBaseUrl =
    process.env.FLOWMIND_API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL;
  const backendBaseUrl =
    configuredBackendBaseUrl ?? (process.env.NODE_ENV === "development" ? "http://127.0.0.1:4300" : null);
  if (!backendBaseUrl) {
    return NextResponse.json(
      {
        error: "FLOWMIND_API_BASE_URL is not configured for this frontend deployment. Set it to the public api-gateway URL."
      },
      {
        status: 503
      }
    );
  }

  const { path } = await context.params;
  const targetUrl = new URL(`/api/${path.join("/")}${request.nextUrl.search}`, backendBaseUrl);
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-host", request.headers.get("host") || "");
  headers.set("x-forwarded-proto", request.nextUrl.protocol.replace(":", ""));

  let response: Response;

  try {
    response = await fetch(targetUrl, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer(),
      redirect: "manual",
      cache: "no-store"
    });
  } catch {
    return NextResponse.json(
      {
        error: `Unable to reach backend service at ${targetUrl.origin}.`
      },
      {
        status: 502
      }
    );
  }

  const proxyHeaders = new Headers();
  const contentType = response.headers.get("content-type");
  const cacheControl = response.headers.get("cache-control");

  if (contentType) {
    proxyHeaders.set("content-type", contentType);
  }

  if (cacheControl) {
    proxyHeaders.set("cache-control", cacheControl);
  }

  const setCookies = response.headers.getSetCookie?.() ?? [];
  if (setCookies.length > 0) {
    for (const cookie of setCookies) {
      proxyHeaders.append("set-cookie", cookie);
    }
  } else {
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) {
      proxyHeaders.set("set-cookie", setCookie);
    }
  }

  return new NextResponse(response.body, {
    status: response.status,
    headers: proxyHeaders
  });
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
