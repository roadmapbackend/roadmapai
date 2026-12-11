import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";
import { PathStop } from "@/components/path";
import { SITE_CONFIG } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "Return Policy | Daari",
  description:
    "Return Policy for Daari digital AI learning roadmaps, lessons, Socratic tutoring, and token plans.",
};

export default function ReturnPolicyPage() {
  return (
    <LegalPageShell
      eyebrow="Legal · Policy"
      title="Return Policy"
      subtitle="Daari delivers digital AI learning services and token quotas electronically. No physical items are shipped or returned."
      currentPath="/return-policy"
    >
      <PathStop title="Digital delivery only">
        <p>
          All roadmap tiers (Sprint, Mastery, Deep Dive) and token top-ups offered by{" "}
          <span className="text-foreground font-medium">{SITE_CONFIG.legalEntityName}</span>{" "}
          ({SITE_CONFIG.brandName}) are intangible digital services delivered electronically to your
          authenticated account.
        </p>
        <p>
          Because there are no physical goods, hardware, or printed materials shipped, traditional product
          returns or reverse-logistics pickups do not apply.
        </p>
      </PathStop>

      <PathStop kind="branch" title="Access & delivery verification">
        <p>
          Upon successful payment confirmation from Razorpay for your Google Pay (UPI) transaction, your
          roadmap tier or token top-up budget is provisioned directly to your account.
        </p>
        <p>
          If your payment succeeded but your roadmap slot or token quota does not appear on{" "}
          <Link href="/billing" className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron">
            Roadmaps &amp; GPay
          </Link>
          , refresh the page or check your order status. If the issue persists, contact us right away with
          your account email and Razorpay order or payment ID so we can verify and restore access.
        </p>
      </PathStop>

      <PathStop title="Duplicate or erroneous charges" last>
        <p>
          While digital services cannot be returned after provisioning, verified duplicate charges or failed
          deliveries where funds were debited without provisioning are eligible for review under our{" "}
          <Link
            href="/refund-policy"
            className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
          >
            Refund Policy
          </Link>
          .
        </p>
        <p>
          To report a delivery problem or billing discrepancy, reach out via our{" "}
          <Link
            href="/contact"
            className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
          >
            Contact page
          </Link>{" "}
          or email{" "}
          <a
            href={`mailto:${SITE_CONFIG.supportEmail}`}
            className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
          >
            {SITE_CONFIG.supportEmail}
          </a>
          .
        </p>
      </PathStop>
    </LegalPageShell>
  );
}
