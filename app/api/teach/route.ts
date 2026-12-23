import { NextRequest, NextResponse } from "next/server";
import { cleanDeep, dataBlock, DATA_BLOCK_RULES, safeLink } from "@/lib/security/content-clean";
import { generateJson } from "@/lib/gemini";
import { requireAuthAndQuota, recordServerTokenUsage } from "@/lib/server-auth";
import { assertSafeUserContent, ContentPolicyError } from "@/lib/security/safety";
import { synthesizeResearchedLesson } from "@/lib/knowledge-engine";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isOutdatedLesson } from "@/lib/lesson-quality";
import { NO_USAGE } from "@/lib/usage";
import { GROUNDING_SCHEMA, groundingRules, loadGrounding, parseSourceNotes, type Grounding } from "@/lib/sources/grounding";
import {
  serializeStructuredLesson,
  type LessonConceptGraph,
  type LessonGraphEdge,
  type LessonGraphNode,
  type LessonGraphStep,
  type StructuredLesson,
} from "@/lib/curriculum-graph";

export const maxDuration = 60;

const VALID_ROLES: LessonGraphNode["role"][] = ["core", "input", "process", "outcome", "pitfall"];

const TEACH_SCHEMA = {
  type: "OBJECT",
  properties: {
    advance_organizer: {
      type: "OBJECT",
      properties: {
        core_question: { type: "STRING" },
        builds_on: { type: "STRING" },
        unlocks: { type: "STRING" },
      },
      required: ["core_question", "builds_on", "unlocks"],
    },
    refutation: {
      type: "OBJECT",
      properties: {
        misconception: { type: "STRING" },
        why_it_breaks: { type: "STRING" },
        accurate_model: { type: "STRING" },
      },
      required: ["misconception", "why_it_breaks", "accurate_model"],
    },
    concreteness_fading: {
      type: "OBJECT",
      properties: {
        concrete_anchor: { type: "STRING" },
        formal_rule: { type: "STRING" },
        key_invariants: { type: "ARRAY", items: { type: "STRING" } },
      },
      required: ["concrete_anchor", "formal_rule", "key_invariants"],
    },
    concept_graph: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING" },
        nodes: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              id: { type: "STRING" },
              label: { type: "STRING" },
              role: { type: "STRING", enum: VALID_ROLES },
              summary: { type: "STRING" },
            },
            required: ["id", "label", "role", "summary"],
          },
        },
        edges: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              id: { type: "STRING" },
              from: { type: "STRING" },
              to: { type: "STRING" },
              verb: { type: "STRING" },
            },
            required: ["id", "from", "to", "verb"],
          },
        },
        steps: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              step_number: { type: "INTEGER" },
              title: { type: "STRING" },
              explanation: { type: "STRING" },
              active_node_ids: { type: "ARRAY", items: { type: "STRING" } },
              active_edge_ids: { type: "ARRAY", items: { type: "STRING" } },
              probe: { type: "STRING" },
            },
            required: ["step_number", "title", "explanation", "active_node_ids", "active_edge_ids"],
          },
        },
        map_challenge: {
          type: "OBJECT",
          properties: {
            prompt: { type: "STRING" },
            from_node_id: { type: "STRING" },
            to_node_id: { type: "STRING" },
            options: { type: "ARRAY", items: { type: "STRING" } },
            correct_option: { type: "STRING" },
            explanation: { type: "STRING" },
          },
          required: ["prompt", "from_node_id", "to_node_id", "options", "correct_option", "explanation"],
        },
      },
      required: ["title", "nodes", "edges", "steps", "map_challenge"],
    },
    worked_example: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING" },
        scenario: { type: "STRING" },
        walkthrough_steps: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              label: { type: "STRING" },
              detail: { type: "STRING" },
            },
            required: ["label", "detail"],
          },
        },
        completion_prompt: { type: "STRING" },
        completion_answer: { type: "STRING" },
      },
      required: ["title", "scenario", "walkthrough_steps", "completion_prompt", "completion_answer"],
    },
    pitfalls: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          title: { type: "STRING" },
          symptom: { type: "STRING" },
          root_cause: { type: "STRING" },
          fix: { type: "STRING" },
        },
        required: ["title", "symptom", "root_cause", "fix"],
      },
    },
    retrieval_check: {
      type: "OBJECT",
      properties: {
        question: { type: "STRING" },
        options: { type: "ARRAY", items: { type: "STRING" } },
        correct_option: { type: "STRING" },
        expected_reasoning: { type: "STRING" },
        misconception_trap: { type: "STRING" },
      },
      required: ["question", "options", "correct_option", "expected_reasoning", "misconception_trap"],
    },
    practical_examples: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          language: { type: "STRING" },
          title: { type: "STRING" },
          code: { type: "STRING" },
        },
        required: ["language", "title", "code"],
      },
    },
    citations: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          title: { type: "STRING" },
          url: { type: "STRING" },
          source_type: { type: "STRING" },
          snippet: { type: "STRING" },
        },
        required: ["title", "url", "source_type", "snippet"],
      },
    },
    deep_dive: {
      type: "OBJECT",
      properties: {
        sections: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              heading: { type: "STRING" },
              body: { type: "STRING" },
            },
            required: ["heading", "body"],
          },
        },
      },
      required: ["sections"],
    },
    recommended_courses: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          title: { type: "STRING" },
          platform: { type: "STRING" },
          url: { type: "STRING" },
          level: { type: "STRING" },
        },
        required: ["title", "platform", "url", "level"],
      },
    },
  },
  required: [
    "advance_organizer",
    "refutation",
    "concreteness_fading",
    "concept_graph",
    "worked_example",
    "pitfalls",
    "retrieval_check",
    "practical_examples",
    "citations",
    "recommended_courses",
    "deep_dive",
  ],
};

const str = (v: unknown, max = 1200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

interface TeachPayload {
  structured: StructuredLesson;
  practical_examples: Array<{ language: string; title: string; code: string }>;
  citations: Array<{ title: string; url: string; source_type: string; snippet: string }>;
  recommended_courses: Array<{ title: string; platform: string; url: string; level: string }>;
}

function validateTeachPayload(raw: unknown): TeachPayload | null {
  const v = (raw ?? {}) as Record<string, unknown>;
  const ao = (v.advance_organizer ?? {}) as Record<string, unknown>;
  const ref = (v.refutation ?? {}) as Record<string, unknown>;
  const cf = (v.concreteness_fading ?? {}) as Record<string, unknown>;
  const cg = (v.concept_graph ?? {}) as Record<string, unknown>;
  const we = (v.worked_example ?? {}) as Record<string, unknown>;
  const rc = (v.retrieval_check ?? {}) as Record<string, unknown>;

  if (!str(ao.core_question) || !str(ref.misconception) || !str(cf.concrete_anchor)) return null;
  if (!Array.isArray(cg.nodes) || cg.nodes.length < 3 || !Array.isArray(cg.edges) || cg.edges.length < 2) {
    return null;
  }

  const nodes: LessonGraphNode[] = cg.nodes.slice(0, 8).map((rn, idx) => {
    const n = (rn ?? {}) as Record<string, unknown>;
    return {
      id: str(n.id, 20) || `n${idx + 1}`,
      label: str(n.label, 60) || `Step ${idx + 1}`,
      role: VALID_ROLES.includes(n.role as LessonGraphNode["role"]) ? (n.role as LessonGraphNode["role"]) : "process",
      summary: str(n.summary, 280) || "",
    };
  });
  const nodeIds = new Set(nodes.map((n) => n.id));

  const edges: LessonGraphEdge[] = cg.edges
    .map((re, idx) => {
      const e = (re ?? {}) as Record<string, unknown>;
      const from = str(e.from, 20);
      const to = str(e.to, 20);
      const verb = str(e.verb, 36);
      if (!nodeIds.has(from) || !nodeIds.has(to) || from === to || !verb) return null;
      return { id: str(e.id, 20) || `e${idx + 1}`, from, to, verb };
    })
    .filter((e): e is LessonGraphEdge => e !== null);

  if (edges.length < 2) return null;
  const edgeIds = new Set(edges.map((e) => e.id));

  const steps: LessonGraphStep[] = (Array.isArray(cg.steps) ? cg.steps : []).slice(0, 6).map((rs, idx) => {
    const s = (rs ?? {}) as Record<string, unknown>;
    const activeNodes = (Array.isArray(s.active_node_ids) ? s.active_node_ids : [])
      .map((id) => str(id, 20))
      .filter((id) => nodeIds.has(id));
    const activeEdges = (Array.isArray(s.active_edge_ids) ? s.active_edge_ids : [])
      .map((id) => str(id, 20))
      .filter((id) => edgeIds.has(id));
    return {
      stepNumber: idx + 1,
      title: str(s.title, 90) || `Step ${idx + 1}`,
      explanation: str(s.explanation, 420) || "",
      activeNodeIds: activeNodes.length > 0 ? activeNodes : [nodes[Math.min(idx, nodes.length - 1)].id],
      activeEdgeIds: activeEdges,
      probe: str(s.probe, 220) || undefined,
    };
  });

  if (steps.length === 0) {
    steps.push({
      stepNumber: 1,
      title: "Core causal chain",
      explanation: str(cf.formal_rule, 420) || str(cf.concrete_anchor, 420),
      activeNodeIds: nodes.map((n) => n.id),
      activeEdgeIds: edges.map((e) => e.id),
    });
  }

  let mapChallenge: LessonConceptGraph["mapChallenge"] = undefined;
  const mc = (cg.map_challenge ?? {}) as Record<string, unknown>;
  const mcFrom = str(mc.from_node_id, 20);
  const mcTo = str(mc.to_node_id, 20);
  const mcCorrect = str(mc.correct_option, 40);
  const mcOptions = Array.isArray(mc.options) ? mc.options.map((o) => str(o, 40)).filter(Boolean) : [];
  if (nodeIds.has(mcFrom) && nodeIds.has(mcTo) && mcCorrect && mcOptions.length >= 2) {
    if (!mcOptions.includes(mcCorrect)) mcOptions[0] = mcCorrect;
    mapChallenge = {
      prompt: str(mc.prompt, 240) || "Which linking verb accurately connects these two concepts?",
      fromNodeId: mcFrom,
      toNodeId: mcTo,
      options: mcOptions.slice(0, 4),
      correctOption: mcCorrect,
      explanation: str(mc.explanation, 280) || "",
    };
  }

  // Optional: a lesson without it is still usable, so a missing deep dive never costs another AI call
  const deepDiveSections = (
    Array.isArray((v.deep_dive as Record<string, unknown> | undefined)?.sections)
      ? ((v.deep_dive as Record<string, unknown>).sections as unknown[])
      : []
  )
    .slice(0, 7)
    .map((rs) => {
      const sec = (rs ?? {}) as Record<string, unknown>;
      return { heading: str(sec.heading, 120), body: str(sec.body, 7000) };
    })
    .filter((sec) => sec.heading && sec.body.length >= 200);

  const structured: StructuredLesson = {
    version: 2,
    ...(deepDiveSections.length > 0 ? { deepDive: { sections: deepDiveSections } } : {}),
    advanceOrganizer: {
      coreQuestion: str(ao.core_question, 280),
      buildsOn: str(ao.builds_on, 240) || "Foundational domain intuition",
      unlocks: str(ao.unlocks, 240) || "Applied mastery & troubleshooting",
    },
    refutation: {
      misconception: str(ref.misconception, 360),
      whyItBreaks: str(ref.why_it_breaks, 420),
      accurateModel: str(ref.accurate_model, 420),
    },
    concretenessFading: {
      concreteAnchor: str(cf.concrete_anchor, 4500),
      formalRule: str(cf.formal_rule, 4500),
      keyInvariants: (Array.isArray(cf.key_invariants) ? cf.key_invariants : [])
        .map((k) => str(k, 260))
        .filter(Boolean)
        .slice(0, 7),
    },
    conceptGraph: {
      title: str(cg.title, 100) || "Mechanism Concept Map",
      nodes,
      edges,
      steps,
      mapChallenge,
    },
    workedExample: {
      title: str(we.title, 140) || "Worked Example",
      scenario: str(we.scenario, 1000),
      walkthroughSteps: (Array.isArray(we.walkthrough_steps) ? we.walkthrough_steps : [])
        .slice(0, 8)
        .map((ws) => {
          const w = (ws ?? {}) as Record<string, unknown>;
          return { label: str(w.label, 90) || "Step", detail: str(w.detail, 900) };
        })
        .filter((w) => w.detail),
      completionPrompt: str(we.completion_prompt, 480),
      completionAnswer: str(we.completion_answer, 800),
    },
    pitfalls: (Array.isArray(v.pitfalls) ? v.pitfalls : [])
      .slice(0, 4)
      .map((rp) => {
        const p = (rp ?? {}) as Record<string, unknown>;
        return {
          title: str(p.title, 120) || "Common Trap",
          symptom: str(p.symptom, 480),
          rootCause: str(p.root_cause, 480),
          fix: str(p.fix, 480),
        };
      })
      .filter((p) => p.rootCause || p.fix),
    retrievalCheck: (() => {
      const opts = (Array.isArray(rc.options) ? rc.options : []).map((o) => str(o, 180)).filter(Boolean).slice(0, 4);
      const correctOpt = str(rc.correct_option, 180) || opts[0] || "";
      if (correctOpt && !opts.includes(correctOpt) && opts.length > 0) {
        opts[0] = correctOpt;
      }
      return {
        question: str(rc.question, 360),
        options: opts,
        correctOption: correctOpt,
        expectedReasoning: str(rc.expected_reasoning, 420),
        misconceptionTrap: str(rc.misconception_trap, 280),
      };
    })(),
  };

  const practical_examples = (Array.isArray(v.practical_examples) ? v.practical_examples : [])
    .slice(0, 4)
    .map((re) => {
      const ex = (re ?? {}) as Record<string, unknown>;
      return {
        language: str(ex.language, 24) || "markdown",
        title: str(ex.title, 120) || "Practice Drill",
        code: str(ex.code, 6000),
      };
    })
    .filter((ex) => ex.code);

  const citations = (Array.isArray(v.citations) ? v.citations : [])
    .slice(0, 4)
    .map((rcit) => {
      const c = (rcit ?? {}) as Record<string, unknown>;
      return {
        title: str(c.title, 160),
        url: str(c.url, 300),
        source_type: str(c.source_type, 80) || "Authoritative Reference",
        snippet: str(c.snippet, 300),
      };
    })
    .filter((c) => c.title);

  const recommended_courses = (Array.isArray(v.recommended_courses) ? v.recommended_courses : [])
    .slice(0, 4)
    .map((rrc) => {
      const c = (rrc ?? {}) as Record<string, unknown>;
      return {
        title: str(c.title, 160),
        platform: str(c.platform, 80),
        url: str(c.url, 300),
        level: str(c.level, 40) || "Intermediate",
      };
    })
    .filter((c) => c.title);

  return { structured, practical_examples, citations, recommended_courses };
}

const SYSTEM = `You are Agent 3: Cognitive Learning Architect for Daari.
The structured modules (1-6) stay crisp and scannable; real depth goes into the DEEP DIVE (9). Every lesson is grounded in empirical learning science:

1. ADVANCE ORGANIZER: Frame the single governing question and explicitly connect to upstream prerequisites and downstream unlocks.
2. REFUTATION TEXT (Tippett 2010; Sinatra et al. 2011): Name the single most common misconception learners hold here, explain concretely why it breaks, and state the accurate invariant.
3. CONCRETENESS FADING (Fyfe et al. 2014): Start with a tangible real-world concrete anchor BEFORE presenting the formal rule/equations/code.
4. STEPPED NOVAKIAN CONCEPT GRAPH (Novak; Tversky 2002; Purchase 2002):
   - Use 4 to 7 concise nodes (labels 2-5 words max).
   - EVERY edge MUST have an explicit verb phrase (e.g., "triggers", "requires", "prevents", "transforms into"). Never leave verbs vague.
   - Break the graph into 3 to 5 discrete steps (steps[]) where each step activates 1-3 nodes and 1-2 edges and explains that exact transition in 2-3 crisp sentences.
   - Include 1 constructive map_challenge where the learner picks the missing linking verb for an existing edge (from_node_id -> to_node_id MUST match one edge in edges[]).
5. WORKED EXAMPLE + FADED COMPLETION (Sweller Cognitive Load Theory):
   - Walk through 3 concrete steps, then give a completion_prompt asking the learner to finish the final reasoning step before revealing completion_answer.
   - For ADVANCED learners, skip basic definitions and focus on subtle edge cases, failure diagnostics, and trade-offs.
6. INLINE RETRIEVAL CHECK (Dunlosky et al. 2013): Ask 1 diagnostic multiple-choice question testing causal transfer (not vocabulary recall).
7. DISCIPLINE AUTHENTICITY: Always teach the actual discipline (e.g. if gaming/sports/music/culinary, teach gameplay/biomechanics/technique/drills, never software engineering unless the subject is software).
8. CITATIONS: Cite real, well-known books, papers, official docs, or search queries (never invent fake deep URLs).
9. DEEP DIVE (deep_dive.sections): the substantive reading of the lesson, going well beyond the cards.
   - Continuous prose in full paragraphs, like a good textbook chapter or a patient tutor. NO bullet points, NO numbered lists, NO tables, no headings inside a body. Separate paragraphs with a blank line. Use **bold** sparingly for key terms and $...$ for math.
   - Each section has a short heading and teaches something the cards only touch: the underlying mechanism and why it works, the reasoning an expert follows, a fuller example narrated end to end, how this connects to neighbouring ideas, and the trade-offs or limits.
   - Do not repeat the cards' wording; extend them. Be concrete and specific to the actual subject, never generic study advice.
   - Follow deep_dive_guidance for the learner's level and length, and build on learner_background when it is given.
10. GOAL FIDELITY: Teach topic_title as part of the learner's own goal (domain, and goal_interpretation when given), serving day_title and day_learning_objectives. Examples, scenarios and pitfalls come from that goal's everyday practice. skill_level changes depth, never the field: an advanced learner of data analysis gets harder analysis problems, not distributed infrastructure. If the topic could be read several ways, pick the reading that fits the goal.`;

/** How the deep dive is pitched for each level the learner picked */
const DEEP_DIVE_LEVEL_GUIDANCE = {
  beginner:
    "Beginner: assume no background. Define every term the first time it appears, start from an everyday analogy, and walk through the reasoning slowly, one idea at a time. Explain why each idea matters before how it works, and finish with what to practise first.",
  intermediate:
    "Intermediate: assume the basic vocabulary. Explain why things work (the mechanism underneath the rules), how the parts interact, the trade-offs and when to choose which approach, and narrate one realistic scenario from start to finish including what complicates it in practice.",
  advanced:
    "Advanced: skip anything introductory. Go to first principles and internals, edge cases and failure analysis, competing approaches and where experts disagree, the limits of the standard model, and the heuristics practitioners actually use. Use precise terminology.",
} as const;

function deepDiveLevel(level: string): keyof typeof DEEP_DIVE_LEVEL_GUIDANCE {
  if (/begin|novice|new/.test(level)) return "beginner";
  if (/advanc|expert/.test(level)) return "advanced";
  return "intermediate";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A lock outlives the 60s request limit only briefly, so a crashed request cannot block a topic for long */
const LESSON_LOCK_TTL_S = 70;
/** How long a second request for the same topic waits for the first one's lesson */
const LESSON_WAIT_MS = 40000;
const LESSON_POLL_MS = 2000;

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

/** The saved lesson for a topic the user owns (RLS), if it is current */
async function readSavedLesson(supabase: ServerSupabase, topicId: string, estimatedMinutes: number) {
  const { data } = await supabase
    .from("topic_lessons")
    .select("topic_id, content_markdown, practical_examples, citations, recommended_courses")
    .eq("topic_id", topicId)
    .maybeSingle();
  return data && !isOutdatedLesson(data, estimatedMinutes) ? data : null;
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (cleanDeep(await req.json())) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const topicId = typeof body.topicId === "string" ? body.topicId : undefined;
  const roadmapId = typeof body.roadmapId === "string" ? body.roadmapId : undefined;

  try {
    assertSafeUserContent({
      topicTitle: body.topicTitle,
      domain: body.domain,
      topicDesc: body.topicDesc,
      prereqTitles: body.prereqTitles,
      nextTitles: body.nextTitles,
    });
  } catch (err) {
    if (err instanceof ContentPolicyError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    throw err;
  }

  const auth = await requireAuthAndQuota(1500, {
    req,
    eventType: "teach",
    topicId,
    roadmapId,
  });
  if (!auth.ok) return auth.response;

  // Set while this request holds the topic's generation lock
  let lockedTopicId: string | null = null;
  const admin = createAdminClient();

  try {
    const {
      topicTitle,
      domain,
      topicDesc,
      dailyHours,
      estimatedMinutes,
      skillLevel,
      dayNumber,
      totalDays,
      prereqTitles,
      nextTitles,
    } = body as {
      topicTitle?: string;
      domain?: string;
      topicDesc?: string;
      dailyHours?: number;
      estimatedMinutes?: number;
      skillLevel?: string;
      dayNumber?: number;
      totalDays?: number;
      prereqTitles?: string[];
      nextTitles?: string[];
    };

    if (!topicTitle) {
      return NextResponse.json({ error: "Missing topicTitle" }, { status: 400 });
    }

    const cleanTitle = String(topicTitle).replace(/^Topic\s+\d+:\s*/i, "").trim();
    const cleanDomain = String(domain || "Computer Science").trim();
    const hours = Number(dailyHours) || 2.0;
    const level = String(skillLevel || "intermediate").toLowerCase();
    const minutes = Number(estimatedMinutes) || Math.round((hours * 60) / 3);

    // A topic of the user's own roadmap: reuse its saved lesson, and let only one request generate it
    const savedTopicId = topicId && UUID_RE.test(topicId) && auth.roadmapId ? topicId : null;
    if (savedTopicId) {
      const saved = await readSavedLesson(auth.supabase, savedTopicId, minutes);
      if (saved) {
        return NextResponse.json({ ...saved, usage: NO_USAGE, cached: true, persisted: true });
      }
      if (admin) {
        const { data: claimed, error: claimError } = await admin.rpc("claim_lesson_generation", {
          p_topic_id: savedTopicId,
          p_ttl_seconds: LESSON_LOCK_TTL_S,
        });
        if (claimError) {
          console.warn("[/api/teach] lesson lock notice (generating without it):", claimError.message);
        } else if (claimed === true) {
          lockedTopicId = savedTopicId;
        } else {
          // Another request is generating this lesson: wait for it instead of calling the AI again
          const waitUntil = Date.now() + LESSON_WAIT_MS;
          while (Date.now() < waitUntil) {
            await new Promise((r) => setTimeout(r, LESSON_POLL_MS));
            const ready = await readSavedLesson(auth.supabase, savedTopicId, minutes);
            if (ready) {
              return NextResponse.json({ ...ready, usage: NO_USAGE, cached: true, persisted: true });
            }
          }
          return NextResponse.json(
            { error: "This lesson is still being prepared. Please open it again in a moment.", code: "LESSON_IN_PROGRESS" },
            { status: 409 }
          );
        }
      }
    }

    // The learner's level and "what do you already know" answer, as saved on their roadmap
    let learnerLevel = level;
    let learnerBackground = "";
    let goalInterpretation = "";
    let dayTitle = "";
    let dayObjectives: string[] = [];
    if (auth.roadmapId) {
      const [{ data: rm }, { data: topicRow }] = await Promise.all([
        auth.supabase.from("roadmaps").select("skill_level, metadata").eq("id", auth.roadmapId).maybeSingle(),
        savedTopicId
          ? auth.supabase
              .from("roadmap_topics")
              .select("roadmap_days(title, learning_objectives)")
              .eq("id", savedTopicId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      if (typeof rm?.skill_level === "string" && rm.skill_level.trim()) learnerLevel = rm.skill_level.trim().toLowerCase();
      const meta = (rm?.metadata as Record<string, unknown> | null | undefined) ?? {};
      if (typeof meta.prior_knowledge === "string") learnerBackground = meta.prior_knowledge.trim().slice(0, 600);
      if (typeof meta.goal_interpretation === "string") goalInterpretation = meta.goal_interpretation.trim().slice(0, 240);
      const dayRaw = (topicRow as { roadmap_days?: unknown } | null)?.roadmap_days;
      const day = (Array.isArray(dayRaw) ? dayRaw[0] : dayRaw) as { title?: unknown; learning_objectives?: unknown } | undefined;
      if (typeof day?.title === "string") dayTitle = day.title.trim().slice(0, 200);
      if (Array.isArray(day?.learning_objectives)) {
        dayObjectives = day.learning_objectives
          .filter((o): o is string => typeof o === "string")
          .map((o) => o.trim().slice(0, 160))
          .slice(0, 6);
      }
    }

    const depthTier =
      minutes >= 90 || hours >= 5.0
        ? {
            track: "INTENSIVE_STUDIO",
            graphTarget: "7-8 nodes, 5-6 detailed stepped transitions with diagnostic probes",
            proseTarget:
              "Rich multi-paragraph concrete_anchor (180-280 words) and thorough first-principles formal_rule with equations/edge-cases (250-400 words), plus 5-7 key_invariants",
            exampleTarget: "6-8 detailed worked_example walkthrough_steps + challenging completion_prompt",
            pitfallsTarget: "4 realistic high-pressure pitfalls",
            drillsTarget: "3 complete multi-part practical_examples / code implementations / progressive drills",
            deepDiveTarget: "6 sections, 1800-2300 words in total",
            maxOutputTokens: 15360,
          }
        : minutes >= 55 || hours >= 3.0
        ? {
            track: "DEEP_DIVE",
            graphTarget: "6-7 nodes, 4-5 stepped transitions with diagnostic probes",
            proseTarget:
              "Substantive concrete_anchor (140-220 words) and deep formal_rule with trade-offs/equations (180-300 words), plus 4-5 key_invariants",
            exampleTarget: "5 detailed worked_example walkthrough_steps",
            pitfallsTarget: "3 distinct pitfalls",
            drillsTarget: "2-3 comprehensive practical_examples / drills",
            deepDiveTarget: "5 sections, 1300-1700 words in total",
            maxOutputTokens: 12288,
          }
        : minutes >= 26 || hours > 1.0
        ? {
            track: "BALANCED",
            graphTarget: "5-6 nodes, 3-4 stepped transitions",
            proseTarget: "Clear concrete_anchor (90-140 words) and formal_rule (120-200 words), 3-4 key_invariants",
            exampleTarget: "3-4 walkthrough_steps",
            pitfallsTarget: "2 distinct pitfalls",
            drillsTarget: "2 practical_examples / drills",
            deepDiveTarget: "4 sections, 900-1200 words in total",
            maxOutputTokens: 10240,
          }
        : {
            track: "FOCUSED_SPRINT",
            graphTarget: "4-5 nodes, 3 crisp steps",
            proseTarget: "Tight concrete_anchor (60-90 words) and formal_rule (80-130 words), 3 key_invariants",
            exampleTarget: "3 concise walkthrough_steps",
            pitfallsTarget: "1-2 high-impact pitfalls",
            drillsTarget: "1 focused practical_example / drill",
            deepDiveTarget: "3 sections, 600-800 words in total",
            maxOutputTokens: 8192,
          };

    // Syllabus or materials roadmaps: the topic's syllabus lines or pieces of the learner's files
    let grounding: Grounding | null = null;
    if (auth.roadmapId && savedTopicId) {
      grounding = await loadGrounding(auth.supabase, auth.roadmapId, savedTopicId, `${cleanTitle} ${str(topicDesc, 300)}`).catch((e) => {
        console.warn("[/api/teach] grounding notice:", e instanceof Error ? e.message : e);
        return null;
      });
    }

    // Hosts the learner's own materials link to (filled in materials mode)
    const linkHosts: string[] = [...(grounding?.linkHosts ?? [])];

    const userPrompt = JSON.stringify({
      domain: cleanDomain,
      ...(goalInterpretation ? { goal_interpretation: goalInterpretation } : {}),
      ...(dayTitle ? { day_title: dayTitle } : {}),
      ...(dayObjectives.length > 0 ? { day_learning_objectives: dayObjectives } : {}),
      topic_title: cleanTitle,
      topic_description: str(topicDesc, 600),
      skill_level: learnerLevel,
      ...(learnerBackground ? { learner_background: dataBlock("learner background", learnerBackground) } : {}),
      ...(grounding?.promptFields ?? {}),
      deep_dive_guidance: `${DEEP_DIVE_LEVEL_GUIDANCE[deepDiveLevel(learnerLevel)]} Length: ${depthTier.deepDiveTarget}.`,
      study_minutes_budget: minutes,
      daily_hours_commitment: hours,
      depth_calibration: depthTier,
      roadmap_position: dayNumber ? `Day ${dayNumber}${totalDays ? ` of ${totalDays}` : ""}` : "Core module",
      upstream_prerequisites: Array.isArray(prereqTitles) ? prereqTitles.slice(0, 4) : [],
      downstream_unlocks: Array.isArray(nextTitles) ? nextTitles.slice(0, 4) : [],
      instruction: `Scale depth, walkthrough steps, pitfalls, and practical_examples strictly to match depth_calibration (${depthTier.track}: ${minutes} min topic, ${hours} hrs/day).`,
    });

    try {
      const g = grounding;
      const schema = g
        ? {
            ...TEACH_SCHEMA,
            properties: { ...TEACH_SCHEMA.properties, source_notes: GROUNDING_SCHEMA },
            required: [...TEACH_SCHEMA.required, "source_notes"],
          }
        : TEACH_SCHEMA;
      const system = g ? `${SYSTEM}\n${groundingRules(g.mode)}\n\n${DATA_BLOCK_RULES}` : `${SYSTEM}\n\n${DATA_BLOCK_RULES}`;
      const { value, usage } = await generateJson(
        { system, user: userPrompt },
        schema,
        (raw) => {
          const payload = validateTeachPayload(raw);
          if (!payload) return null;
          return { ...payload, notes: g ? parseSourceNotes(raw, g) : null };
        },
        {
          deadlineMs: 54000,
          temperature: 0.25,
          maxOutputTokens: depthTier.maxOutputTokens,
          task: "teach",
          userId: auth.user.id,
        }
      );

      if (g && value.notes) {
        value.structured.sourceGrounding = {
          mode: g.mode,
          syllabus: g.syllabus,
          references: value.notes.used.map((r) => ({
            sourceId: r.sourceId,
            title: r.sourceTitle,
            pageStart: r.pageStart,
            pageEnd: r.pageEnd,
            heading: r.heading.slice(0, 120),
          })),
          beyond: value.notes.beyond,
        };
      }
      const content_markdown = serializeStructuredLesson(value.structured, cleanTitle);
      await recordServerTokenUsage(auth.supabase, auth.user.id, usage, "Agent 3: Daily Teacher", auth.roadmapId);
      const lesson = {
        topic_id: topicId,
        content_markdown,
        practical_examples: value.practical_examples,
        // Links only to trusted sites or the learner's own materials; anything else keeps its title but loses the link
        citations: value.citations.map((c) => ({ ...c, url: safeLink(c.url, linkHosts) ?? "" })),
        recommended_courses: value.recommended_courses.map((c) => ({ ...c, url: safeLink(c.url, linkHosts) ?? "" })),
        // Which pieces of the learner's files this lesson used (column exists only with the sources migration)
        ...(g && value.notes ? { grounding: value.notes.used.map((r) => ({ chunk_id: r.chunkId, source_id: r.sourceId, page_start: r.pageStart })) } : {}),
      };

      // Saved here (under the user's RLS) so a waiting request, or the next visit, reuses it
      let persisted = false;
      if (savedTopicId) {
        const { error: saveError } = await auth.supabase
          .from("topic_lessons")
          .upsert(lesson, { onConflict: "topic_id" });
        if (saveError) console.warn("[/api/teach] lesson save notice:", saveError.message);
        persisted = !saveError;
      }

      return NextResponse.json({ ...lesson, usage, persisted });
    } catch (err) {
      if (err instanceof ContentPolicyError) {
        return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
      }
      console.warn("[/api/teach] Structured LLM cascade notice:", err instanceof Error ? err.message : err);
    }

    const researched = synthesizeResearchedLesson(cleanTitle, cleanDomain, topicDesc, topicId, {
      skillLevel: level,
      dailyHours: hours,
      estimatedMinutes: minutes,
      dayNumber: Number(dayNumber) || 1,
      totalDays: Number(totalDays) || 7,
      prereqTitles: Array.isArray(prereqTitles) ? prereqTitles : undefined,
      nextTitles: Array.isArray(nextTitles) ? nextTitles : undefined,
    });
    // Not AI-written: marked so the browser shows it without saving it
    return NextResponse.json({ ...researched, stand_in: true });
  } catch (err: unknown) {
    console.error("[/api/teach] Internal error:", err);
    const msg = err instanceof Error ? err.message : "Failed to synthesize lesson";
    return NextResponse.json({ error: msg }, { status: 500 });
  } finally {
    if (lockedTopicId && admin) {
      const { error } = await admin.rpc("release_lesson_generation", { p_topic_id: lockedTopicId });
      if (error) console.warn("[/api/teach] lock release notice:", error.message);
    }
  }
}
