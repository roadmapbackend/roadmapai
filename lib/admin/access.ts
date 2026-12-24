/**
 * Who may open the admin page. Server code only: the list never reaches the browser.
 * ADMIN_EMAILS (comma separated) replaces the default list when set.
 */

const DEFAULT_ADMIN_EMAILS = ["parthasureshm@gmail.com", "daarihq@gmail.com"];

/** Gmail delivers "a.b+tag@gmail.com" to "ab@gmail.com", so those count as the same address */
export function normalizeEmail(email: string): string {
  const at = email.trim().toLowerCase().lastIndexOf("@");
  if (at < 1) return "";
  const lower = email.trim().toLowerCase();
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") {
    local = local.split("+")[0].replace(/\./g, "");
  }
  if (!local || !domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return "";
  return `${local}@${domain}`;
}

export function adminEmails(env: string | undefined = process.env.ADMIN_EMAILS): string[] {
  const raw = env && env.trim() ? env.split(",") : DEFAULT_ADMIN_EMAILS;
  return raw.map(normalizeEmail).filter(Boolean);
}

interface MaybeAdmin {
  email?: string | null;
  email_confirmed_at?: string | null;
}

/** Pass only a user from supabase.auth.getUser() (checked by the auth server), never one read from cookies */
export function isAdminUser(user: MaybeAdmin | null | undefined, list: string[] = adminEmails()): boolean {
  if (!user?.email || !user.email_confirmed_at) return false;
  const email = normalizeEmail(user.email);
  return Boolean(email) && list.includes(email);
}
