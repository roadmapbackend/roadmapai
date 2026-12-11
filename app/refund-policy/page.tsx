import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";
import { PathStop } from "@/components/path";
import { SITE_CONFIG } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "Refund Policy | Daari",
  description:
    "Refund and billing exception policy for Daari one-time per-roadmap tiers and Google Pay (UPI) token top-ups.",
};

export default function RefundPolicyPage() {
  return (
    <LegalPageShell
      eyebrow="Legal · Billing"
      title="Refund Policy"
      subtitle="Clear terms covering non-refundable digital roadmap purchases, exception handling for duplicate or erroneous UPI/GPay charges, and refund timelines."
      currentPath="/refund-policy"
    >
      <PathStop title="Strict non-refundable policy">
        <p>
          All purchases on {SITE_CONFIG.brandName}—including one-time per-roadmap tiers (Sprint, Mastery, and
          Deep Dive) and roadmap token top-ups—are final and non-refundable once the roadmap or token budget
          is provisioned to your account.
        </p>
        <p>
          AI curriculum planning, lesson generation, and Socratic tutoring incur immediate third-party compute
          and model-inference costs, so refunds are not offered for partially used or unused token balances
          after provisioning.
        </p>
      </PathStop>

      <PathStop kind="branch" title="Exceptions for duplicate or erroneous charges">
        <p>
          We will review and issue a full refund if you experience any of the following verified billing errors:
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li>
            <span className="text-foreground font-medium">Duplicate charge:</span> Your Google Pay / UPI
            account was debited more than once for the same roadmap order or top-up.
          </li>
          <li>
            <span className="text-foreground font-medium">Failed delivery:</span> Funds were debited via UPI,
            but the corresponding roadmap order or token top-up was never provisioned and could not be credited
            manually.
          </li>
          <li>
            <span className="text-foreground font-medium">Unauthorized or erroneous billing:</span> An
            erroneous charge caused by a verifiable platform or payment-gateway defect.
          </li>
        </ul>
      </PathStop>

      <PathStop title="Refund processing timeline">
        <p>
          Approved refunds are issued strictly to the original payment method used during checkout (the source
          Google Pay / UPI bank account) within{" "}
          <span className="text-foreground font-medium">{SITE_CONFIG.refundWindowDays}</span> of approval.
        </p>
        <p>
          Depending on your bank or UPI provider, the credited amount may take additional settlement days to
          reflect on your statement.
        </p>
      </PathStop>

      <PathStop kind="branch" title="One-time payments (no recurring subscriptions)">
        <p>
          Payments on {SITE_CONFIG.brandName} are strictly one-time per roadmap or top-up via Google Pay
          (UPI QR or GPay App Intent)—there are no recurring monthly subscriptions or automatic renewals to
          cancel. You can view your roadmap balances and payment status anytime on{" "}
          <Link href="/billing" className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron">
            Roadmaps &amp; GPay
          </Link>
          .
        </p>
      </PathStop>

      <PathStop title="How to request a billing review" last>
        <p>
          Please submit billing exception requests within 7 days of the transaction date using our{" "}
          <Link
            href="/contact"
            className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
          >
            Contact page
          </Link>{" "}
          (select &ldquo;Billing &amp; Refund Exception&rdquo;) or by emailing{" "}
          <a
            href={`mailto:${SITE_CONFIG.supportEmail}`}
            className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
          >
            {SITE_CONFIG.supportEmail}
          </a>{" "}
          with your account email, payment date, amount, and Razorpay order or payment ID.
        </p>
      </PathStop>
    </LegalPageShell>
  );
}
