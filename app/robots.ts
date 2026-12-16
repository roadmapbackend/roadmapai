import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-config";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/auth/", "/workspace", "/classroom", "/studio", "/billing", "/reset-password"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
