import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";
import { PathStop } from "@/components/path";
import { ContactForm } from "@/components/contact/contact-form";
import { SITE_CONFIG } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "Contact Us | Daari",
  description:
    "Contact Daari support for billing inquiries, refund exception reviews, privacy requests, or technical help.",
};

export default function ContactPage() {
  return (
    <LegalPageShell
      eyebrow="Support · Contact"
      title="Contact Us"
      subtitle="Reach our support team for account help, billing or duplicate-charge reviews, data requests, or feedback."
      currentPath="/contact"
    >
      <PathStop title="Direct support & business details">
        <p>
          <span className="text-foreground font-medium">{SITE_CONFIG.brandName}</span> is operated by{" "}
          <span className="text-foreground font-medium">{SITE_CONFIG.legalEntityName}</span>.
        </p>

        <div className="mt-2 rounded-2xl border border-border bg-card/60 p-5 sm:p-6 space-y-3 text-sm">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 border-b border-border/50 pb-3">
            <span className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              Support Email
            </span>
            <a
              href={`mailto:${SITE_CONFIG.supportEmail}`}
              className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
            >
              {SITE_CONFIG.supportEmail}
            </a>
          </div>

          {SITE_CONFIG.supportPhone && (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 border-b border-border/50 pb-3">
              <span className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
                Phone
              </span>
              <a
                href={`tel:${SITE_CONFIG.supportPhone}`}
                className="font-semibold text-foreground hover:text-saffron"
              >
                {SITE_CONFIG.supportPhone}
              </a>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 border-b border-border/50 pb-3">
            <span className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              Support Hours
            </span>
            <span className="text-foreground">{SITE_CONFIG.supportHours}</span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 border-b border-border/50 pb-3">
            <span className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              Response Time
            </span>
            <span className="text-foreground">Within {SITE_CONFIG.responseSla}</span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1">
            <span className="font-mono text-xs uppercase tracking-wider text-muted-foreground shrink-0">
              Registered Address
            </span>
            <span className="text-foreground sm:text-right">{SITE_CONFIG.businessAddress}</span>
          </div>
        </div>

        <p className="text-sm">
          For duplicate charges or failed-delivery billing checks, please review our{" "}
          <Link
            href="/refund-policy"
            className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron"
          >
            Refund Policy
          </Link>{" "}
          and include your payment reference below.
        </p>
      </PathStop>

      <PathStop kind="done" title="Send a message" last>
        <p>
          Fill out the form below and our team will get back to you within {SITE_CONFIG.responseSla}.
        </p>
        <ContactForm />
      </PathStop>
    </LegalPageShell>
  );
}
