import { createHmac } from "node:crypto";

const DISPOSABLE_DOMAINS = new Set([
  "10minutemail.com",
  "10minutemail.net",
  "20minutemail.com",
  "burnermail.io",
  "discard.email",
  "dispostable.com",
  "dropmail.me",
  "emailondeck.com",
  "fakeinbox.com",
  "getairmail.com",
  "getnada.com",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.net",
  "guerrillamail.org",
  "harakirimail.com",
  "inboxbear.com",
  "incognitomail.org",
  "jetable.org",
  "mailcatch.com",
  "maildrop.cc",
  "mailinator.com",
  "mailinator.net",
  "mailnesia.com",
  "mintemail.com",
  "mohmal.com",
  "mytemp.email",
  "nada.email",
  "sharklasers.com",
  "spamgourmet.com",
  "temp-mail.io",
  "temp-mail.org",
  "tempail.com",
  "tempmail.com",
  "tempmail.net",
  "tempmailo.com",
  "tempr.email",
  "throwawaymail.com",
  "trashmail.com",
  "trashmail.net",
  "wegwerfmail.de",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
]);

const RELAY_DOMAINS = new Set([
  "anonaddy.me",
  "duck.com",
  "mozmail.com",
  "passinbox.com",
  "passmail.net",
  "privaterelay.appleid.com",
  "simplelogin.com",
  "slmail.me",
]);

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/** Canonicalizes an email address to catch +aliases and Gmail dot variations */
export function canonicalizeEmail(rawEmail: string): {
  normalized: string;
  canonical: string;
  domain: string;
  hasPlusAlias: boolean;
  isDisposable: boolean;
  isRelay: boolean;
} {
  const cleaned = rawEmail.trim().toLowerCase();
  const atIdx = cleaned.lastIndexOf("@");
  if (atIdx <= 0) {
    return {
      normalized: cleaned,
      canonical: cleaned,
      domain: "",
      hasPlusAlias: false,
      isDisposable: false,
      isRelay: false,
    };
  }

  let local = cleaned.slice(0, atIdx);
  let domain = cleaned.slice(atIdx + 1);
  if (domain === "googlemail.com") domain = "gmail.com";

  const plusIdx = local.indexOf("+");
  const hasPlusAlias = plusIdx !== -1;
  if (hasPlusAlias) {
    local = local.slice(0, plusIdx);
  }
  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, "");
  }

  return {
    normalized: cleaned,
    canonical: `${local}@${domain}`,
    domain,
    hasPlusAlias,
    isDisposable: DISPOSABLE_DOMAINS.has(domain),
    isRelay: RELAY_DOMAINS.has(domain),
  };
}

let warnedMissingPepper = false;

function getHashPepper(): string {
  const configured = process.env.RISK_HASH_PEPPER;
  if (configured && configured.length >= 16) return configured;

  if (!warnedMissingPepper) {
    warnedMissingPepper = true;
    console.warn("[security] RISK_HASH_PEPPER not set; deriving ephemeral fallback key for HMAC signals.");
  }
  return process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_URL || "daari-dev-fallback-pepper";
}

/** Computes a privacy-preserving keyed HMAC-SHA256 digest */
export function hmacSignal(purpose: string, value: string): string {
  return createHmac("sha256", getHashPepper())
    .update(`${purpose}:${value}`)
    .digest("hex")
    .slice(0, 48);
}

/** Extracts the best-effort client IP from reverse-proxy headers */
export function extractClientIp(headers: Headers): string {
  const cfIp = headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = headers.get("x-real-ip")?.trim();
  return realIp || "0.0.0.0";
}

/** Extracts coarse /24 (IPv4) or /48 (IPv6) subnet prefix */
export function extractSubnetPrefix(ip: string): string {
  if (ip.includes(".")) {
    const parts = ip.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (ip.includes(":")) {
    const segs = ip.split(":").slice(0, 3);
    return `${segs.join(":")}::/48`;
  }
  return ip;
}
