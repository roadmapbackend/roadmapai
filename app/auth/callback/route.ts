import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeRedirect } from "@/lib/auth-redirect";
import { assessSignupRisk, BAND_MONTHLY_TOKENS, persistRiskAssessment, type RiskBand } from "@/lib/security/risk-engine";
import { extractClientIp } from "@/lib/security/signals";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const destination = safeRedirect(searchParams.get("next") ?? searchParams.get("redirectedFrom"));

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // Score first-time OAuth signups or unlock starter budget after email verification
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        const admin = createAdminClient();

        if (user && admin) {
          const { data: existingRisk } = await admin
            .from("security_risk_profiles")
            .select("user_id, risk_band, email_verified")
            .eq("user_id", user.id)
            .maybeSingle();

          const emailVerified = Boolean(user.email_confirmed_at);

          if (!existingRisk) {
            const cookieStore = await cookies();
            const did = cookieStore.get("daari_did")?.value || null;
            const clientIp = extractClientIp(request.headers);
            const assessment = await assessSignupRisk({
              email: user.email || "",
              clientIp,
              deviceFingerprint: did,
              excludeUserId: user.id,
            });
            await persistRiskAssessment({
              userId: user.id,
              assessment,
              emailVerified,
            });
          } else if (!existingRisk.email_verified && emailVerified) {
            const band = (existingRisk.risk_band as RiskBand) || "low";
            await admin
              .from("security_risk_profiles")
              .update({ email_verified: true, updated_at: new Date().toISOString() })
              .eq("user_id", user.id);

            if (band === "medium") {
              await admin.rpc("apply_risk_token_budget", {
                p_user_id: user.id,
                p_max_tokens: BAND_MONTHLY_TOKENS.medium,
              });
            }
          }
        }
      } catch (err) {
        console.warn("[auth/callback] risk sync notice:", err);
      }

      return NextResponse.redirect(`${origin}${destination}`);
    }
  }

  // A password link that failed goes back to where a new one can be sent
  if (destination === "/reset-password") {
    return NextResponse.redirect(`${origin}/reset-password`);
  }

  // Return the user to an error page with instructions
  return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
}
