import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { buildSupabaseCookieOptions, isHttpsRequest } from "@/lib/supabase/cookie-options";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  const cookieOptions = buildSupabaseCookieOptions(
    isHttpsRequest({
      protocol: request.nextUrl.protocol,
      forwardedProto: request.headers.get("x-forwarded-proto"),
      host: request.headers.get("x-forwarded-host") ?? request.headers.get("host"),
    })
  );

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookieOptions,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options?: CookieOptions }>) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
      },
    },
  });

  try {
    // IMPORTANT: Avoid writing any logic between createServerClient and
    // supabase.auth.getClaims(). A simple mistake could make it very hard to debug
    // issues with users being randomly logged out.
    // getClaims() refreshes an expired session like getUser(), then verifies the JWT locally for
    // asymmetric (ES256) signing keys. For HS256 tokens it falls back to getUser() over the network.
    // Only used to redirect; pages and API routes still verify the user with getUser().
    const { data: claimsData } = await supabase.auth.getClaims();
    const user = claimsData?.claims?.sub ? { id: claimsData.claims.sub } : null;

    // Protect private routes if user is not authenticated
    const isAuthRoute =
      request.nextUrl.pathname.startsWith("/login") ||
      request.nextUrl.pathname.startsWith("/signup") ||
      request.nextUrl.pathname.startsWith("/auth");

    const isProtectedRoute =
      request.nextUrl.pathname.startsWith("/workspace") ||
      request.nextUrl.pathname.startsWith("/billing") ||
      request.nextUrl.pathname.startsWith("/classroom") ||
      request.nextUrl.pathname.startsWith("/admin");

    if (!user && isProtectedRoute) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set(
        "redirectedFrom",
        request.nextUrl.pathname + request.nextUrl.search
      );
      return NextResponse.redirect(url);
    }

    if (user && isAuthRoute && !request.nextUrl.pathname.startsWith("/auth/callback")) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      return NextResponse.redirect(url);
    }
  } catch (err) {
    console.warn("Middleware updateSession notice (non-fatal):", err);
  }

  return supabaseResponse;
}
