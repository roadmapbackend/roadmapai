/**
 * Spots learning goals that are too broad to plan from (like "data") and
 * offers the common, more specific goals behind them. Runs in the browser
 * with a fixed list: no AI call, no cost.
 */

export interface GoalOption {
  /** Short name shown on the button */
  label: string;
  /** One line under the label */
  hint: string;
  /** The goal the roadmap is planned from when this is picked */
  goal: string;
}

export interface GoalClarification {
  question: string;
  options: GoalOption[];
}

const BROAD_GOALS: Array<{ keys: string[]; question: string; options: GoalOption[] }> = [
  {
    keys: ["data", "data stuff", "big data", "working with data"],
    question: "“Data” covers a few different fields. Which one do you want?",
    options: [
      { label: "Data analysis", hint: "SQL, spreadsheets, Python and pandas, charts", goal: "Data analysis with SQL, Python (pandas) and visualization" },
      { label: "Data science & machine learning", hint: "Statistics, modelling, prediction", goal: "Data science and machine learning with Python" },
      { label: "Data engineering", hint: "Pipelines, warehouses, Spark, streaming", goal: "Data engineering: pipelines, warehouses and distributed processing" },
      { label: "Databases & SQL", hint: "Schema design, queries, indexing", goal: "Relational databases and SQL: design, querying and performance" },
      { label: "Data visualization & storytelling", hint: "Dashboards, charts, presenting findings", goal: "Data visualization and storytelling with dashboards" },
    ],
  },
  {
    keys: ["ai", "a.i.", "artificial intelligence", "ml", "machine learning"],
    question: "Which side of AI do you want to learn?",
    options: [
      { label: "Using AI tools", hint: "Prompting, everyday workflows", goal: "Using AI tools and prompting effectively in everyday work" },
      { label: "Building apps with LLMs", hint: "APIs, RAG, agents", goal: "Building applications with large language model APIs, RAG and agents" },
      { label: "Machine learning fundamentals", hint: "Models, training, evaluation", goal: "Machine learning fundamentals: models, training and evaluation in Python" },
      { label: "Deep learning", hint: "Neural networks, PyTorch", goal: "Deep learning and neural networks with PyTorch" },
    ],
  },
  {
    keys: ["coding", "programming", "code", "software", "computer science", "cs", "tech"],
    question: "What kind of coding do you want to learn?",
    options: [
      { label: "Programming basics with Python", hint: "First language, core ideas", goal: "Programming fundamentals with Python" },
      { label: "Web development", hint: "HTML, CSS, JavaScript, React", goal: "Web development with HTML, CSS, JavaScript and React" },
      { label: "Data structures & algorithms", hint: "Interview-style problem solving", goal: "Data structures and algorithms for problem solving and interviews" },
      { label: "Mobile apps", hint: "Android and iOS apps", goal: "Mobile app development" },
      { label: "Computer science foundations", hint: "How computers and software work", goal: "Computer science foundations: how computers, networks and operating systems work" },
    ],
  },
  {
    keys: ["design"],
    question: "Which kind of design?",
    options: [
      { label: "UI/UX design", hint: "Apps and websites, Figma", goal: "UI/UX design for apps and websites with Figma" },
      { label: "Graphic design", hint: "Layout, type, colour, branding", goal: "Graphic design: layout, typography, colour and branding" },
      { label: "Product design", hint: "Physical products", goal: "Physical product design" },
      { label: "Interior design", hint: "Spaces and rooms", goal: "Interior design fundamentals" },
    ],
  },
  {
    keys: ["marketing"],
    question: "Which part of marketing?",
    options: [
      { label: "Digital marketing", hint: "SEO, ads, social media", goal: "Digital marketing: SEO, paid ads and social media" },
      { label: "Content marketing", hint: "Writing, video, audience", goal: "Content marketing and audience building" },
      { label: "Marketing strategy", hint: "Positioning, brand, campaigns", goal: "Marketing strategy: positioning, branding and campaigns" },
      { label: "Marketing analytics", hint: "Metrics, attribution, testing", goal: "Marketing analytics: metrics, attribution and A/B testing" },
    ],
  },
  {
    keys: ["finance", "money", "investing"],
    question: "Which kind of finance?",
    options: [
      { label: "Personal finance", hint: "Budgeting, saving, investing", goal: "Personal finance: budgeting, saving and investing" },
      { label: "Stock market investing", hint: "Shares, funds, valuation", goal: "Stock market investing and valuation" },
      { label: "Corporate finance & accounting", hint: "Statements, valuation, modelling", goal: "Corporate finance and accounting: financial statements and modelling" },
      { label: "Trading", hint: "Technical analysis, risk", goal: "Trading: technical analysis and risk management" },
    ],
  },
  {
    keys: ["business"],
    question: "What about business?",
    options: [
      { label: "Starting a business", hint: "Ideas, validation, launch", goal: "Starting a business: idea validation, launch and first customers" },
      { label: "Management & leadership", hint: "Teams, decisions", goal: "Management and leadership" },
      { label: "Sales", hint: "Prospecting, closing", goal: "Sales: prospecting, pitching and closing" },
      { label: "Business strategy", hint: "Markets, competition", goal: "Business strategy and competitive analysis" },
    ],
  },
  {
    keys: ["science"],
    question: "Which science?",
    options: [
      { label: "Physics", hint: "", goal: "Physics" },
      { label: "Chemistry", hint: "", goal: "Chemistry" },
      { label: "Biology", hint: "", goal: "Biology" },
      { label: "Data science", hint: "Statistics, ML with Python", goal: "Data science and machine learning with Python" },
    ],
  },
  {
    keys: ["math", "maths", "mathematics"],
    question: "Which area of maths?",
    options: [
      { label: "Algebra & foundations", hint: "", goal: "Algebra and mathematical foundations" },
      { label: "Calculus", hint: "", goal: "Calculus" },
      { label: "Statistics & probability", hint: "", goal: "Statistics and probability" },
      { label: "Linear algebra", hint: "", goal: "Linear algebra" },
      { label: "Discrete maths", hint: "Logic, proofs, combinatorics", goal: "Discrete mathematics: logic, proofs and combinatorics" },
    ],
  },
  {
    keys: ["music"],
    question: "What about music?",
    options: [
      { label: "Music theory", hint: "", goal: "Music theory" },
      { label: "Music production", hint: "DAWs, mixing", goal: "Music production and mixing" },
      { label: "Singing", hint: "", goal: "Singing technique" },
    ],
  },
  {
    keys: ["language", "languages", "a language"],
    question: "Which language?",
    options: [],
  },
  {
    keys: ["cloud", "devops"],
    question: "Which part of cloud and DevOps?",
    options: [
      { label: "Cloud fundamentals", hint: "AWS, Azure or GCP basics", goal: "Cloud computing fundamentals" },
      { label: "Docker & Kubernetes", hint: "Containers, orchestration", goal: "Docker and Kubernetes" },
      { label: "CI/CD & automation", hint: "Pipelines, infrastructure as code", goal: "CI/CD pipelines and infrastructure as code" },
    ],
  },
  {
    keys: ["security", "cybersecurity", "cyber security", "hacking"],
    question: "Which part of security?",
    options: [
      { label: "Security fundamentals", hint: "Threats, networks, defence", goal: "Cybersecurity fundamentals" },
      { label: "Ethical hacking", hint: "Penetration testing, CTFs", goal: "Ethical hacking and penetration testing" },
      { label: "Web application security", hint: "OWASP, secure coding", goal: "Web application security and secure coding" },
    ],
  },
];

const FILLER = /^(i\s+want\s+to\s+learn|i\s+want\s+to|learn(ing)?|about|study(ing)?|master(ing)?|get\s+into|intro\s+to|introduction\s+to|basics\s+of)\s+/;

/** Lower-cases and strips filler like "learn" so "Learn data" matches "data" */
export function normalizeGoal(goal: string): string {
  let g = goal.toLowerCase().replace(/[!?.,;:"'`]+/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3 && FILLER.test(g); i++) g = g.replace(FILLER, "").trim();
  return g;
}

/** The follow-up question to ask for a too-broad goal, or null when the goal is specific enough */
export function getGoalClarification(goal: string): GoalClarification | null {
  const g = normalizeGoal(goal);
  if (!g) return null;
  const match = BROAD_GOALS.find((b) => b.keys.includes(g));
  if (!match) return null;
  return { question: match.question, options: match.options };
}

/** What the AI goal check decided: ask a follow-up, or plan straight away */
export type GoalCheckResult = { vague: false } | { vague: true; clarification: GoalClarification };

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Checks the AI's answer. A "vague" answer needs a question and at least 2
 * distinct, specific options; anything less counts as "plan straight away".
 * Returns null only for an answer that is not the expected shape at all.
 */
export function parseGoalCheck(raw: unknown): GoalCheckResult | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.needs_clarification !== "boolean") return null;
  if (!v.needs_clarification) return { vague: false };

  const seen = new Set<string>();
  const options: GoalOption[] = [];
  for (const o of Array.isArray(v.options) ? v.options : []) {
    const item = (o ?? {}) as Record<string, unknown>;
    const label = clip(item.label, 48);
    const goal = clip(item.goal, 140);
    if (!label || goal.length < 4 || seen.has(goal.toLowerCase())) continue;
    // An option must itself be specific, or picking it would ask again
    if (getGoalClarification(goal)) continue;
    seen.add(goal.toLowerCase());
    options.push({ label, hint: clip(item.hint, 80), goal });
    if (options.length === 5) break;
  }
  const question = clip(v.question, 140);
  if (!question || options.length < 2) return { vague: false };
  return { vague: true, clarification: { question, options } };
}
