import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { buildSupabaseCookieOptions, isHttpsRequest } from "@/lib/supabase/cookie-options";

export async function createClient() {
  const [cookieStore, headerList] = await Promise.all([cookies(), headers()]);
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  const cookieOptions = buildSupabaseCookieOptions(
    isHttpsRequest({
      forwardedProto: headerList.get("x-forwarded-proto"),
      host: headerList.get("x-forwarded-host") ?? headerList.get("host"),
    })
  );

  return createServerClient(supabaseUrl, supabaseKey, {
    cookieOptions,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options?: CookieOptions }>) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          );
        } catch {
          // The `setAll` method was called from a Server Component.
          // This can be ignored if you have middleware refreshing user sessions.
        }
      },
    },
  });
}
