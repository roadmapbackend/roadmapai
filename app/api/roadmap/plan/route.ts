import { NextRequest, NextResponse } from "next/server";
import { cleanDeep, dataBlock, DATA_BLOCK_RULES } from "@/lib/security/content-clean";
import { generateJson } from "@/lib/gemini";
import { requireAuthAndQuota, recordServerTokenUsage } from "@/lib/server-auth";
import { assertSafeUserContent, ContentPolicyError } from "@/lib/security/safety";
import { NO_USAGE, addUsage, type TokenUsage } from "@/lib/usage";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSourceMode, type SourceMode } from "@/lib/sources/limits";
import { isSourcesError, loadRoadmapSources, type RoadmapSources } from "@/lib/sources/server";
import {
  allocateToWindows,
  assignMissing,
  cleanRefs,
  fallbackPlanFromItems,
  missingRefs,
  modeRules,
  windowItemsBlock,
  type PlanItem,
} from "@/lib/sources/planning";
import {
  sanitizeConceptGraph,
  type ConceptNodeType,
  type ConceptRelation,
  type RoadmapConceptEdge,
  type RoadmapConceptMeta,
} from "@/lib/curriculum-graph";

export const maxDuration = 60;

/** All planning must finish inside the 60s request limit, with room to respond */
const PLAN_BUDGET_MS = 54000;

interface PlannedTopic {
  topic_number: number;
  topic_key: string;
  title: string;
  description: string;
  estimated_minutes: number;
  concept_type: ConceptNodeType;
  key_takeaway: string;
  /** Syllabus lines or material pieces this topic teaches (prompt refs, then database ids) */
  refs?: string[];
  syllabus_item_ids?: string[];
  source_chunk_ids?: string[];
}

interface PlannedDay {
  day_number: number;
  title: string;
  description: string;
  learning_objectives: string[];
  topics: PlannedTopic[];
}

interface PlannedEdge {
  from_topic_key: string;
  to_topic_key: string;
  relation: ConceptRelation;
  rationale: string;
}

interface PlanResponse {
  goal_interpretation: string;
  days: PlannedDay[];
  edges: PlannedEdge[];
  spaced_checkpoints: number[];
}

const VALID_TYPES: ConceptNodeType[] = ["mental_model", "mechanic", "pitfall", "synthesis", "retrieval"];
const VALID_RELATIONS: ConceptRelation[] = ["prerequisite_for", "builds_on", "contrasts_with", "synthesizes"];

const PLAN_SCHEMA = {
  type: "OBJECT",
  properties: {
    goal_interpretation: { type: "STRING" },
    days: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          day_number: { type: "INTEGER" },
          title: { type: "STRING" },
          description: { type: "STRING" },
          learning_objectives: { type: "ARRAY", items: { type: "STRING" } },
          topics: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                topic_number: { type: "INTEGER" },
                topic_key: { type: "STRING" },
                title: { type: "STRING" },
                description: { type: "STRING" },
                estimated_minutes: { type: "INTEGER" },
                concept_type: { type: "STRING", enum: VALID_TYPES },
                key_takeaway: { type: "STRING" },
              },
              required: [
                "topic_number",
                "topic_key",
                "title",
                "description",
                "estimated_minutes",
                "concept_type",
                "key_takeaway",
              ],
            },
          },
        },
        required: ["day_number", "title", "description", "learning_objectives", "topics"],
      },
    },
    edges: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          from_topic_key: { type: "STRING" },
          to_topic_key: { type: "STRING" },
          relation: { type: "STRING", enum: VALID_RELATIONS },
          rationale: { type: "STRING" },
        },
        required: ["from_topic_key", "to_topic_key", "relation", "rationale"],
      },
    },
    spaced_checkpoints: {
      type: "ARRAY",
      items: { type: "INTEGER" },
    },
  },
  required: ["goal_interpretation", "days", "edges", "spaced_checkpoints"],
};

/** The plan schema, with a refs list on every topic when planning from a syllabus or materials */
function planSchema(withRefs: boolean): object {
  if (!withRefs) return PLAN_SCHEMA;
  const schema = JSON.parse(JSON.stringify(PLAN_SCHEMA));
  const topic = schema.properties.days.items.properties.topics.items;
  topic.properties.refs = { type: "ARRAY", items: { type: "STRING" } };
  topic.required.push("refs");
  return schema;
}

const cleanStr = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function recommendedTopicsPerDay(dailyHours: number): { min: number; max: number } {
  if (dailyHours <= 1.0) return { min: 2, max: 2 };
  if (dailyHours <= 2.5) return { min: 3, max: 3 };
  if (dailyHours <= 4.5) return { min: 4, max: 4 };
  if (dailyHours <= 8.0) return { min: 4, max: 5 };
  return { min: 5, max: 6 };
}

function validatePlanChunk(
  raw: unknown,
  startDay: number,
  endDay: number,
  dailyHours: number,
  existingKeys: Set<string>,
  refs: { allowed: Set<string>; max: number } | null = null
): PlanResponse | null {
  const v = (raw ?? {}) as Record<string, unknown>;
  const expectedCount = endDay - startDay + 1;
  if (!Array.isArray(v.days) || v.days.length < expectedCount) return null;

  const totalMinutes = Math.max(30, Math.round(dailyHours * 60));
  const { max: maxTopics } = recommendedTopicsPerDay(dailyHours);
  const days: PlannedDay[] = [];
  const validKeys = new Set<string>(existingKeys);

  for (let i = 0; i < expectedCount; i++) {
    const d = (v.days[i] ?? {}) as Record<string, unknown>;
    const dayNum = startDay + i;
    const rawTopics = Array.isArray(d.topics) ? d.topics : [];
    if (rawTopics.length === 0) return null;

    const slicedTopics = rawTopics.slice(0, Math.max(maxTopics, 6));
    const topics: PlannedTopic[] = slicedTopics.map((rt, tIdx) => {
      const t = (rt ?? {}) as Record<string, unknown>;
      const topicKey = `d${dayNum}-t${tIdx + 1}`;
      validKeys.add(topicKey);

      const est = Math.max(
        10,
        Math.min(240, Math.round(Number(t.estimated_minutes) || totalMinutes / slicedTopics.length))
      );
      const cType = VALID_TYPES.includes(t.concept_type as ConceptNodeType)
        ? (t.concept_type as ConceptNodeType)
        : tIdx === 0
        ? "mental_model"
        : "mechanic";

      return {
        topic_number: tIdx + 1,
        topic_key: topicKey,
        title: cleanStr(t.title, 140) || `Topic ${tIdx + 1}`,
        description: cleanStr(t.description, 400) || "Focused conceptual and practical progression.",
        estimated_minutes: est,
        concept_type: cType,
        key_takeaway: cleanStr(t.key_takeaway, 220) || cleanStr(t.description, 160),
        ...(refs ? { refs: cleanRefs(t.refs, refs.allowed, refs.max) } : {}),
      };
    });

    const objectives = Array.isArray(d.learning_objectives)
      ? d.learning_objectives.map((o) => cleanStr(o, 180)).filter(Boolean).slice(0, 4)
      : [];

    days.push({
      day_number: dayNum,
      title: cleanStr(d.title, 160) || `Day ${dayNum}`,
      description: cleanStr(d.description, 450) || "",
      learning_objectives: objectives.length > 0 ? objectives : topics.map((t) => t.title),
      topics,
    });
  }

  const rawEdges = Array.isArray(v.edges) ? v.edges : [];
  const edges: PlannedEdge[] = rawEdges
    .map((re) => {
      const e = (re ?? {}) as Record<string, unknown>;
      const fromKey = cleanStr(e.from_topic_key, 24);
      const toKey = cleanStr(e.to_topic_key, 24);
      if (!validKeys.has(fromKey) || !validKeys.has(toKey) || fromKey === toKey) return null;
      const relation = VALID_RELATIONS.includes(e.relation as ConceptRelation)
        ? (e.relation as ConceptRelation)
        : "prerequisite_for";
      return {
        from_topic_key: fromKey,
        to_topic_key: toKey,
        relation,
        rationale: cleanStr(e.rationale, 160) || "Builds core foundation needed next.",
      };
    })
    .filter((e): e is PlannedEdge => e !== null);

  const checkpoints = Array.isArray(v.spaced_checkpoints)
    ? v.spaced_checkpoints.map((n) => Math.round(Number(n))).filter((n) => n >= startDay && n <= endDay)
    : [];

  return { goal_interpretation: cleanStr(v.goal_interpretation, 240), days, edges, spaced_checkpoints: checkpoints };
}

const SYSTEM = `You are Agent 1+2 (Curriculum DAG Architect) for Daari.
You design rigorous, non-linear learning roadmaps structured as a Directed Acyclic Graph (DAG) of concepts distributed cleanly across the full timeline, grounded in cognitive science:
0. GOAL FIDELITY (overrides everything below):
   - The roadmap teaches the learner's subject exactly as they stated it. Every day and every topic must directly serve that subject; never drift into neighbouring fields.
   - If the subject is broad or ambiguous, choose its most common everyday meaning (for "data": working with and analysing data, not distributed infrastructure), using prior_knowledge_and_goals to disambiguate when present.
   - skill_level changes DEPTH within the subject, never WHICH field is taught. "advanced" means harder questions, subtler techniques and expert judgment inside the same subject, not a switch to systems, infrastructure or research topics.
   - State your reading in goal_interpretation: one plain sentence starting "Learning to", naming the subject and what the learner will be able to do. When goal_interpretation is supplied in the input, keep it word for word and stay consistent with it.
1. FULL-TIMELINE PACING & ZERO REPETITION:
   - Distribute concepts evenly across ALL days 1..total_days without cramming or repeating earlier topics.
   - When planning a day window (start_day..end_day) of a longer roadmap, evolve the curriculum arc smoothly across phases (Foundations -> Core Mechanics -> Applied Workflows -> Edge Cases & Optimization -> Capstone Synthesis), continuing directly from prior_topics_summary.
   - Use exact deterministic topic keys matching the day number: "d<day_number>-t1", "d<day_number>-t2", etc.
2. MEANINGFUL LEARNING & PREREQUISITE DAG:
   - Connect concepts with typed edges:
     * "prerequisite_for": Concept A is strictly required to understand Concept B.
     * "builds_on": Concept B extends or deepens Concept A.
     * "contrasts_with": Concept A and B are frequently confused or represent key trade-offs.
     * "synthesizes": A spaced synthesis/retrieval node combining 2+ earlier concepts from prior days.
   - Include a crisp 4-10 word rationale on every edge explaining WHY the dependency exists.
3. SPACING & INTERLEAVING (Cepeda et al., Rohrer):
   - When total_days >= 4, schedule at least one "retrieval" or "synthesis" topic every 3-4 days (and record those day_numbers in spaced_checkpoints).
   - Those synthesis/retrieval topics MUST link back via "synthesizes" or "contrasts_with" edges to 2+ topics from earlier days (including prior_topics_summary keys when in a later chunk).
4. DAILY HOURS CALIBRATION:
   - Match target_topics_per_day strictly so each topic stays focused (30-90m) and the sum of estimated_minutes per day equals daily_minutes_budget.
   - More daily hours MUST mean more topics and deeper applied/synthesis coverage per day, never padded boilerplate.
   - Start each day with intuitive "mental_model", progress to "mechanic", then "pitfall" or "synthesis".
5. PRIOR KNOWLEDGE ADAPTATION:
   - If prior_knowledge is provided, skip or condense basics the learner already knows and calibrate difficulty to their exact starting point.`;

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = cleanDeep(await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const domain = cleanStr(body.domain, 220);
  const totalDays = Math.max(1, Math.min(90, Math.round(Number(body.totalDays) || 7)));
  const dailyHours = Math.max(0.5, Math.min(12, Number(body.dailyHours) || 2));
  const skillLevel = cleanStr(body.skillLevel, 40) || "intermediate";
  const priorKnowledge = cleanStr(body.priorKnowledge, 600);
  const orderId = typeof body.orderId === "string" ? body.orderId.trim() : null;
  const sourceMode: SourceMode = isSourceMode(body.sourceMode) ? body.sourceMode : "general";

  if (!domain) {
    return NextResponse.json({ error: "Subject is required." }, { status: 400 });
  }

  try {
    assertSafeUserContent({ domain, priorKnowledge });
  } catch (err) {
    if (err instanceof ContentPolicyError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    throw err;
  }

  const auth = await requireAuthAndQuota(totalDays * 800, {
    req,
    eventType: "roadmap_plan",
    orderId,
    totalDays,
  });
  if (!auth.ok) return auth.response;

  // Syllabus or materials: check the files and build the planner's items before spending anything
  let sources: RoadmapSources | null = null;
  if (sourceMode !== "general") {
    const admin = createAdminClient();
    if (!admin) return NextResponse.json({ error: "File-based roadmaps are not available right now." }, { status: 503 });
    const loaded = await loadRoadmapSources(admin, auth.user.id, sourceMode, body.sourceIds, auth.entitlement?.tier ?? "free_trial");
    if (isSourcesError(loaded)) return NextResponse.json({ error: loaded.error, code: loaded.code }, { status: loaded.status });
    sources = loaded;
  }

  const topicRange = recommendedTopicsPerDay(dailyHours);
  const chunkSize = totalDays > 30 ? 15 : 10;
  const planStarted = Date.now();
  const windows: { start: number; end: number }[] = [];
  for (let d = 1; d <= totalDays; d += chunkSize) windows.push({ start: d, end: Math.min(totalDays, d + chunkSize - 1) });
  const windowItems: PlanItem[][] = sources ? allocateToWindows(sources.items, windows) : windows.map(() => []);
  const maxRefs = sources?.mode === "syllabus" ? 4 : 6;
  const systemPrompt = sources ? `${SYSTEM}\n\n${modeRules(sources.mode)}\n\n${DATA_BLOCK_RULES}` : `${SYSTEM}\n\n${DATA_BLOCK_RULES}`;

  const allDays: PlannedDay[] = [];
  const allEdges: PlannedEdge[] = [];
  const allCheckpoints: number[] = [];
  const knownKeys = new Set<string>();
  let totalUsage: TokenUsage = NO_USAGE;
  let goalInterpretation = "";

  try {
    for (let w = 0; w < windows.length; w++) {
      const { start: startDay, end: endDay } = windows[w];
      const count = endDay - startDay + 1;
      const items = windowItems[w];
      const refSpec = sources ? { allowed: new Set(items.map((i) => i.ref)), max: maxRefs } : null;
      const priorSummary = allDays
        .slice(-12)
        .map((d) => ({
          day: d.day_number,
          topics: d.topics.map((t) => ({ key: t.topic_key, title: t.title })),
        }));

      const userPrompt = JSON.stringify({
        subject: domain,
        total_days: totalDays,
        generate_days_from: startDay,
        generate_days_to: endDay,
        exact_day_count_required: count,
        daily_hours: dailyHours,
        daily_minutes_budget: Math.round(dailyHours * 60),
        target_topics_per_day:
          topicRange.min === topicRange.max ? topicRange.min : `${topicRange.min} to ${topicRange.max}`,
        skill_level: skillLevel,
        ...(priorKnowledge ? { prior_knowledge_and_goals: dataBlock("learner background", priorKnowledge) } : {}),
        ...(goalInterpretation ? { goal_interpretation: goalInterpretation } : {}),
        ...(priorSummary.length > 0 ? { prior_topics_summary: priorSummary } : {}),
        ...(sources ? { [sources.mode === "syllabus" ? "syllabus_for_these_days" : "materials_for_these_days"]: windowItemsBlock(sources.mode, items) } : {}),
        instructions:
          `Generate EXACTLY ${count} days covering Day ${startDay} through Day ${endDay} of this ${totalDays}-day roadmap for "${domain}". Ensure each day has ${topicRange.min}-${topicRange.max} topics whose estimated_minutes sum to ~${Math.round(dailyHours * 60)} minutes, with typed cross-day DAG edges.` +
          (sources ? ` Every listed ${sources.mode === "syllabus" ? "syllabus line" : "piece"} must appear in some topic's refs.` : ""),
      });

      const budgetLeft = PLAN_BUDGET_MS - (Date.now() - planStarted);
      if (budgetLeft < 8000) throw new Error("Planning ran out of time before the last days");

      const schema = planSchema(Boolean(sources));
      const first = await generateJson(
        { system: systemPrompt, user: userPrompt },
        schema,
        (raw) => validatePlanChunk(raw, startDay, endDay, dailyHours, knownKeys, refSpec),
        {
          deadlineMs: Math.min(count > 8 ? 35000 : 25000, budgetLeft),
          temperature: 0.35,
          maxOutputTokens: count > 7 || topicRange.max >= 4 ? 8192 : 4096,
          task: "roadmap_plan",
          userId: auth.user.id,
        }
      );
      let value = first.value;
      totalUsage = addUsage(totalUsage, first.usage);

      if (sources) {
        // Coverage: every syllabus line (or piece) offered for these days must be taught
        const required = items.filter((i) => i.required).length;
        let topics = value.days.flatMap((d) => d.topics).map((t) => ({ title: t.title, description: t.description, refs: t.refs ?? [] }));
        let missing = missingRefs(topics, items);
        const retryLeft = PLAN_BUDGET_MS - (Date.now() - planStarted);
        if (missing.length > Math.max(2, required * 0.2) && retryLeft > 20000) {
          const missingLines = items.filter((i) => missing.includes(i.ref)).map((i) => i.line).join("\n");
          try {
            const retry = await generateJson(
              {
                system: systemPrompt,
                user: `${userPrompt}\n\nYour previous plan for these days left out these lines; plan the days again so every one of them is in some topic's refs:\n${dataBlock("missed lines", missingLines)}`,
              },
              schema,
              (raw) => validatePlanChunk(raw, startDay, endDay, dailyHours, knownKeys, refSpec),
              { deadlineMs: Math.min(30000, retryLeft - 5000), temperature: 0.2, maxOutputTokens: 8192, task: "roadmap_plan", userId: auth.user.id }
            );
            totalUsage = addUsage(totalUsage, retry.usage);
            const retryTopics = retry.value.days.flatMap((d) => d.topics).map((t) => ({ title: t.title, description: t.description, refs: t.refs ?? [] }));
            const retryMissing = missingRefs(retryTopics, items);
            if (retryMissing.length < missing.length) {
              value = retry.value;
              topics = retryTopics;
              missing = retryMissing;
            }
          } catch (retryErr) {
            console.warn("[/api/roadmap/plan] coverage retry failed:", retryErr instanceof Error ? retryErr.message : retryErr);
          }
        }
        // Whatever is still missing goes to the best-matching topic (the same objects as in value.days)
        const flat = value.days.flatMap((d) => d.topics);
        flat.forEach((t, i) => (t.refs = topics[i]?.refs ?? t.refs ?? []));
        assignMissing(flat as Array<PlannedTopic & { refs: string[] }>, items, missing);
      }

      if (!goalInterpretation) goalInterpretation = value.goal_interpretation;
      value.days.forEach((d) => {
        allDays.push(d);
        d.topics.forEach((t) => knownKeys.add(t.topic_key));
      });
      allEdges.push(...value.edges);
      allCheckpoints.push(...value.spaced_checkpoints);
    }

    if (sources) attachSourceIds(allDays, sources);

    const nodeOrder: string[] = [];
    const nodeMeta: Record<string, RoadmapConceptMeta> = {};
    for (const day of allDays) {
      for (const topic of day.topics) {
        nodeOrder.push(topic.topic_key);
        nodeMeta[topic.topic_key] = {
          topicKey: topic.topic_key,
          conceptType: topic.concept_type,
          keyTakeaway: topic.key_takeaway,
        };
      }
    }

    const rawEdges: RoadmapConceptEdge[] = allEdges.map((e, idx) => ({
      id: `edge-${idx + 1}`,
      fromId: e.from_topic_key,
      toId: e.to_topic_key,
      relation: e.relation,
      rationale: e.rationale,
    }));

    const conceptGraph = sanitizeConceptGraph(nodeOrder, rawEdges, nodeMeta, allCheckpoints);

    await recordServerTokenUsage(auth.supabase, auth.user.id, totalUsage, "Agent 1+2: Curriculum DAG Planner");

    return NextResponse.json({
      days: allDays,
      goalInterpretation,
      conceptGraph,
      usage: totalUsage,
      entitlement: auth.entitlement ?? null,
      sourceMode,
      source: "ai_dag",
    });
  } catch (err) {
    if (err instanceof ContentPolicyError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    console.warn("[/api/roadmap/plan] AI DAG fallback notice:", err instanceof Error ? err.message : err);
    if (sources) {
      // No AI: build the days straight from the syllabus or materials, in order
      const days = fallbackDays(sources, totalDays, dailyHours);
      await recordServerTokenUsage(auth.supabase, auth.user.id, totalUsage, "Agent 1+2: Curriculum DAG Planner");
      return NextResponse.json({
        days,
        goalInterpretation: "",
        conceptGraph: null,
        usage: totalUsage,
        entitlement: auth.entitlement ?? null,
        sourceMode,
        source: "items_fallback",
      });
    }
    return NextResponse.json({
      days: [],
      conceptGraph: null,
      entitlement: auth.entitlement ?? null,
      source: "fallback",
    });
  }
}

/** Turns prompt refs into database ids on every topic */
function attachSourceIds(days: PlannedDay[], sources: RoadmapSources) {
  const idsByRef = new Map(sources.items.map((i) => [i.ref, i.ids]));
  for (const day of days) {
    for (const t of day.topics) {
      const ids = [...new Set((t.refs ?? []).flatMap((r) => idsByRef.get(r) ?? []))].slice(0, 24);
      if (sources.mode === "syllabus") t.syllabus_item_ids = ids;
      else t.source_chunk_ids = ids;
      delete t.refs;
    }
  }
}

function fallbackDays(sources: RoadmapSources, totalDays: number, dailyHours: number): PlannedDay[] {
  const perDay = recommendedTopicsPerDay(dailyHours).max;
  const plan = fallbackPlanFromItems(sources.items, totalDays, perDay);
  const days: PlannedDay[] = plan.map((topics, i) => {
    const dayNum = i + 1;
    const minutes = Math.max(10, Math.round((dailyHours * 60) / Math.max(1, topics.length)));
    return {
      day_number: dayNum,
      title: topics[0]?.title ? `Day ${dayNum}: ${topics[0].title}`.slice(0, 160) : `Day ${dayNum}`,
      description: topics.map((t) => t.title).join("; ").slice(0, 450),
      learning_objectives: topics.map((t) => t.title.slice(0, 180)).slice(0, 4),
      topics: topics.map((t, j) => ({
        topic_number: j + 1,
        topic_key: `d${dayNum}-t${j + 1}`,
        title: t.title,
        description: t.description,
        estimated_minutes: minutes,
        concept_type: j === 0 ? "mental_model" : "mechanic",
        key_takeaway: t.title.slice(0, 220),
        refs: t.refs,
      })),
    };
  });
  attachSourceIds(days, sources);
  return days;
}
