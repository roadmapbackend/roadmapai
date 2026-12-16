export interface StoredLesson {
  content_markdown?: string | null;
  citations?: Array<{ title?: string }> | null;
  recommended_courses?: Array<{ title?: string }> | null;
}

/**
 * True for a saved lesson that came from the old template generator (or is too short for its
 * study time), and so should be generated again. Used by the browser and by /api/teach.
 */
export function isOutdatedLesson(lesson: StoredLesson, estimatedMinutes?: number): boolean {
  return Boolean(
    !lesson.content_markdown ||
    lesson.content_markdown.length < 250 ||
    (estimatedMinutes && estimatedMinutes >= 45 && lesson.content_markdown.length < 800) ||
    lesson.content_markdown.includes("Pre-Flight Input Audit") ||
    lesson.content_markdown.includes("Superficial Pattern Transfer") ||
    lesson.content_markdown.includes("In this institutional module on") ||
    lesson.content_markdown.includes("Foundational Invariants: Rather than treating") ||
    lesson.content_markdown.includes("Deterministic Operational Flows: Eliminate ambiguous") ||
    lesson.content_markdown.includes("Isolating Failure Boundaries: Complex errors emerge") ||
    lesson.content_markdown.includes("Pre-Execution Audit: Enumerate all initial assumptions") ||
    lesson.content_markdown.includes("Canonical Execution Pathway: Apply the verified") ||
    lesson.content_markdown.includes("Adversarial Stress-Testing: Probe edge cases") ||
    lesson.content_markdown.includes("Superficial Pattern Matching: Applying solutions") ||
    lesson.content_markdown.includes("Absence of Diagnostic Feedback: Failing to establish") ||
    lesson.content_markdown.includes("Invariant Inversion: If the primary governing invariant") ||
    lesson.citations?.some((c) =>
      c.title?.includes("Seminal Foundations & Standard Specification") ||
      c.title?.includes("Advanced Technical Monograph & Field Manual")
    ) ||
    lesson.recommended_courses?.some((rc) =>
      rc.title?.includes("Advanced Curriculum & Lecture Series") ||
      rc.title?.includes("Professional Specialization: Applied")
    ) ||
    // Stand-in built locally when the AI was unavailable (lib/knowledge-engine.ts): its concept map
    // always has this title suffix and first node
    (lesson.content_markdown.includes("— Causal Mechanism Map") &&
      lesson.content_markdown.includes("Initial State & Preconditions")) ||
    (lesson.content_markdown.includes("In this masterclass module on **") &&
      !lesson.content_markdown.includes("Implementation Checklist") &&
      !lesson.content_markdown.includes("State Machine Replication"))
  );
}
