import { createBrowserClient } from "@supabase/ssr";
import { buildSupabaseCookieOptions } from "@/lib/supabase/cookie-options";

let browserClient: ReturnType<typeof createBrowserClient> | null = null;

export function createClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  const isHttps =
    typeof window !== "undefined"
      ? window.location.protocol === "https:"
      : process.env.NODE_ENV === "production";
  const cookieOptions = buildSupabaseCookieOptions(isHttps);

  if (typeof window === "undefined") {
    return createBrowserClient(supabaseUrl, supabaseKey, { cookieOptions });
  }

  if (!browserClient) {
    browserClient = createBrowserClient(supabaseUrl, supabaseKey, { cookieOptions });
  }

  return browserClient;
}
