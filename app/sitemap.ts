import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-config";

/** Public pages only; signed-in pages are disallowed in robots.ts */
const PUBLIC_PATHS = ["", "/about", "/contact", "/privacy-policy", "/refund-policy", "/return-policy", "/disclaimer"];

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PATHS.map((path) => ({
    url: `${SITE_URL}${path}`,
    changeFrequency: path === "" ? "weekly" : "yearly",
    priority: path === "" ? 1 : 0.5,
  }));
}
