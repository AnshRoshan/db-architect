import { NextRequest, NextResponse } from "next/server";
import { requestAdmission, SESSION_COOKIE } from "@/lib/request-admission";

export function proxy(request: NextRequest) {
  const failure = requestAdmission({
    method: request.method,
    pathname: request.nextUrl.pathname,
    requestOrigin: request.nextUrl.origin,
    headers: request.headers,
    ambientSession: request.cookies.has(SESSION_COOKIE),
  });
  if (!failure) return NextResponse.next();
  return NextResponse.json({ error: failure.error }, {
    status: failure.status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export const config = { matcher: ["/api/v1/:path*"] };
