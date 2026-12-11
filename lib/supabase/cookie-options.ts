import type { CookieOptions } from "@supabase/ssr";

/**
 * Resolves consistent cookie security attributes for Supabase SSR clients.
 * Enforces `Secure` on HTTPS traffic while keeping `httpOnly: false` so the
 * browser Supabase client can continue reading and refreshing sessions.
 */
export function buildSupabaseCookieOptions(isHttps: boolean): CookieOptions {
  return {
    path: "/",
    sameSite: "lax",
    httpOnly: false,
    secure: isHttps,
  };
}

/**
 * Determines whether the current server request is served over HTTPS.
 */
export function isHttpsRequest(params: {
  protocol?: string | null;
  forwardedProto?: string | null;
  host?: string | null;
}): boolean {
  const forwarded = params.forwardedProto?.split(",")[0]?.trim().toLowerCase();
  if (forwarded) {
    return forwarded === "https";
  }

  if (params.protocol) {
    return params.protocol.replace(/:$/, "").toLowerCase() === "https";
  }

  if (process.env.NODE_ENV === "production") {
    const hostname = params.host?.split(":")[0]?.toLowerCase();
    return hostname !== "localhost" && hostname !== "127.0.0.1";
  }

  return false;
}
