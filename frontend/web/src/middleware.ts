import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const sessionCookie = request.cookies.get('fm_session_v2')?.value;
  const path = request.nextUrl.pathname;

  // We are running under a basePath of '/workbench', so request.nextUrl.pathname 
  // is relative to that. e.g. /login or /

  // If user has NO cookie and tries to access the platform (anything except /login), redirect to /login
  if (!sessionCookie && path !== '/login' && !path.startsWith('/api/') && !path.startsWith('/_next/')) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // If user HAS cookie and tries to access /login, redirect to platform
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
