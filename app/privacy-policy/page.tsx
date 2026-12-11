import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";
import { PathStop } from "@/components/path";
import { SITE_CONFIG } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "Privacy Policy | Daari",
  description:
    "How Daari collects, uses, stores, and protects account, learning, cookie, and payment information.",
};

export default function PrivacyPolicyPage() {
  return (
    <LegalPageShell
      eyebrow="Legal · Privacy"
      title="Privacy Policy"
      subtitle={`How ${SITE_CONFIG.legalEntityName} (“${SITE_CONFIG.brandName}”) handles your account data, learning activity, cookies, and payment telemetry.`}
      currentPath="/privacy-policy"
    >
      <PathStop title="Information we collect">
        <p>
          When you create an account or use {SITE_CONFIG.brandName}, we collect only the information needed to
          authenticate you, personalize your learning paths, and prevent abuse:
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li>
            <span className="text-foreground font-medium">Account &amp; profile details:</span> Name, email
            address, and authentication provider metadata (for email/password or Google OAuth sign-in).
          </li>
          <li>
            <span className="text-foreground font-medium">Learning activity:</span> Subjects, roadmap
            structures, generated lessons, Socratic dialogue history, mastery state, and AI token usage logs.
          </li>
          <li>
            <span className="text-foreground font-medium">Support inquiries:</span> Name, email, topic, and
            message contents submitted through our{" "}
            <Link href="/contact" className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron">
              Contact form
            </Link>
            .
          </li>
        </ul>
      </PathStop>

      <PathStop kind="branch" title="Payment & security data">
        <p>
          Payments are processed directly through Razorpay for Google Pay (UPI QR and GPay App Intent).{" "}
          {SITE_CONFIG.brandName} never stores raw bank account credentials, card numbers, or raw UPI VPAs on
          its servers.
        </p>
        <p>
          We retain only non-sensitive order references (such as Razorpay order, QR, and payment IDs) along
          with one-way cryptographic hashes of anti-abuse signals (such as hashed IP addresses or hashed
          payer-VPA fingerprints) to enforce rate limits and protect the one-time free roadmap slot.
        </p>
      </PathStop>

      <PathStop title="Cookies & browser storage">
        <p>
          We use session cookies managed through Supabase SSR to maintain authenticated sessions across browser
          and server requests, configured with <code className="font-mono text-xs text-foreground">SameSite=Lax</code>{" "}
          and <code className="font-mono text-xs text-foreground">Secure</code> over HTTPS.
        </p>
        <p>
          We also use browser <code className="font-mono text-xs text-foreground">localStorage</code> and{" "}
          <code className="font-mono text-xs text-foreground">sessionStorage</code> solely for interface
          preferences—such as theme (light/dark), text zoom level, intro-skip preference, and guest preview
          counters—not for advertising tracking.
        </p>
      </PathStop>

      <PathStop kind="branch" title="Third-party processors">
        <p>To deliver the service, relevant data is processed by trusted infrastructure providers:</p>
        <ul className="list-disc pl-5 space-y-2">
          <li>
            <span className="text-foreground font-medium">Supabase:</span> Authentication, PostgreSQL database
            storage, and row-level access controls.
          </li>
          <li>
            <span className="text-foreground font-medium">Google Gemini API:</span> Generating roadmaps,
            lessons, and Socratic evaluation responses from your prompts.
          </li>
          <li>
            <span className="text-foreground font-medium">Razorpay (Google Pay / UPI):</span> Processing
            one-time UPI QR and GPay payments and verifying transaction status.
          </li>
        </ul>
      </PathStop>

      <PathStop title="Retention, your rights & contact" last>
        <p>
          We retain your account and roadmap data for as long as your account remains active or as required by
          applicable billing and tax laws in {SITE_CONFIG.jurisdiction}.
        </p>
        <p>
          You may request access to, correction of, or deletion of your personal data at any time by
          contacting{" "}
          <a
            href={`mailto:${SITE_CONFIG.supportEmail}`}
            className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
          >
            {SITE_CONFIG.supportEmail}
          </a>{" "}
          or submitting a &ldquo;Privacy &amp; Data Request&rdquo; on our{" "}
          <Link href="/contact" className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron">
            Contact page
          </Link>
          . {SITE_CONFIG.brandName} is not directed to children under 13 (or the minimum digital consent age
          in your jurisdiction). We may update this policy periodically and reflect changes via the &ldquo;Last
          updated&rdquo; date above.
        </p>
      </PathStop>
    </LegalPageShell>
  );
}
