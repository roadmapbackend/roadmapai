import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";
import { PathStop } from "@/components/path";
import { SITE_CONFIG } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "Disclaimer | Daari",
  description:
    "Educational and AI-generated content disclaimer, limitation of liability, and external resource notice for Daari.",
};

export default function DisclaimerPage() {
  return (
    <LegalPageShell
      eyebrow="Legal · Notice"
      title="Disclaimer"
      subtitle="Important notices regarding AI-generated educational content, third-party references, and service limitations."
      currentPath="/disclaimer"
    >
      <PathStop title="Educational purpose only">
        <p>
          All learning roadmaps, lessons, practice exercises, and Socratic evaluations provided by{" "}
          {SITE_CONFIG.brandName} are intended solely for general educational and self-directed study
          purposes.
        </p>
        <p>
          {SITE_CONFIG.brandName} is an independent study tool and is not an accredited university,
          certification body, or examination authority.
        </p>
      </PathStop>

      <PathStop kind="branch" title="AI-generated content notice">
        <p>
          Curriculum structures, explanations, code examples, and Socratic feedback are generated dynamically
          by artificial intelligence models (including Google Gemini). While designed to check reasoning and
          surface misconceptions, AI outputs may occasionally contain inaccuracies, omissions, or outdated
          information.
        </p>
        <p>
          You are responsible for verifying critical facts, formulas, code, and references against primary
          documentation or qualified instructors before relying on them in production, academic exams, or
          high-stakes decisions.
        </p>
      </PathStop>

      <PathStop title="No professional advice">
        <p>
          Nothing on {SITE_CONFIG.brandName} constitutes legal, medical, healthcare, financial, tax,
          investment, or safety-critical engineering advice. Always consult a licensed professional for
          decisions in regulated or high-risk domains.
        </p>
      </PathStop>

      <PathStop kind="branch" title="No outcome guarantees & external links">
        <p>
          Completing a roadmap or Socratic check does not guarantee exam scores, job placement, admission, or
          specific learning outcomes. Any recommended external courses, articles, or third-party resources
          belong to their respective owners and are governed by their own terms and privacy policies.
        </p>
      </PathStop>

      <PathStop title="Availability & limitation of liability" last>
        <p>
          {SITE_CONFIG.brandName} is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis,
          subject to monthly or per-roadmap AI token limits and upstream cloud, model, and payment-gateway
          availability.
        </p>
        <p>
          To the fullest extent permitted by the laws of {SITE_CONFIG.jurisdiction},{" "}
          {SITE_CONFIG.legalEntityName} disclaims liability for indirect, incidental, or consequential damages
          arising from use of the platform. Questions may be directed to{" "}
          <Link href="/contact" className="font-semibold text-foreground underline underline-offset-4 hover:text-saffron">
            our Contact page
          </Link>
          .
        </p>
      </PathStop>
    </LegalPageShell>
  );
}
