/** Public address of the site, for robots.txt and sitemap.xml */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://daarihq.com").replace(/\/$/, "");

export const SITE_CONFIG = {
  brandName: "Daari",
  legalEntityName:
    process.env.NEXT_PUBLIC_BUSINESS_NAME || "Daari Learning (Sole Proprietorship)",
  supportEmail: process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "support@daarihq.com",
  supportPhone: process.env.NEXT_PUBLIC_SUPPORT_PHONE || "",
  businessAddress:
    process.env.NEXT_PUBLIC_BUSINESS_ADDRESS ||
    "[Registered Business Address — Set NEXT_PUBLIC_BUSINESS_ADDRESS]",
  jurisdiction: process.env.NEXT_PUBLIC_JURISDICTION || "India",
  supportHours: "Monday – Friday, 10:00 AM – 6:00 PM IST",
  responseSla: "1–2 business days",
  refundWindowDays: "5–7 business days",
  policyLastUpdated: "December 1, 2026",
} as const;

export const LEGAL_LINKS = [
  { href: "/about", label: "About Us" },
  { href: "/contact", label: "Contact" },
  { href: "/privacy-policy", label: "Privacy Policy" },
  { href: "/refund-policy", label: "Refund Policy" },
  { href: "/return-policy", label: "Return Policy" },
  { href: "/disclaimer", label: "Disclaimer" },
] as const;
