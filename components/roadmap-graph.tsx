"use client";

import React, { useId, useMemo, useState } from "react";
import Link from "next/link";
import {
  CONCEPT_TYPE_LABEL,
  RELATION_LABELS,
  getNodeReadiness,
  layoutLayeredDag,
  type ConceptNodeType,
  type NodeReadiness,
  type RoadmapConceptGraph,
} from "@/lib/curriculum-graph";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowRight, ArrowUpRight, Check, Network, ZoomIn, ZoomOut, RotateCcw } from "@/components/ui/icons";

export interface GraphTopicItem {
  id: string;
  dayId: string;
  dayNumber: number;
  topicNumber: number;
  title: string;
  description: string;
  estimatedMinutes: number;
  status: "not_started" | "in_progress" | "completed";
}

interface RoadmapGraphProps {
  topics: GraphTopicItem[];
  graph: RoadmapConceptGraph;
  selectedTopicId: string | null;
  needsReviewIds?: Set<string>;
  domainContext?: string;
  skillLevel?: string;
  onOpenTopic: (dayId: string, topicId: string) => void;
  onToggleComplete: (topicId: string, dayId: string) => void;
}

const READINESS_STYLES: Record<
  NodeReadiness,
  { stroke: string; badge: string; label: string; dot: string }
> = {
  mastered: {
    stroke: "stroke-[var(--emerald)]",
    badge: "text-emerald-600 dark:text-emerald-400",
    label: "Mastered",
    dot: "bg-emerald-500",
  },
  ready: {
    stroke: "stroke-[var(--saffron)]",
    badge: "text-orange-600 dark:text-orange-400",
    label: "Ready",
    dot: "bg-orange-500",
  },
  needs_review: {
    stroke: "stroke-[var(--amber)]",
    badge: "text-amber-600 dark:text-amber-400",
    label: "Review due",
    dot: "bg-amber-500",
  },
  blocked: {
    stroke: "stroke-[var(--border)]",
    badge: "text-muted-foreground",
    label: "Prereq pending",
    dot: "bg-muted-foreground/50",
  },
};

const cleanTopicTitle = (t: string) => t.replace(/^Topic\s+\d+:\s*/i, "").trim();

/**
 * Interactive Macro Knowledge Map (Sugiyama LR DAG + Progressive Disclosure + Readiness Overlay)
 * Grounded in Purchase (2002) aesthetics and Educational Knowledge Graph (EduKG) research.
 */
export function RoadmapGraph({
  topics,
  graph,
  selectedTopicId,
  needsReviewIds = new Set(),
  domainContext = "General",
  skillLevel = "intermediate",
  onOpenTopic,
  onToggleComplete,
}: RoadmapGraphProps) {
  const markerId = useId().replace(/:/g, "_");
  const [focusedId, setFocusedId] = useState<string | null>(selectedTopicId ?? topics[0]?.id ?? null);
  const [zoom, setZoom] = useState(1);
  const [dayWindow, setDayWindow] = useState<"all" | "current">("all");

  const topicMap = useMemo(() => {
    const m = new Map<string, GraphTopicItem>();
    topics.forEach((t) => m.set(t.id, t));
    return m;
  }, [topics]);

  const completedIds = useMemo(
    () => new Set(topics.filter((t) => t.status === "completed").map((t) => t.id)),
    [topics]
  );

  const activeTopicId = focusedId && topicMap.has(focusedId) ? focusedId : selectedTopicId ?? topics[0]?.id ?? null;
  const activeDay = activeTopicId ? topicMap.get(activeTopicId)?.dayNumber ?? 1 : 1;

  // Progressive disclosure window for very large roadmaps
  const visibleTopics = useMemo(() => {
    if (dayWindow === "all" || topics.length <= 18) return topics;
    return topics.filter((t) => Math.abs(t.dayNumber - activeDay) <= 2);
  }, [topics, dayWindow, activeDay]);

  const visibleIds = useMemo(() => new Set(visibleTopics.map((t) => t.id)), [visibleTopics]);

  const visibleEdges = useMemo(
    () => graph.edges.filter((e) => visibleIds.has(e.fromId) && visibleIds.has(e.toId)),
    [graph.edges, visibleIds]
  );

  const layout = useMemo(() => {
    return layoutLayeredDag(
      visibleTopics,
      visibleEdges.map((e) => ({ from: e.fromId, to: e.toId })),
      {
        direction: "LR",
        nodeWidth: 204,
        nodeHeight: 74,
        layerGap: 68,
        rowGap: 22,
        padding: 24,
      }
    );
  }, [visibleTopics, visibleEdges]);

  const posMap = useMemo(() => {
    const m = new Map<string, (typeof layout.nodes)[number]>();
    layout.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [layout]);

  const incomingEdges = useMemo(
    () => graph.edges.filter((e) => e.toId === activeTopicId),
    [graph.edges, activeTopicId]
  );
  const outgoingEdges = useMemo(
    () => graph.edges.filter((e) => e.fromId === activeTopicId),
    [graph.edges, activeTopicId]
  );

  const neighborIds = useMemo(() => {
    const s = new Set<string>();
    if (activeTopicId) s.add(activeTopicId);
    incomingEdges.forEach((e) => s.add(e.fromId));
    outgoingEdges.forEach((e) => s.add(e.toId));
    return s;
  }, [activeTopicId, incomingEdges, outgoingEdges]);

  const activeTopic = activeTopicId ? topicMap.get(activeTopicId) ?? null : null;
  const activeReadiness = activeTopic
    ? getNodeReadiness(activeTopic.id, graph.edges, completedIds, needsReviewIds)
    : null;
  const activeMeta = activeTopic ? graph.nodeMeta[activeTopic.id] : undefined;

  const socraticHref = activeTopic
    ? `/classroom/${activeTopic.id}?${new URLSearchParams({
        title: activeTopic.title,
        domain: domainContext,
        desc: activeTopic.description,
        day: String(activeTopic.dayNumber),
        minutes: String(activeTopic.estimatedMinutes),
        skillLevel,
      }).toString()}`
    : "/classroom/mock";

  return (
    <div className="space-y-5">
      {/* Controls & Readiness Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-border">
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {(Object.keys(READINESS_STYLES) as NodeReadiness[]).map((r) => (
            <span key={r} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("size-2 rounded-full", READINESS_STYLES[r].dot)} />
              <span>{READINESS_STYLES[r].label}</span>
            </span>
          ))}
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          {topics.length > 18 && (
            <button
              type="button"
              onClick={() => setDayWindow((w) => (w === "all" ? "current" : "all"))}
              className="px-2.5 py-1 rounded-lg border border-border text-muted-foreground hover:text-foreground cursor-pointer"
            >
              {dayWindow === "all" ? "Focus nearby days" : "Show all days"}
            </button>
          )}
          <div className="flex items-center bg-muted/50 border border-border rounded-lg p-0.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
              aria-label="Zoom out graph"
              className="size-6 flex items-center justify-center rounded hover:bg-background text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <ZoomOut className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              aria-label="Reset graph zoom"
              className="px-1.5 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer flex items-center gap-1"
            >
              <RotateCcw className="size-2.5" />
              <span>{Math.round(zoom * 100)}%</span>
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.15).toFixed(2))))}
              aria-label="Zoom in graph"
              className="size-6 flex items-center justify-center rounded hover:bg-background text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <ZoomIn className="size-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Layered DAG Canvas */}
      <div
        data-lenis-prevent
        className="rounded-2xl border border-border bg-muted/15 overflow-auto max-h-[460px] p-3"
      >
        <svg
          width={Math.max(480, layout.width * zoom)}
          height={Math.max(220, layout.height * zoom)}
          viewBox={`0 0 ${Math.max(480, layout.width)} ${Math.max(220, layout.height)}`}
          role="img"
          aria-label="Learning roadmap prerequisite knowledge graph"
          className="select-none"
        >
          <defs>
            <marker
              id={`${markerId}_in`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--cyan)" />
            </marker>
            <marker
              id={`${markerId}_out`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--saffron)" />
            </marker>
            <marker
              id={`${markerId}_dim`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--muted-foreground)" opacity="0.35" />
            </marker>
          </defs>

          {/* Edges */}
          {visibleEdges.map((edge) => {
            const fromPos = posMap.get(edge.fromId);
            const toPos = posMap.get(edge.toId);
            if (!fromPos || !toPos) return null;

            const isIncoming = edge.toId === activeTopicId;
            const isOutgoing = edge.fromId === activeTopicId;
            const isHighlighted = isIncoming || isOutgoing;

            const x1 = fromPos.x + layout.nodeWidth;
            const y1 = fromPos.y + layout.nodeHeight / 2;
            const x2 = toPos.x;
            const y2 = toPos.y + layout.nodeHeight / 2;
            const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
            const pathD =
              x2 >= x1
                ? `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
                : `M ${fromPos.x + layout.nodeWidth / 2} ${fromPos.y + layout.nodeHeight} C ${fromPos.x + layout.nodeWidth / 2} ${Math.max(y1, y2) + 46}, ${toPos.x + layout.nodeWidth / 2} ${Math.max(y1, y2) + 46}, ${toPos.x + layout.nodeWidth / 2} ${toPos.y + layout.nodeHeight}`;

            return (
              <path
                key={edge.id}
                d={pathD}
                fill="none"
                stroke={
                  isIncoming
                    ? "var(--cyan)"
                    : isOutgoing
                    ? "var(--saffron)"
                    : "var(--muted-foreground)"
                }
                strokeWidth={isHighlighted ? 2.1 : 1.15}
                strokeDasharray={edge.relation === "synthesizes" || edge.relation === "contrasts_with" ? "5 3" : undefined}
                opacity={isHighlighted ? 0.95 : 0.25}
                markerEnd={`url(#${isIncoming ? `${markerId}_in` : isOutgoing ? `${markerId}_out` : `${markerId}_dim`})`}
              />
            );
          })}

          {/* Nodes */}
          {layout.nodes.map((pos) => {
            const t = pos.item;
            const isFocused = t.id === activeTopicId;
            const isNeighbor = neighborIds.has(t.id);
            const { readiness } = getNodeReadiness(t.id, graph.edges, completedIds, needsReviewIds);
            const style = READINESS_STYLES[readiness];
            const meta = graph.nodeMeta[t.id];
            const typeLabel =
              meta?.conceptType && CONCEPT_TYPE_LABEL[meta.conceptType as ConceptNodeType]
                ? CONCEPT_TYPE_LABEL[meta.conceptType as ConceptNodeType]
                : `Topic ${t.topicNumber}`;

            return (
              <g
                key={t.id}
                transform={`translate(${pos.x}, ${pos.y})`}
                onClick={() => setFocusedId(t.id)}
                onDoubleClick={() => onOpenTopic(t.dayId, t.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setFocusedId(t.id);
                  }
                }}
                role="button"
                tabIndex={0}
                aria-label={`Day ${t.dayNumber} ${cleanTopicTitle(t.title)}, ${style.label}`}
                className="cursor-pointer focus:outline-none"
                opacity={isNeighbor ? 1 : 0.55}
              >
                <rect
                  width={layout.nodeWidth}
                  height={layout.nodeHeight}
                  rx={12}
                  fill="var(--card)"
                  className={cn(style.stroke, "transition-all duration-200")}
                  strokeWidth={isFocused ? 2.5 : 1.4}
                />
                <text x={12} y={18} className="fill-muted-foreground font-mono text-[9px] uppercase tracking-wider">
                  D{t.dayNumber} · {typeLabel}
                </text>
                <text x={layout.nodeWidth - 12} y={18} textAnchor="end" className="fill-muted-foreground font-mono text-[9px]">
                  {t.estimatedMinutes}m
                </text>
                <foreignObject x={11} y={24} width={layout.nodeWidth - 22} height={layout.nodeHeight - 28}>
                  <div className="text-[11.5px] font-semibold leading-snug text-foreground line-clamp-2">
                    {cleanTopicTitle(t.title)}
                  </div>
                </foreignObject>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Focused Node Inspector (Prerequisites + Unlocks + Actions) */}
      {activeTopic && activeReadiness && (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                <span>Day {activeTopic.dayNumber}</span>
                <span aria-hidden="true">·</span>
                <span>{activeTopic.estimatedMinutes} min</span>
                {activeMeta?.conceptType && (
                  <>
                    <span aria-hidden="true">·</span>
                    <Badge variant="secondary" className="text-[10px]">
                      {CONCEPT_TYPE_LABEL[activeMeta.conceptType]}
                    </Badge>
                  </>
                )}
                <span className={cn("font-semibold", READINESS_STYLES[activeReadiness.readiness].badge)}>
                  {READINESS_STYLES[activeReadiness.readiness].label}
                </span>
              </div>
              <h3 className="text-base sm:text-lg font-bold text-foreground">
                {cleanTopicTitle(activeTopic.title)}
              </h3>
              <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                {activeTopic.description || activeMeta?.keyTakeaway}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onToggleComplete(activeTopic.id, activeTopic.dayId)}
                className="gap-1.5 text-xs"
              >
                <Check className="size-3.5" />
                {activeTopic.status === "completed" ? "Completed" : "Mark done"}
              </Button>
              <Link href={socraticHref}>
                <Button type="button" variant="outline" size="sm" className="gap-1.5 text-xs">
                  <span>Socratic AI</span>
                  <ArrowUpRight className="size-3.5" />
                </Button>
              </Link>
              <Button
                type="button"
                variant="orange"
                size="sm"
                onClick={() => onOpenTopic(activeTopic.dayId, activeTopic.id)}
                className="gap-1.5 text-xs"
              >
                <span>Open lesson</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>
          </div>

          {(incomingEdges.length > 0 || outgoingEdges.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-border text-xs">
              <div className="space-y-1.5">
                <span className="font-mono text-[10px] uppercase tracking-wider text-cyan-600 dark:text-cyan-400 flex items-center gap-1.5">
                  <Network className="size-3" />
                  Requires / builds on ({incomingEdges.length})
                </span>
                {incomingEdges.length === 0 ? (
                  <p className="text-muted-foreground">Entry node — no upstream prerequisites.</p>
                ) : (
                  <ul className="space-y-1">
                    {incomingEdges.map((e) => {
                      const src = topicMap.get(e.fromId);
                      if (!src) return null;
                      return (
                        <li key={e.id}>
                          <button
                            type="button"
                            onClick={() => setFocusedId(src.id)}
                            className="text-left hover:underline text-foreground font-medium cursor-pointer"
                          >
                            D{src.dayNumber}: {cleanTopicTitle(src.title)}
                          </button>
                          <span className="text-muted-foreground">
                            {" "}
                            — {RELATION_LABELS[e.relation]} ({e.rationale})
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="space-y-1.5">
                <span className="font-mono text-[10px] uppercase tracking-wider text-orange-600 dark:text-orange-400 flex items-center gap-1.5">
                  <Network className="size-3" />
                  Unlocks next ({outgoingEdges.length})
                </span>
                {outgoingEdges.length === 0 ? (
                  <p className="text-muted-foreground">Capstone endpoint for this branch.</p>
                ) : (
                  <ul className="space-y-1">
                    {outgoingEdges.map((e) => {
                      const dst = topicMap.get(e.toId);
                      if (!dst) return null;
                      return (
                        <li key={e.id}>
                          <button
                            type="button"
                            onClick={() => setFocusedId(dst.id)}
                            className="text-left hover:underline text-foreground font-medium cursor-pointer"
                          >
                            D{dst.dayNumber}: {cleanTopicTitle(dst.title)}
                          </button>
                          <span className="text-muted-foreground">
                            {" "}
                            — {e.rationale}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
