import { NextResponse, type NextRequest } from "next/server";

import { auth } from "@/lib/auth";

// Public paths that must be reachable without a session. `/api/auth/*` covers
// the Better Auth handler (sign-in, OAuth callback, JWKS, token) and MUST stay
// public so the OIDC flow and third-party JWKS fetch work.
const PUBLIC_PAGE_PATHS = ["/login", "/privacy"];

function isPublic(pathname: string): boolean {
  if (pathname === "/") return true;
  if (pathname.startsWith("/api/auth/")) return true;
  // Exact page or a sub-path, never a mere prefix ("/login-anything").
  return PUBLIC_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Cross-site request guard for the app's own API routes.
 *
 * Session cookies are SameSite=Lax, which stops most cross-site writes, but
 * any *.hkust.edu.hk page counts as same-site, and a text/plain POST needs no
 * CORS preflight while route handlers still parse its body as JSON. So a
 * state-changing API request must come from this origin: the browser's
 * Sec-Fetch-Site says so directly, and Origin is the fallback for clients that
 * omit it. Requests with neither header (non-browser clients) cannot carry a
 * victim's cookies in a CSRF attack and still need a valid session.
 *
 * Better Auth's own endpoints under /api/auth/ run their own origin check;
 * the app's delete-account route lives under that prefix but is ours, so it
 * is guarded here.
 */
export function isCrossSiteWrite(request: NextRequest): boolean {
  if (!MUTATING_METHODS.has(request.method)) return false;
  const { pathname, origin: appOrigin } = request.nextUrl;
  if (!pathname.startsWith("/api/")) return false;
  if (pathname.startsWith("/api/auth/") && pathname !== "/api/auth/delete-account") {
    return false;
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite !== "same-origin";
  const origin = request.headers.get("origin");
  return origin !== null && origin !== appOrigin;
}

/**
 * GET routes that must not start from another site. SameSite=Lax cookies are
 * still sent on a cross-site top-level navigation, so a page elsewhere could
 * otherwise run the data export in a student's browser: saving their data to
 * a shared computer, spending their export quota and forging export events.
 */
const SENSITIVE_READ_PATHS = new Set(["/api/profile/export"]);

/**
 * Refuses a sensitive read that a browser marks as coming from another site.
 * "same-origin" is the app's own link and "none" is a typed or bookmarked
 * URL; without fetch metadata the request is left to the session check, as
 * no Origin header accompanies a navigation.
 */
export function isCrossSiteSensitiveRead(request: NextRequest): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (!SENSITIVE_READ_PATHS.has(request.nextUrl.pathname)) return false;
  const fetchSite = request.headers.get("sec-fetch-site");
  return fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none";
}

/**
 * Content Security Policy. In production, scripts are allowed only via a
 * per-request nonce plus 'strict-dynamic' (no unsafe-inline / unsafe-eval);
 * Next.js reads the nonce from the request's Content-Security-Policy header
 * and stamps it onto every inline script it renders. Dev builds need
 * unsafe-eval and non-nonced inline scripts for Fast Refresh, so the strict
 * policy is production-only.
 *
 * CAUTION: nonces only reach dynamically rendered pages. Every page today is
 * dynamic (auth gating; /login is force-dynamic; not-found reads headers()).
 * If a statically prerendered page is ever added, its cached inline scripts
 * will carry no nonce and this policy will block them in production; such a
 * page must opt into dynamic rendering.
 */
/**
 * The one Supabase origin this deployment talks to, so img-src and
 * connect-src name it exactly instead of `https:` / `*.supabase.co` (ITSO
 * scan: scheme-URI and wildcard-domain CSP findings). Falls back to the
 * wildcard only if the env var is missing or malformed, so a misconfigured
 * deploy degrades to the old policy rather than breaking every page.
 */
function supabaseOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function buildCsp(nonce: string): string {
  const scriptSrc =
    process.env.NODE_ENV === "production"
      ? `'self' 'nonce-${nonce}' 'strict-dynamic'`
      : "'self' 'unsafe-inline' 'unsafe-eval'";
  const origin = supabaseOrigin();
  const https = origin ?? "https://*.supabase.co";
  const wss = origin ? origin.replace(/^https:/, "wss:") : "wss://*.supabase.co";
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${https}`,
    "media-src 'self' blob:",
    `connect-src 'self' ${https} ${wss}`,
    "font-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isCrossSiteWrite(request) || isCrossSiteSensitiveRead(request)) {
    return NextResponse.json({ error: "Cross-site request refused" }, { status: 403 });
  }

  const session = await auth.api.getSession({ headers: request.headers });
  const isAuthed = Boolean(session?.user);

  if (!isAuthed && !isPublic(pathname)) {
    // API routes get a JSON 401 (each route also verifies auth itself); page
    // routes redirect to the sign-in screen.
    if (pathname.startsWith("/api")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  if (isAuthed && pathname.startsWith("/login")) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce);

  // Next.js picks the nonce up from the request's CSP header when rendering,
  // so it must be set on the forwarded request AND on the response.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    // robots.txt and sitemap.xml must stay publicly crawlable; everything the
    // auth gate should cover still matches.
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|\\.well-known|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
