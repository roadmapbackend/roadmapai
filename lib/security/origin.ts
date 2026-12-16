/**
 * Cross-site request check for state-changing and AI routes.
 *
 * Accepts a request when the browser's Origin matches the Host the server sees (direct and local
 * access) or exactly equals DAARI_PUBLIC_ORIGIN (requests forwarded by the Cloudflare Worker, where
 * Host is the Cloud Run address). Requests without an Origin header are allowed, as before: the
 * Supabase auth cookie is SameSite=Lax, so other sites cannot send it on cross-site POSTs.
 */
export function checkSameOrigin(req: { headers: Headers }): { ok: true } | { ok: false; error: string } {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return { ok: true };
  try {
    const requestOrigin = new URL(origin);
    const publicOrigin = process.env.DAARI_PUBLIC_ORIGIN;
    if (requestOrigin.host !== host && origin !== publicOrigin) {
      return { ok: false, error: "Cross-origin request rejected." };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Invalid request origin." };
  }
}
