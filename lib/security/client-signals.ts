"use client";

const DID_KEY = "daari_did";

function getOrCreateDeviceId(): string {
  try {
    let did = localStorage.getItem(DID_KEY);
    if (!did) {
      did =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(DID_KEY, did);
    }
    // Also mirror in a SameSite=Lax cookie so OAuth /auth/callback can read it server-side
    document.cookie = `${DID_KEY}=${encodeURIComponent(did)}; path=/; max-age=31536000; SameSite=Lax`;
    return did;
  } catch {
    return "ephemeral";
  }
}

function getCanvasSignature(): string {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 180;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "no-canvas";
    ctx.textBaseline = "top";
    ctx.font = "13px Arial";
    ctx.fillStyle = "#f97316";
    ctx.fillRect(10, 4, 40, 14);
    ctx.fillStyle = "#0f172a";
    ctx.fillText("daari-fp-1", 4, 6);
    return canvas.toDataURL().slice(-48);
  } catch {
    return "no-canvas";
  }
}

/**
 * Collects non-invasive browser/device signals and hashes them locally with SHA-256.
 * Used as a probabilistic anti-abuse signal alongside IP, email canonicalization, and velocity.
 */
export async function collectDeviceSignalPayload(): Promise<string> {
  if (typeof window === "undefined") return "";
  const did = getOrCreateDeviceId();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  const raw = [
    did,
    navigator.userAgent || "",
    navigator.language || "",
    tz,
    `${window.screen?.width ?? 0}x${window.screen?.height ?? 0}x${window.screen?.colorDepth ?? 0}`,
    String(navigator.hardwareConcurrency ?? 0),
    getCanvasSignature(),
  ].join("|");

  try {
    if (crypto?.subtle) {
      const bytes = new TextEncoder().encode(raw);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // Fallback to FNV-1a style deterministic hash if subtle crypto unavailable
  }

  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv-${(hash >>> 0).toString(16)}-${did.slice(0, 12)}`;
}
