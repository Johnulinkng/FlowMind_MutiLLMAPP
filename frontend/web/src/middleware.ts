import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Lightweight JWT payload decoder — only base64-decodes the payload, does NOT
 * verify the signature.  Signature validation still happens server-side on every
 * API call via the NestJS auth guards, so this is safe to use here.
 */
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    // URL-safe base64 → standard base64
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = Buffer.from(padded, 'base64').toString('utf-8');
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function middleware(request: NextRequest) {
  const sessionCookie = request.cookies.get('fm_session_v2')?.value;
  const path = request.nextUrl.pathname;

  // We are running under a basePath of '/workbench', so request.nextUrl.pathname
  // is relative to that, e.g. /login, /, /admin, /admin/...

  // ── Admin route guard ──────────────────────────────────────────────────────
  // Decode the JWT payload to extract role without an extra network round-trip.
  // Signature verification happens server-side; here we only need the claim value.
  if (path === '/admin' || path.startsWith('/admin/')) {
    if (!sessionCookie) {
      const url = request.nextUrl.clone();
      url.pathname = '/login';
      return NextResponse.redirect(url);
    }
    const payload = decodeJwtPayload(sessionCookie);
    if (!payload || payload['role'] !== 'admin') {
      // Non-admin authenticated users are bounced back to the workbench root.
      const url = request.nextUrl.clone();
      url.pathname = '/';
      return NextResponse.redirect(url);
    }
    // Admin confirmed — let the request through.
    return NextResponse.next();
  }

  // ── General auth guard ─────────────────────────────────────────────────────
  if (!sessionCookie && path !== '/login' && !path.startsWith('/api/') && !path.startsWith('/_next/')) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  if (sessionCookie && path === '/login') {
    const url = request.nextUrl.clone();
    url.pathname = '/';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/',
    /*
     * Match all request paths except for the ones starting with:
     * - api (API routes)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, sitemap.xml, robots.txt (metadata files)
     */
    '/((?!api|_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)',
  ],
};
