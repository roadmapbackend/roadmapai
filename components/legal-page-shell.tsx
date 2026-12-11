import React from "react";
import Link from "next/link";
import { SiteFooter } from "@/components/site-footer";
import { LEGAL_LINKS, SITE_CONFIG } from "@/lib/site-config";

interface LegalPageShellProps {
  eyebrow: string;
  title: string;
  subtitle: string;
  currentPath: string;
  lastUpdated?: string;
  children: React.ReactNode;
}

export function LegalPageShell({
  eyebrow,
  title,
  subtitle,
  currentPath,
  lastUpdated = SITE_CONFIG.policyLastUpdated,
  children,
}: LegalPageShellProps) {
  const relatedLinks = LEGAL_LINKS.filter((item) => item.href !== currentPath);

  return (
    <div className="min-h-screen bg-background text-foreground font-sans overflow-x-clip transition-colors duration-200">
      <main className="mx-auto max-w-4xl px-6 sm:px-10 pt-44 sm:pt-48 pb-16">
        <header className="mb-16 sm:mb-20 border-b border-border/60 pb-10">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-orange-600 dark:text-orange-400">
            {eyebrow}
          </p>
          <h1 className="mt-3 text-4xl sm:text-5xl md:text-6xl font-black tracking-[-0.03em] text-foreground">
            {title}
          </h1>
          <p className="mt-4 max-w-[62ch] text-lg sm:text-xl leading-relaxed text-muted-foreground">
            {subtitle}
          </p>
          <p className="mt-5 font-mono text-xs uppercase tracking-wider text-muted-foreground/80">
            Last updated: {lastUpdated}
          </p>
        </header>

        {children}

        <nav
          aria-label="Related Policy and Support Pages"
          className="mt-16 pt-8 border-t border-border/60 flex flex-wrap items-center gap-2.5"
        >
          <span className="mr-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
            More pages:
          </span>
          {relatedLinks.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="inline-flex h-9 items-center rounded-full border border-border bg-card/60 px-4 text-xs font-semibold text-foreground transition-colors hover:bg-muted"
            >
              {item.label}
            </Link>
          ))}
        </nav>
      </main>
      <SiteFooter />
    </div>
  );
}
