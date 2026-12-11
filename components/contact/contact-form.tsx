"use client";

import React, { useEffect, useId, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { SITE_CONFIG } from "@/lib/site-config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowRight, Check, Loader2 } from "@/components/ui/icons";

const TOPICS = [
  { value: "general", label: "General Support" },
  { value: "billing_refund", label: "Billing & Refund Exception" },
  { value: "privacy_data", label: "Privacy & Data Request" },
  { value: "technical", label: "Technical Issue" },
  { value: "other", label: "Other" },
] as const;

type TopicValue = (typeof TOPICS)[number]["value"];

export function ContactForm() {
  const nameId = useId();
  const emailId = useId();
  const topicId = useId();
  const subjectId = useId();
  const messageId = useId();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [topic, setTopic] = useState<TopicValue>("general");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [website, setWebsite] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<
    | { kind: "success"; referenceId: string }
    | { kind: "error"; text: string }
    | null
  >(null);

  useEffect(() => {
    let active = true;
    const prefillUser = async () => {
      try {
        const {
          data: { user },
        } = await createClient().auth.getUser();
        if (!active || !user) return;
        if (user.email) {
          setEmail((prev) => prev || user.email || "");
        }
        const metaName =
          typeof user.user_metadata?.full_name === "string"
            ? user.user_metadata.full_name.trim()
            : "";
        if (metaName) {
          setName((prev) => prev || metaName);
        }
      } catch {
        // Anonymous visitors do not need prefill
      }
    };
    void prefillUser();
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    setStatus(null);
    setSubmitting(true);

    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, topic, subject, message, website }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        referenceId?: string;
        error?: string;
      };

      if (!res.ok) {
        setStatus({
          kind: "error",
          text:
            data.error ||
            `Could not send your message right now. You can email ${SITE_CONFIG.supportEmail} directly.`,
        });
        return;
      }

      setStatus({
        kind: "success",
        referenceId: data.referenceId || "RECEIVED",
      });
      setSubject("");
      setMessage("");
    } catch {
      setStatus({
        kind: "error",
        text: `Network error while sending your message. Please email ${SITE_CONFIG.supportEmail} directly.`,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const mailtoSubject = encodeURIComponent(subject || `[Daari] ${topic}`);
  const mailtoBody = encodeURIComponent(message || "");
  const mailtoHref = `mailto:${SITE_CONFIG.supportEmail}?subject=${mailtoSubject}&body=${mailtoBody}`;

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-4 rounded-2xl border border-border bg-card/60 p-6 sm:p-7 space-y-5"
    >
      {/* Honeypot field for bot filtering */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor={`${nameId}-website`}>Website</label>
        <input
          id={`${nameId}-website`}
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label
            htmlFor={nameId}
            className="block text-xs font-mono uppercase tracking-wider text-muted-foreground"
          >
            Your name
          </label>
          <Input
            id={nameId}
            name="name"
            type="text"
            autoComplete="name"
            required
            minLength={2}
            maxLength={100}
            placeholder="Alex Rivera"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={emailId}
            className="block text-xs font-mono uppercase tracking-wider text-muted-foreground"
          >
            Email address
          </label>
          <Input
            id={emailId}
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label
            htmlFor={topicId}
            className="block text-xs font-mono uppercase tracking-wider text-muted-foreground"
          >
            Topic
          </label>
          <select
            id={topicId}
            name="topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value as TopicValue)}
            className="flex h-10 w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground focus-visible:border-foreground transition font-sans"
          >
            {TOPICS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={subjectId}
            className="block text-xs font-mono uppercase tracking-wider text-muted-foreground"
          >
            Subject
          </label>
          <Input
            id={subjectId}
            name="subject"
            type="text"
            required
            minLength={3}
            maxLength={160}
            placeholder="Brief summary of your request"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={messageId}
          className="block text-xs font-mono uppercase tracking-wider text-muted-foreground"
        >
          Message
        </label>
        <textarea
          id={messageId}
          name="message"
          rows={5}
          required
          minLength={10}
          maxLength={3000}
          placeholder="Include relevant details (e.g., account email or transaction ID for billing inquiries)."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className="flex w-full rounded-xl border border-border bg-background px-4 py-3 text-sm text-foreground placeholder:text-muted-foreground/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground focus-visible:border-foreground disabled:cursor-not-allowed disabled:opacity-50 transition font-sans resize-y min-h-[120px]"
        />
      </div>

      {status && (
        <div
          role={status.kind === "error" ? "alert" : "status"}
          aria-live="polite"
          className={`rounded-xl border px-4 py-3 text-sm leading-relaxed ${
            status.kind === "success"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          {status.kind === "success" ? (
            <span className="flex items-start gap-2">
              <Check className="size-4 shrink-0 mt-0.5" />
              <span>
                Message received (Reference{" "}
                <span className="font-mono font-semibold">{status.referenceId}</span>). We aim to reply within{" "}
                {SITE_CONFIG.responseSla}.
              </span>
            </span>
          ) : (
            <span>
              {status.text}{" "}
              <a
                href={mailtoHref}
                className="font-semibold underline underline-offset-4 hover:opacity-80"
              >
                Open in your email client
              </a>
              .
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
        <Button type="submit" variant="orange" disabled={submitting} className="gap-2">
          {submitting ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              <span>Sending message...</span>
            </>
          ) : (
            <>
              <span>Send message</span>
              <ArrowRight className="size-4" />
            </>
          )}
        </Button>

        <a
          href={mailtoHref}
          className="text-xs font-mono uppercase tracking-wider text-muted-foreground hover:text-foreground underline underline-offset-4 transition-colors"
        >
          Or email {SITE_CONFIG.supportEmail}
        </a>
      </div>
    </form>
  );
}
