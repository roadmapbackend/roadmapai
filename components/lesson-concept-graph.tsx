"use client";

import React, { useId, useMemo, useState } from "react";
import {
  layoutLayeredDag,
  type LessonConceptGraph as LessonConceptGraphData,
  type LessonGraphNode,
} from "@/lib/curriculum-graph";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ArrowRight, Check, ChevronRight, Network, RotateCcw } from "@/components/ui/icons";

const ROLE_STYLES: Record<
  LessonGraphNode["role"],
  { border: string; badge: string; label: string }
> = {
  core: {
    border: "stroke-[var(--saffron)]",
    badge: "text-orange-600 dark:text-orange-400",
    label: "Core",
  },
  input: {
    border: "stroke-[var(--cyan)]",
    badge: "text-cyan-600 dark:text-cyan-400",
    label: "Input",
  },
  process: {
    border: "stroke-[var(--purple)]",
    badge: "text-purple-600 dark:text-purple-400",
    label: "Mechanism",
  },
  outcome: {
    border: "stroke-[var(--emerald)]",
    badge: "text-emerald-600 dark:text-emerald-400",
    label: "Outcome",
  },
  pitfall: {
    border: "stroke-[var(--rose)]",
    badge: "text-rose-600 dark:text-rose-400",
    label: "Trap",
  },
};

/**
 * Interactive Stepped Concept Graph (Tversky 2002; Novak; Sweller Spatial Contiguity; Schroeder 2018)
 * Integrates verb-labeled node-link topology directly beside stepped explanations and a constructive link challenge.
 */
export function LessonConceptGraph({ graph }: { graph: LessonConceptGraphData }) {
  const markerId = useId().replace(/:/g, "_");
  const steps = graph.steps ?? [];
  const [stepIdx, setStepIdx] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [challengeChoice, setChallengeChoice] = useState<string | null>(null);

  const layout = useMemo(() => {
    const nodes = (graph.nodes ?? []).slice(0, 9);
    const edges = (graph.edges ?? []).map((e) => ({ from: e.from, to: e.to }));
    return layoutLayeredDag(nodes, edges, {
      direction: "TD",
      nodeWidth: 164,
      nodeHeight: 54,
      layerGap: 54,
      rowGap: 22,
      padding: 20,
    });
  }, [graph.nodes, graph.edges]);

  const posMap = useMemo(() => {
    const m = new Map<string, (typeof layout.nodes)[number]>();
    layout.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [layout]);

  const activeStep = steps[stepIdx] ?? null;
  const activeNodes = new Set(showAll || !activeStep ? graph.nodes.map((n) => n.id) : activeStep.activeNodeIds);
  const activeEdges = new Set(showAll || !activeStep ? graph.edges.map((e) => e.id) : activeStep.activeEdgeIds);

  const selectedNode =
    graph.nodes.find((n) => n.id === selectedNodeId) ??
    (activeStep ? graph.nodes.find((n) => activeStep.activeNodeIds.includes(n.id)) : graph.nodes[0]) ??
    null;

  const challenge = graph.mapChallenge;
  const challengeAnswered = challengeChoice !== null;
  const challengeCorrect = challenge && challengeChoice === challenge.correctOption;

  return (
    <div className="my-5 rounded-2xl border border-border bg-card overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="size-7 rounded-lg bg-orange-500/10 border border-orange-500/20 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
            <Network className="size-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-mono font-semibold text-foreground truncate">{graph.title}</p>
            <p className="text-[11px] text-muted-foreground">
              Click any node or step through to trace how each mechanism connects
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className={cn(
              "px-2.5 py-1 rounded-md border transition-colors cursor-pointer",
              showAll
                ? "border-orange-500/50 bg-orange-500/10 text-foreground font-semibold"
                : "border-border text-muted-foreground hover:text-foreground"
            )}
          >
            {showAll ? "Full map" : "Focus step"}
          </button>
          {steps.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setStepIdx(0);
                setShowAll(false);
                setSelectedNodeId(null);
              }}
              aria-label="Reset diagram steps"
              className="size-7 rounded-md border border-border flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <RotateCcw className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Spatial Contiguity Layout: SVG Graph + Integrated Step Controller */}
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* Interactive SVG Concept Map */}
        <div className="lg:col-span-7 p-4 bg-muted/15 border-b lg:border-b-0 lg:border-r border-border overflow-x-auto flex items-center justify-center">
          <svg
            viewBox={`0 0 ${Math.max(layout.width, 320)} ${Math.max(layout.height, 220)}`}
            role="img"
            aria-label={graph.title}
            className="w-full max-w-[600px] h-auto select-none"
          >
            <defs>
              <marker
                id={`${markerId}_active`}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--saffron)" />
              </marker>
              <marker
                id={`${markerId}_dim`}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--muted-foreground)" opacity="0.45" />
              </marker>
            </defs>

            {/* Edges with Novakian Verb Labels */}
            {(graph.edges ?? []).map((edge) => {
              const fromPos = posMap.get(edge.from);
              const toPos = posMap.get(edge.to);
              if (!fromPos || !toPos) return null;

              const isChallengeEdge =
                challenge &&
                !challengeCorrect &&
                edge.from === challenge.fromNodeId &&
                edge.to === challenge.toNodeId;

              const x1 = fromPos.x + layout.nodeWidth / 2;
              const y1 = fromPos.y + layout.nodeHeight;
              const x2 = toPos.x + layout.nodeWidth / 2;
              const y2 = toPos.y;
              const dy = Math.max(24, Math.abs(y2 - y1) * 0.5);
              const pathD =
                y2 >= y1
                  ? `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`
                  : `M ${x1} ${fromPos.y} C ${x1 - 36} ${(fromPos.y + y2) / 2}, ${x2 - 36} ${(fromPos.y + y2) / 2}, ${x2} ${y2 + layout.nodeHeight}`;

              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;
              const isEdgeActive = activeEdges.has(edge.id);
              const labelText = isChallengeEdge ? "???" : edge.verb;
              const pillW = Math.min(132, Math.max(46, labelText.length * 6.2 + 14));

              return (
                <g key={edge.id} className="transition-opacity duration-300" opacity={isEdgeActive ? 1 : 0.3}>
                  <path
                    d={pathD}
                    fill="none"
                    stroke={isChallengeEdge ? "var(--amber)" : isEdgeActive ? "var(--saffron)" : "var(--muted-foreground)"}
                    strokeWidth={isEdgeActive ? 2 : 1.3}
                    strokeDasharray={isChallengeEdge ? "4 3" : undefined}
                    markerEnd={`url(#${isEdgeActive ? `${markerId}_active` : `${markerId}_dim`})`}
                  />
                  {labelText && (
                    <g transform={`translate(${midX}, ${midY})`}>
                      <rect
                        x={-pillW / 2}
                        y={-10}
                        width={pillW}
                        height={20}
                        rx={6}
                        fill="var(--card)"
                        stroke={isChallengeEdge ? "var(--amber)" : isEdgeActive ? "var(--saffron)" : "var(--border)"}
                        strokeWidth={1}
                      />
                      <text
                        x={0}
                        y={3.5}
                        textAnchor="middle"
                        className="fill-foreground font-mono text-[9.5px] font-medium"
                      >
                        {labelText.length > 20 ? `${labelText.slice(0, 18)}…` : labelText}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Concept Nodes */}
            {layout.nodes.map((pos) => {
              const node = pos.item;
              const isActive = activeNodes.has(node.id);
              const isSelected = selectedNodeId === node.id;
              const roleStyle = ROLE_STYLES[node.role] ?? ROLE_STYLES.process;

              return (
                <g
                  key={node.id}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  onClick={() => setSelectedNodeId(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedNodeId(node.id);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.label}: ${node.summary}`}
                  className="cursor-pointer focus:outline-none"
                  opacity={isActive ? 1 : 0.38}
                >
                  <rect
                    width={layout.nodeWidth}
                    height={layout.nodeHeight}
                    rx={12}
                    fill="var(--card)"
                    className={cn(
                      "transition-all duration-200",
                      isSelected || isActive ? roleStyle.border : "stroke-[var(--border)]"
                    )}
                    strokeWidth={isSelected ? 2.4 : isActive ? 1.8 : 1.1}
                  />
                  <text
                    x={12}
                    y={17}
                    className="fill-muted-foreground font-mono text-[8.5px] uppercase tracking-wider"
                  >
                    {roleStyle.label}
                  </text>
                  <foreignObject x={10} y={20} width={layout.nodeWidth - 20} height={layout.nodeHeight - 24}>
                    <div className="text-[11px] font-semibold leading-tight text-foreground line-clamp-2">
                      {node.label}
                    </div>
                  </foreignObject>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Integrated Step Walkthrough & Node Inspector */}
        <div className="lg:col-span-5 p-4 flex flex-col justify-between gap-4 bg-card">
          {steps.length > 0 && activeStep ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-wider text-orange-600 dark:text-orange-400 font-semibold">
                  Step {stepIdx + 1} of {steps.length}
                </span>
                <div className="flex items-center gap-1">
                  {steps.map((s, idx) => (
                    <button
                      key={s.stepNumber}
                      type="button"
                      onClick={() => {
                        setStepIdx(idx);
                        setShowAll(false);
                      }}
                      aria-label={`Jump to step ${idx + 1}: ${s.title}`}
                      className={cn(
                        "h-1.5 rounded-full transition-all cursor-pointer",
                        idx === stepIdx ? "w-5 bg-orange-500" : "w-2 bg-muted-foreground/30 hover:bg-muted-foreground/60"
                      )}
                    />
                  ))}
                </div>
              </div>

              <h4 className="text-sm font-bold text-foreground leading-snug">{activeStep.title}</h4>
              <p className="text-xs sm:text-[13px] leading-relaxed text-muted-foreground">
                {activeStep.explanation}
              </p>

              {activeStep.probe && (
                <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/5 p-3 text-xs text-foreground">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-cyan-600 dark:text-cyan-400 block mb-1">
                    Think before advancing
                  </span>
                  {activeStep.probe}
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={stepIdx === 0}
                  onClick={() => {
                    setStepIdx((i) => Math.max(0, i - 1));
                    setShowAll(false);
                  }}
                  className="text-xs h-8 px-2.5"
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="orange"
                  size="sm"
                  disabled={stepIdx >= steps.length - 1}
                  onClick={() => {
                    setStepIdx((i) => Math.min(steps.length - 1, i + 1));
                    setShowAll(false);
                  }}
                  className="text-xs h-8 px-3 gap-1"
                >
                  <span>Next step</span>
                  <ArrowRight className="size-3.5" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* Selected Node Detail */}
          {selectedNode && (
            <div className="pt-3 border-t border-border text-xs space-y-1">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                <ChevronRight className="size-3 text-orange-500" />
                <span>Selected node: {selectedNode.label}</span>
              </div>
              <p className="text-muted-foreground leading-relaxed">{selectedNode.summary}</p>
            </div>
          )}
        </div>
      </div>

      {/* Constructive Map Challenge (Schroeder et al. 2018) */}
      {challenge && (
        <div className="px-4 py-3.5 border-t border-border bg-muted/25 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-mono text-[10px] uppercase tracking-wider text-amber-600 dark:text-amber-400 font-semibold">
              Complete the map link
            </span>
            {challengeAnswered && (
              <span
                className={cn(
                  "text-xs font-mono font-semibold flex items-center gap-1",
                  challengeCorrect ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                )}
              >
                {challengeCorrect && <Check className="size-3.5" />}
                {challengeCorrect ? "Link verified" : "Re-check the mechanism"}
              </span>
            )}
          </div>
          <p className="text-xs text-foreground leading-relaxed">{challenge.prompt}</p>
          <div className="flex flex-wrap gap-2">
            {challenge.options.map((opt) => {
              const picked = challengeChoice === opt;
              const isCorrectOpt = opt === challenge.correctOption;
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setChallengeChoice(opt)}
                  className={cn(
                    "px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors cursor-pointer",
                    !challengeAnswered && "border-border bg-background hover:border-orange-500/60 text-foreground",
                    challengeAnswered &&
                      isCorrectOpt &&
                      "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold",
                    challengeAnswered &&
                      picked &&
                      !isCorrectOpt &&
                      "border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300",
                    challengeAnswered && !picked && !isCorrectOpt && "border-border/60 opacity-55 text-muted-foreground"
                  )}
                >
                  {opt}
                </button>
              );
            })}
          </div>
          {challengeAnswered && (
            <p className="text-xs text-muted-foreground leading-relaxed pt-1">{challenge.explanation}</p>
          )}
        </div>
      )}
    </div>
  );
}
