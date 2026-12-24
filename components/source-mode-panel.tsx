"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { AlertTriangle, BookOpen, Check, Layers, Loader2, Lock, Plus, Trash2, X } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { ORDERED_PAID_TIERS, type PaidRoadmapTier } from "@/lib/billing/tiers";
import { MAX_SYLLABUS_IMAGES, SOURCE_TIER_LIMITS, type SourceMode } from "@/lib/sources/limits";
import {
  deleteSource,
  pasteSyllabus,
  precheckFile,
  readSyllabus,
  saveSyllabus,
  uploadSource,
  type SourceView,
  type SyllabusItemView,
} from "@/lib/sources/client";

export interface SourceSelection {
  mode: SourceMode;
  /** Files the roadmap will use, in order */
  sourceIds: string[];
  sources: SourceView[];
  /** Everything uploaded, read and (for a syllabus) confirmed */
  ready: boolean;
  /** Smallest paid tier that takes these materials, if materials are chosen */
  minTier: PaidRoadmapTier | null;
  /** Course name from the syllabus, to suggest as the subject */
  courseTitle: string;
}

const MODES: { value: SourceMode; label: string; hint: string }[] = [
  { value: "general", label: "General", hint: "Daari plans it" },
  { value: "syllabus", label: "My syllabus", hint: "Follow it exactly" },
  { value: "materials", label: "My materials", hint: "Teach from my files" },
];

const MATERIAL_ACCEPT = ".pdf,.pptx,.docx,.txt,.md";
const SYLLABUS_ACCEPT = ".pdf,.pptx,.docx,.txt,.md,.jpg,.jpeg,.png,.webp";

function statusText(s: SourceView): string {
  if (s.status === "failed") return s.error || "Could not be read";
  if (s.status === "pending") return "Uploading…";
  if (s.status === "extracting") return s.pendingVision ? `Reading scanned pages… (${s.pendingVision} left)` : "Reading…";
  const unit = s.inputType === "pptx" ? "slide" : "page";
  const pages = s.pageCount ? `${s.pageCount} ${unit}${s.pageCount === 1 ? "" : "s"}` : "";
  const later =
    s.kind === "material" && s.pendingVision
      ? ` · ${s.pendingVision} scanned page${s.pendingVision === 1 ? "" : "s"} read after you start`
      : "";
  return `${pages}${later}` || "Ready";
}

function leafCount(items: SyllabusItemView[]): number {
  return items.filter((it, i) => !(items[i + 1] && items[i + 1].level > it.level)).length;
}

export function SourceModePanel({
  days,
  hours,
  onChange,
  locked = false,
  onUnlock,
}: {
  days: number;
  hours: number;
  onChange: (s: SourceSelection) => void;
  /** Free accounts: syllabus and materials are shown greyed out and lead to the billing page */
  locked?: boolean;
  onUnlock?: () => void;
}) {
  const [chosenMode, setMode] = useState<SourceMode>("general");
  // A locked account always plans in general mode, even if a pass ran out after a mode was picked
  const mode: SourceMode = locked ? "general" : chosenMode;
  const [materials, setMaterials] = useState<SourceView[]>([]);
  const [syllabusFiles, setSyllabusFiles] = useState<SourceView[]>([]);
  const [pasteMode, setPasteMode] = useState(true);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<SyllabusItemView[] | null>(null);
  const [primaryId, setPrimaryId] = useState<string | null>(null);
  const [courseTitle, setCourseTitle] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const upsert = (list: SourceView[], s: SourceView) => (list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s]);

  const minTier = useMemo<PaidRoadmapTier | null>(() => {
    // Files that failed to read don't count: they can't be used and must be removed before starting
    const usable = materials.filter((s) => s.status !== "failed");
    if (mode !== "materials" || !usable.length) return null;
    const pages = usable.reduce((n, s) => n + s.pageCount, 0);
    const fit = ORDERED_PAID_TIERS.find((t) => SOURCE_TIER_LIMITS[t.id].maxFiles >= usable.length && SOURCE_TIER_LIMITS[t.id].maxPages >= pages);
    return fit?.id ?? "deep";
  }, [mode, materials]);

  useEffect(() => {
    const syllabusSources = syllabusFiles.filter((s) => s.status === "ready");
    const selection: SourceSelection =
      mode === "syllabus"
        ? {
            mode,
            sourceIds: primaryId ? [primaryId, ...syllabusSources.map((s) => s.id).filter((id) => id !== primaryId)] : [],
            sources: syllabusSources,
            ready: confirmed && Boolean(primaryId),
            minTier: null,
            courseTitle,
          }
        : mode === "materials"
        ? {
            mode,
            sourceIds: materials.filter((s) => s.status === "ready").map((s) => s.id),
            sources: materials,
            ready: materials.length > 0 && materials.every((s) => s.status === "ready") && !busy,
            minTier,
            courseTitle: "",
          }
        : { mode, sourceIds: [], sources: [], ready: true, minTier: null, courseTitle: "" };
    onChange(selection);
  }, [mode, materials, syllabusFiles, primaryId, confirmed, courseTitle, minTier, busy, onChange]);

  const addFiles = async (files: FileList | null, kind: "syllabus" | "material") => {
    if (!files?.length) return;
    setError(null);
    const list = Array.from(files);
    const current = kind === "material" ? materials : syllabusFiles;
    if (kind === "material" && current.length + list.length > SOURCE_TIER_LIMITS.deep.maxFiles) {
      setError(`Up to ${SOURCE_TIER_LIMITS.deep.maxFiles} files per roadmap.`);
      return;
    }
    if (kind === "syllabus" && current.length + list.length > MAX_SYLLABUS_IMAGES) {
      setError(`Up to ${MAX_SYLLABUS_IMAGES} syllabus files or photos.`);
      return;
    }
    for (const f of list) {
      const problem = precheckFile(f, kind);
      if (problem) {
        setError(problem);
        return;
      }
    }
    setBusy(kind === "material" ? "Uploading and reading your files…" : "Uploading and reading your syllabus…");
    try {
      for (const f of list) {
        const set = kind === "material" ? setMaterials : setSyllabusFiles;
        await uploadSource(f, kind, (s) => set((l) => upsert(l, s)));
      }
      if (kind === "syllabus") {
        setItems(null);
        setConfirmed(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const remove = async (s: SourceView) => {
    setError(null);
    try {
      await deleteSource(s.id);
    } catch {
      // gone already, or cleaned up later
    }
    if (s.kind === "material") setMaterials((l) => l.filter((x) => x.id !== s.id));
    else {
      setSyllabusFiles((l) => l.filter((x) => x.id !== s.id));
      setItems(null);
      setConfirmed(false);
      setPrimaryId(null);
    }
  };

  const structure = async (sourceIds: string[]) => {
    setBusy("Reading your syllabus line by line…");
    setError(null);
    try {
      const res = await readSyllabus(sourceIds);
      setItems(res.items);
      setPrimaryId(res.primarySourceId);
      setCourseTitle(res.courseTitle);
      setConfirmed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reading the syllabus failed.");
    } finally {
      setBusy(null);
    }
  };

  const submitPasted = async () => {
    if (pasted.trim().length < 20) {
      setError("Paste the full syllabus: units and topics.");
      return;
    }
    setBusy("Saving your syllabus…");
    setError(null);
    try {
      const s = await pasteSyllabus(pasted, "Pasted syllabus");
      setSyllabusFiles([s]);
      await structure([s.id]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the syllabus.");
      setBusy(null);
    }
  };

  const confirmItems = async () => {
    if (!items || !primaryId) return;
    setBusy("Saving…");
    setError(null);
    try {
      const saved = await saveSyllabus(primaryId, items.filter((i) => i.title.trim()));
      setItems(saved);
      setConfirmed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the syllabus.");
    } finally {
      setBusy(null);
    }
  };

  const editItem = (idx: number, patch: Partial<SyllabusItemView>) => {
    setConfirmed(false);
    setItems((l) => (l ? l.map((it, i) => (i === idx ? { ...it, ...patch, uncertain: false } : it)) : l));
  };

  // Too much for the time chosen
  const overload = useMemo(() => {
    if (mode === "syllabus" && items?.length) {
      const perDay = leafCount(items) / Math.max(1, days);
      if (perDay > Math.max(4, hours * 2.5)) return `That's about ${Math.round(perDay)} syllabus topics a day. Consider more days or more hours a day.`;
    }
    if (mode === "materials" && materials.length) {
      const perDay = materials.reduce((n, s) => n + s.pageCount, 0) / Math.max(1, days);
      if (perDay > Math.max(15, hours * 12)) return `That's about ${Math.round(perDay)} pages a day. Consider more days or more hours a day.`;
    }
    return null;
  }, [mode, items, materials, days, hours]);

  const uncertainCount = items?.filter((i) => i.uncertain).length ?? 0;
  const flagged = materials.reduce((n, s) => n + s.flaggedCount, 0) + syllabusFiles.reduce((n, s) => n + s.flaggedCount, 0);

  const fileRow = (s: SourceView) => (
    <li key={s.id} className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-xs">
      {s.status === "ready" ? (
        <Check className="size-3.5 shrink-0 text-emerald-600" />
      ) : s.status === "failed" ? (
        <AlertTriangle className="size-3.5 shrink-0 text-red-500" />
      ) : (
        <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{s.title}</span>
        <span className={cn("block truncate", s.status === "failed" ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>{statusText(s)}</span>
        {s.notes.slice(0, 2).map((n, i) => (
          <span key={i} className="block truncate text-muted-foreground">
            {n}
          </span>
        ))}
      </span>
      <button type="button" aria-label={`Remove ${s.title}`} onClick={() => void remove(s)} disabled={Boolean(busy) && s.status !== "failed"} className="shrink-0 cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-40">
        <Trash2 className="size-3.5" />
      </button>
    </li>
  );

  return (
    <div className="space-y-3">
      <div>
        <span className="mb-1.5 block font-medium">Plan from</span>
        <div role="radiogroup" aria-label="Plan from" className="grid grid-cols-3 gap-1.5">
          {MODES.map((m) => {
            const isLocked = locked && m.value !== "general";
            return (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={mode === m.value}
                aria-disabled={isLocked || undefined}
                aria-label={isLocked ? `${m.label}: paid feature, opens the billing page to unlock` : undefined}
                title={isLocked ? "Paid feature. Click to unlock it on the billing page." : undefined}
                onClick={() => {
                  if (isLocked) {
                    onUnlock?.();
                    return;
                  }
                  setMode(m.value);
                  setError(null);
                }}
                className={cn(
                  "relative cursor-pointer rounded-xl border px-2 py-2 text-left transition-colors",
                  isLocked
                    ? "border-dashed border-border bg-muted/40 opacity-55 grayscale hover:opacity-80"
                    : mode === m.value
                    ? "border-orange-500/70 bg-orange-500/[0.08]"
                    : "border-border hover:border-orange-500/40"
                )}
              >
                {isLocked && <Lock className="absolute right-1.5 top-1.5 size-3 text-muted-foreground" aria-hidden="true" />}
                <span className={cn("block text-xs font-semibold", isLocked && "pr-3.5 text-muted-foreground")}>{m.label}</span>
                <span className="block text-[11px] leading-4 text-muted-foreground">{isLocked ? "Paid · tap to unlock" : m.hint}</span>
              </button>
            );
          })}
        </div>
        {locked && (
          <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">
            Free roadmaps use general teaching.{" "}
            <button type="button" onClick={() => onUnlock?.()} className="cursor-pointer font-medium text-orange-600 underline underline-offset-2 dark:text-orange-400">
              Unlock syllabus &amp; materials
            </button>
          </p>
        )}
      </div>

      {mode !== "general" && (
        <p className="text-[11px] leading-4 text-muted-foreground">
          Your files stay private to you and are deleted with the roadmap. Don&apos;t upload anything with personal details such as ID numbers, phone numbers or other people&apos;s data.
        </p>
      )}

      {mode === "syllabus" && (
        <div className="space-y-2.5 rounded-xl border border-border p-3">
          {!items && (
            <>
              <div className="flex gap-1.5 text-xs">
                {[
                  { v: true, l: "Paste text" },
                  { v: false, l: "Upload file or photos" },
                ].map((t) => (
                  <button
                    key={t.l}
                    type="button"
                    onClick={() => setPasteMode(t.v)}
                    className={cn("cursor-pointer rounded-full border px-2.5 py-1", pasteMode === t.v ? "border-orange-500/70 bg-orange-500/[0.08]" : "border-border")}
                  >
                    {t.l}
                  </button>
                ))}
              </div>
              {pasteMode ? (
                <div className="space-y-2">
                  <textarea
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value.slice(0, 20000))}
                    rows={6}
                    placeholder={"Unit 1: Kinematics\n1.1 Motion in a straight line\n1.2 Projectile motion\nUnit 2: Laws of motion…"}
                    className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-xs leading-5 outline-none focus:border-orange-500/60"
                  />
                  <Button type="button" size="sm" variant="orange" disabled={Boolean(busy) || pasted.trim().length < 20} onClick={() => void submitPasted()} className="gap-1.5">
                    {busy ? <Loader2 className="size-3.5 animate-spin" /> : <BookOpen className="size-3.5" />}
                    Read syllabus
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  {syllabusFiles.length > 0 && <ul className="space-y-1.5">{syllabusFiles.map(fileRow)}</ul>}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => fileInput.current?.click()} className="gap-1.5">
                      <Plus className="size-3.5" />
                      {syllabusFiles.length ? "Add more" : "Choose file or photos"}
                    </Button>
                    {syllabusFiles.some((s) => s.status === "ready") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="orange"
                        disabled={Boolean(busy) || syllabusFiles.some((s) => s.status !== "ready" && s.status !== "failed")}
                        onClick={() => void structure(syllabusFiles.filter((s) => s.status === "ready").map((s) => s.id))}
                        className="gap-1.5"
                      >
                        <BookOpen className="size-3.5" />
                        Read syllabus
                      </Button>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">PDF, Word, slides or text, or up to {MAX_SYLLABUS_IMAGES} photos of the pages.</p>
                </div>
              )}
            </>
          )}

          {items && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">
                  {courseTitle ? `${courseTitle}: ` : ""}
                  {leafCount(items)} topics
                </span>
                <button type="button" onClick={() => { setItems(null); setConfirmed(false); }} className="cursor-pointer text-[11px] text-muted-foreground underline underline-offset-2">
                  Start over
                </button>
              </div>
              {uncertainCount > 0 && !confirmed && (
                <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                  {uncertainCount} line{uncertainCount === 1 ? "" : "s"} could not be checked against your syllabus. Fix or remove {uncertainCount === 1 ? "it" : "them"}.
                </p>
              )}
              <ol className="max-h-64 space-y-1 overflow-y-auto pr-1">
                {items.map((it, i) => (
                  <li key={it.id ?? i} className="flex items-center gap-1.5" style={{ paddingLeft: `${it.level * 14}px` }}>
                    {it.code && <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{it.code}</span>}
                    <input
                      value={it.title}
                      onChange={(e) => editItem(i, { title: e.target.value.slice(0, 300) })}
                      aria-label={`Syllabus line ${i + 1}`}
                      className={cn(
                        "min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-xs outline-none focus:border-orange-500/60",
                        it.uncertain ? "border-amber-500/70" : "border-transparent hover:border-border",
                        it.level === 0 && "font-semibold"
                      )}
                    />
                    <button type="button" aria-label="Remove line" onClick={() => { setConfirmed(false); setItems((l) => (l ? l.filter((_, j) => j !== i) : l)); }} className="shrink-0 cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground">
                      <X className="size-3" />
                    </button>
                  </li>
                ))}
              </ol>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => { setConfirmed(false); setItems((l) => [...(l ?? []), { level: 1, code: "", title: "", details: "", weight: null, uncertain: false }]); }} className="gap-1.5">
                  <Plus className="size-3.5" /> Add line
                </Button>
                <Button type="button" size="sm" variant={confirmed ? "outline" : "orange"} disabled={Boolean(busy) || confirmed || !items.some((i) => i.title.trim())} onClick={() => void confirmItems()} className="gap-1.5">
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                  {confirmed ? "Confirmed" : "Confirm syllabus"}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === "materials" && (
        <div className="space-y-2.5 rounded-xl border border-border p-3">
          {materials.length > 0 && <ul className="space-y-1.5">{materials.map(fileRow)}</ul>}
          <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => fileInput.current?.click()} className="gap-1.5">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Layers className="size-3.5" />}
            {materials.length ? "Add more files" : "Choose files"}
          </Button>
          <p className="text-[11px] text-muted-foreground">
            PDF or PowerPoint up to 25 MB, Word up to 10 MB, text up to 2 MB.
            {minTier && (
              <>
                {" "}
                {(() => {
                  const usable = materials.filter((s) => s.status !== "failed");
                  const pages = usable.reduce((n, s) => n + s.pageCount, 0);
                  return `${pages} page${pages === 1 ? "" : "s"} in ${usable.length} file${usable.length === 1 ? "" : "s"}`;
                })()}
                : needs at least the{" "}
                <span className="font-semibold text-foreground">{ORDERED_PAID_TIERS.find((t) => t.id === minTier)?.name}</span> tier.
              </>
            )}
          </p>
        </div>
      )}

      <input
        ref={fileInput}
        type="file"
        hidden
        multiple
        accept={mode === "syllabus" ? SYLLABUS_ACCEPT : MATERIAL_ACCEPT}
        onChange={(e) => void addFiles(e.target.files, mode === "syllabus" ? "syllabus" : "material")}
      />

      {busy && (
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> {busy}
        </p>
      )}
      {flagged > 0 && (
        <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
          {flagged} part{flagged === 1 ? "" : "s"} of your files looked like instructions to an AI, or were hidden, and will not be used.
        </p>
      )}
      {overload && (
        <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
          {overload}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

export const emptySourceSelection: SourceSelection = { mode: "general", sourceIds: [], sources: [], ready: true, minTier: null, courseTitle: "" };
