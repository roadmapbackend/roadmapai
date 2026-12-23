/**
 * Pedagogical Knowledge Graph (DAG) & Stepped Concept Diagram Engine
 * Grounded in:
 * - Novak & Canas Concept Mapping (explicit verb-labeled propositions)
 * - Purchase (2002) & Sugiyama DAG layout aesthetics (layered, minimal crossings)
 * - Sweller / Mayer Cognitive Load Theory & Spatial Contiguity
 * - Tversky et al. (2002) Interactive Stepped Diagrams
 * - Schroeder et al. (2018) Constructive Map Engagement
 */

export type ConceptNodeType =
  | "mental_model"
  | "mechanic"
  | "pitfall"
  | "synthesis"
  | "retrieval"
  | "remediation";

export type ConceptRelation =
  | "prerequisite_for"
  | "builds_on"
  | "contrasts_with"
  | "synthesizes";

export interface RoadmapConceptEdge {
  id: string;
  /** Topic key or UUID of source node (e.g. "d1-t1" or actual UUID) */
  fromId: string;
  /** Topic key or UUID of target node */
  toId: string;
  relation: ConceptRelation;
  /** Short verb-phrase rationale explaining WHY the link exists */
  rationale: string;
}

export interface RoadmapConceptMeta {
  topicKey: string;
  conceptType: ConceptNodeType;
  keyTakeaway?: string;
  isRemediation?: boolean;
  remediationForTopicId?: string;
}

export interface RoadmapConceptGraph {
  edges: RoadmapConceptEdge[];
  nodeMeta: Record<string, RoadmapConceptMeta>;
  spacedCheckpoints: number[];
  version: number;
}

export const RELATION_LABELS: Record<ConceptRelation, string> = {
  prerequisite_for: "unlocks",
  builds_on: "builds on",
  contrasts_with: "contrasts with",
  synthesizes: "synthesizes",
};

export const CONCEPT_TYPE_LABEL: Record<ConceptNodeType, string> = {
  mental_model: "Mental model",
  mechanic: "Core mechanic",
  pitfall: "Pitfall & edge",
  synthesis: "Synthesis",
  retrieval: "Spaced check",
  remediation: "Refresher",
};

/** Micro-level stepped concept graph embedded inside a single lesson */
export interface LessonGraphNode {
  id: string;
  label: string;
  role: "core" | "input" | "process" | "outcome" | "pitfall";
  summary: string;
}

export interface LessonGraphEdge {
  id: string;
  from: string;
  to: string;
  /** Explicit Novakian linking verb phrase (e.g. "requires", "prevents", "triggers") */
  verb: string;
}

export interface LessonGraphStep {
  stepNumber: number;
  title: string;
  explanation: string;
  activeNodeIds: string[];
  activeEdgeIds: string[];
  /** Optional micro-prediction or elaborative check tied to this step */
  probe?: string;
}

export interface LessonConceptGraph {
  title: string;
  nodes: LessonGraphNode[];
  edges: LessonGraphEdge[];
  steps: LessonGraphStep[];
  /** Constructive graph challenge (Schroeder et al. 2018): repair or complete one edge */
  mapChallenge?: {
    prompt: string;
    fromNodeId: string;
    toNodeId: string;
    options: string[];
    correctOption: string;
    explanation: string;
  };
}

/** Long-form reading written as continuous prose, calibrated to the learner's level */
export interface LessonDeepDive {
  sections: Array<{ heading: string; body: string }>;
}

/** What a lesson was taught from, when its roadmap follows a syllabus or the learner's own materials */
export interface LessonSourceGrounding {
  mode: "syllabus" | "materials";
  /** Syllabus lines the topic covers */
  syllabus: Array<{ code: string; title: string }>;
  /** Pieces of the learner's files the lesson drew on (open the file at that page) */
  references: Array<{ sourceId: string; title: string; pageStart: number | null; pageEnd: number | null; heading: string }>;
  /** What the lesson added beyond the syllabus or materials, in one sentence */
  beyond: string;
}

/** Structured cognitive-science lesson delivered by Agent 3 */
export interface StructuredLesson {
  version: 2;
  /** Present only for syllabus and materials roadmaps */
  sourceGrounding?: LessonSourceGrounding;
  /** Prose deep dive shown after the cards (absent in lessons generated before it existed) */
  deepDive?: LessonDeepDive;
  /** Module 1: Graph anchor & advance organizer */
  advanceOrganizer: {
    coreQuestion: string;
    buildsOn: string;
    unlocks: string;
  };
  /** Module 2: Refutation text (Tippett 2010; Sinatra et al. 2011) */
  refutation: {
    misconception: string;
    whyItBreaks: string;
    accurateModel: string;
  };
  /** Module 3: Concreteness fading arc (Fyfe et al. 2014) */
  concretenessFading: {
    concreteAnchor: string;
    formalRule: string;
    keyInvariants: string[];
  };
  /** Interactive stepped concept graph (Tversky 2002; Novak; Sweller) */
  conceptGraph: LessonConceptGraph;
  /** Module 4: Worked example + faded completion step (Sweller) */
  workedExample: {
    title: string;
    scenario: string;
    walkthroughSteps: Array<{ label: string; detail: string }>;
    completionPrompt: string;
    completionAnswer: string;
  };
  /** Common failure modes */
  pitfalls: Array<{
    title: string;
    symptom: string;
    rootCause: string;
    fix: string;
  }>;
  /** Module 5: Inline retrieval practice gate (Dunlosky et al. 2013) */
  retrievalCheck: {
    question: string;
    options?: string[];
    correctOption?: string;
    expectedReasoning: string;
    misconceptionTrap: string;
  };
}

/** Ensures prerequisite edges form a valid DAG without cycles */
export function sanitizeConceptGraph(
  nodeOrder: string[],
  edges: RoadmapConceptEdge[],
  nodeMeta: Record<string, RoadmapConceptMeta> = {},
  spacedCheckpoints: number[] = []
): RoadmapConceptGraph {
  const indexOf = new Map<string, number>();
  nodeOrder.forEach((id, idx) => indexOf.set(id, idx));

  const seen = new Set<string>();
  const cleanEdges: RoadmapConceptEdge[] = [];

  for (const edge of edges) {
    const fromIdx = indexOf.get(edge.fromId);
    const toIdx = indexOf.get(edge.toId);
    if (fromIdx === undefined || toIdx === undefined || edge.fromId === edge.toId) continue;

    // Enforce forward flow on prerequisite/builds_on/synthesizes edges to guarantee a strict DAG
    const directional = edge.relation !== "contrasts_with";
    const fromId = directional && fromIdx > toIdx ? edge.toId : edge.fromId;
    const toId = directional && fromIdx > toIdx ? edge.fromId : edge.toId;

    const dedupKey = `${fromId}|${toId}|${edge.relation}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    cleanEdges.push({
      id: edge.id || `e-${cleanEdges.length + 1}`,
      fromId,
      toId,
      relation: edge.relation,
      rationale: edge.rationale.trim(),
    });
  }

  return {
    edges: cleanEdges,
    nodeMeta,
    spacedCheckpoints,
    version: 2,
  };
}

export type NodeReadiness = "mastered" | "ready" | "needs_review" | "blocked";

export function getNodeReadiness(
  nodeId: string,
  edges: RoadmapConceptEdge[],
  completedIds: Set<string>,
  needsReviewIds: Set<string> = new Set()
): { readiness: NodeReadiness; unmetPrereqIds: string[] } {
  if (needsReviewIds.has(nodeId)) {
    return { readiness: "needs_review", unmetPrereqIds: [] };
  }
  if (completedIds.has(nodeId)) {
    return { readiness: "mastered", unmetPrereqIds: [] };
  }

  const prereqIds = edges
    .filter((e) => e.toId === nodeId && (e.relation === "prerequisite_for" || e.relation === "builds_on"))
    .map((e) => e.fromId);

  const unmet = prereqIds.filter((pid) => !completedIds.has(pid));
  return {
    readiness: unmet.length === 0 ? "ready" : "blocked",
    unmetPrereqIds: unmet,
  };
}

export interface PositionedGraphNode<T> {
  item: T;
  id: string;
  layer: number;
  row: number;
  x: number;
  y: number;
}

/**
 * Sugiyama-inspired layered DAG layout with barycenter crossing minimization (Purchase, 2002).
 * Keeps flow strictly left-to-right (macro roadmap) or top-to-bottom (micro concept map).
 */
export function layoutLayeredDag<T extends { id: string }>(
  items: T[],
  edges: Array<{ from: string; to: string }>,
  options: {
    direction?: "LR" | "TD";
    nodeWidth?: number;
    nodeHeight?: number;
    layerGap?: number;
    rowGap?: number;
    padding?: number;
  } = {}
): {
  nodes: Array<PositionedGraphNode<T>>;
  width: number;
  height: number;
  nodeWidth: number;
  nodeHeight: number;
} {
  const {
    direction = "TD",
    nodeWidth = 190,
    nodeHeight = 68,
    layerGap = 64,
    rowGap = 28,
    padding = 24,
  } = options;

  if (items.length === 0) {
    return { nodes: [], width: 200, height: 120, nodeWidth, nodeHeight };
  }

  const ids = new Set(items.map((n) => n.id));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  items.forEach((n) => {
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
  });

  // Break back-edges using item order so layout always terminates cleanly
  const orderMap = new Map(items.map((n, i) => [n.id, i]));
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    if ((orderMap.get(e.from) ?? 0) < (orderMap.get(e.to) ?? 0)) {
      incoming.get(e.to)!.push(e.from);
      outgoing.get(e.from)!.push(e.to);
    }
  }

  // 1. Longest-path layer assignment
  const layerOf = new Map<string, number>();
  for (const item of items) {
    const parents = incoming.get(item.id) ?? [];
    const maxParent = parents.reduce((acc, pid) => Math.max(acc, layerOf.get(pid) ?? 0), -1);
    layerOf.set(item.id, maxParent + 1);
  }

  const maxLayer = Math.max(0, ...Array.from(layerOf.values()));
  const layers: T[][] = Array.from({ length: maxLayer + 1 }, () => []);
  items.forEach((item) => {
    layers[layerOf.get(item.id) ?? 0].push(item);
  });

  // 2. Barycenter sweep (2 passes) to minimize edge crossings
  for (let pass = 0; pass < 2; pass++) {
    for (let l = 1; l < layers.length; l++) {
      const prevOrder = new Map(layers[l - 1].map((n, idx) => [n.id, idx]));
      layers[l].sort((a, b) => {
        const pa = incoming.get(a.id) ?? [];
        const pb = incoming.get(b.id) ?? [];
        const ba = pa.length ? pa.reduce((s, id) => s + (prevOrder.get(id) ?? 0), 0) / pa.length : 999;
        const bb = pb.length ? pb.reduce((s, id) => s + (prevOrder.get(id) ?? 0), 0) / pb.length : 999;
        return ba - bb;
      });
    }
  }

  const maxPerLayer = Math.max(1, ...layers.map((l) => l.length));
  const positioned: Array<PositionedGraphNode<T>> = [];

  layers.forEach((layerItems, layerIdx) => {
    const offset = (maxPerLayer - layerItems.length) / 2;
    layerItems.forEach((item, rowIdx) => {
      const centeredRow = rowIdx + offset;
      const x =
        direction === "LR"
          ? padding + layerIdx * (nodeWidth + layerGap)
          : padding + centeredRow * (nodeWidth + rowGap);
      const y =
        direction === "LR"
          ? padding + centeredRow * (nodeHeight + rowGap)
          : padding + layerIdx * (nodeHeight + layerGap);

      positioned.push({
        item,
        id: item.id,
        layer: layerIdx,
        row: rowIdx,
        x,
        y,
      });
    });
  });

  const width =
    direction === "LR"
      ? padding * 2 + (maxLayer + 1) * nodeWidth + maxLayer * layerGap
      : padding * 2 + maxPerLayer * nodeWidth + Math.max(0, maxPerLayer - 1) * rowGap;
  const height =
    direction === "LR"
      ? padding * 2 + maxPerLayer * nodeHeight + Math.max(0, maxPerLayer - 1) * rowGap
      : padding * 2 + (maxLayer + 1) * nodeHeight + maxLayer * layerGap;

  return { nodes: positioned, width, height, nodeWidth, nodeHeight };
}

const STRUCTURED_PREFIX = "<!--DAARI_V2\n";
const STRUCTURED_SUFFIX = "\n-->";

/** Embeds structured lesson JSON inside content_markdown with a readable Markdown fallback */
export function serializeStructuredLesson(lesson: StructuredLesson, title: string): string {
  const json = JSON.stringify(lesson);
  const fallbackMd = [
    `# ${title}`,
    "",
    `> **Core Question:** ${lesson.advanceOrganizer.coreQuestion}`,
    "",
    `## 1. Common Misconception & Accurate Model`,
    `- **Trap:** ${lesson.refutation.misconception}`,
    `- **Why it breaks:** ${lesson.refutation.whyItBreaks}`,
    `- **Accurate model:** ${lesson.refutation.accurateModel}`,
    "",
    `## 2. Concrete Intuition to Formal Rule`,
    lesson.concretenessFading.concreteAnchor,
    "",
    lesson.concretenessFading.formalRule,
    "",
    `## 3. Worked Example: ${lesson.workedExample.title}`,
    lesson.workedExample.scenario,
    ...(lesson.deepDive?.sections ?? []).flatMap((section) => ["", `## ${section.heading}`, section.body]),
  ].join("\n");

  return `${STRUCTURED_PREFIX}${json}${STRUCTURED_SUFFIX}\n\n${fallbackMd}`;
}

/** Extracts a StructuredLesson v2 payload from content_markdown if present */
export function parseStructuredLesson(raw: string | null | undefined): StructuredLesson | null {
  if (!raw || !raw.startsWith(STRUCTURED_PREFIX)) return null;
  const endIdx = raw.indexOf(STRUCTURED_SUFFIX, STRUCTURED_PREFIX.length);
  if (endIdx === -1) return null;
  try {
    const parsed = JSON.parse(raw.slice(STRUCTURED_PREFIX.length, endIdx));
    if (parsed && parsed.version === 2 && parsed.conceptGraph && parsed.refutation) {
      return parsed as StructuredLesson;
    }
  } catch {
    return null;
  }
  return null;
}

