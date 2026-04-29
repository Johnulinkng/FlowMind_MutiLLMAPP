import { NextResponse } from "next/server";

const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="12" fill="#101418"/>
  <path d="M14 18h36v8H24v8h22v8H24v12H14z" fill="#66e3c4"/>
  <path d="M32 18h18v8H32zM32 34h14v8H32z" fill="#f4d35e"/>
</svg>`;

export function GET() {
  return new NextResponse(icon, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
