/**
 * Groups a roadmap's goal into a broad genre for the admin analytics. Worked out when read, so
 * improving the word lists also regroups older roadmaps. Lesson templates use classifyDomain in
 * lib/supabase-roadmap.ts instead; this list is only for reporting.
 */

export const GENRES = [
  "Exams & Test prep",
  "Cybersecurity",
  "Cloud & DevOps",
  "Data & AI",
  "Programming & Web",
  "Maths",
  "Science",
  "Business & Finance",
  "Marketing",
  "Design & Art",
  "Music",
  "Languages",
  "Health & Fitness",
  "Cooking",
  "Humanities & Writing",
  "Other",
] as const;

export type Genre = (typeof GENRES)[number];

/** Checked in this order: the first genre with a matching word wins (exams before the subjects they test) */
const WORDS: Array<[Genre, string[]]> = [
  [
    "Exams & Test prep",
    [
      "exam", "upsc", "jee", "neet", "=gate", "=cat", "gre", "gmat", "=sat", "ielts", "toefl", "cbse", "icse",
      "board exam", "prelims", "=mains", "ssc", "bank po", "clat", "olympiad", "test prep", "entrance exam",
      "semester", "=finals", "midterm", "ca foundation", "cfa", "frm", "lsat", "mcat", "a level", "gcse",
    ],
  ],
  [
    "Cybersecurity",
    ["cybersecurity", "cyber security", "security", "pentest", "penetration testing", "ethical hacking", "hacking", "ctf", "malware", "infosec", "owasp", "soc analyst", "cryptography"],
  ],
  [
    "Cloud & DevOps",
    ["cloud", "devops", "docker", "kubernetes", "k8s", "aws", "azure", "gcp", "terraform", "ci/cd", "linux", "sre", "ansible", "networking", "ccna", "serverless"],
  ],
  [
    "Data & AI",
    [
      "data", "analys", "analytic", "machine learning", "ml", "ai", "artificial intelligence", "deep learning", "neural",
      "llm", "nlp", "computer vision", "pandas", "numpy", "statistic", "power bi", "tableau", "excel", "sql", "big data",
      "prompt engineering", "generative", "pytorch", "tensorflow",
    ],
  ],
  [
    "Programming & Web",
    [
      "programming", "computer science", "coding", "=code", "python", "=java", "javascript", "typescript", "react", "next.js", "nextjs", "node.js", "nodejs", "vue",
      "angular", "html", "css", "web", "frontend", "front end", "backend", "back end", "fullstack", "full stack", "api",
      "c++", "c#", "rust", "golang", "go lang", "kotlin", "swift", "flutter", "android", "ios", "app development",
      "dsa", "data structures", "algorithm", "leetcode", "system design", "software", "git", "django", "flask",
      "spring", "php", "ruby", "game dev", "unity", "unreal", "blockchain", "solidity", "web3",
    ],
  ],
  [
    "Maths",
    ["math", "maths", "mathematics", "calculus", "algebra", "geometry", "trigonometry", "probability", "linear algebra", "differential equation", "number theory", "arithmetic", "discrete"],
  ],
  [
    "Science",
    [
      "physics", "chemistry", "biology", "science", "astronomy", "astrophysics", "quantum", "mechanics", "thermodynamics",
      "organic", "genetics", "anatomy", "physiology", "neuroscience", "ecology", "botany", "zoology", "geology",
      "electronics", "electrical", "robotics", "engineering", "biotech", "microbiology", "medicine", "medical",
      "climate", "global warming", "environment", "sustainab", "renewable",
    ],
  ],
  [
    "Business & Finance",
    [
      "business", "finance", "financial", "invest", "stock", "trading", "crypto", "accounting", "economics", "econ",
      "entrepreneur", "startup", "management", "product management", "leadership", "sales", "negotiation", "mba",
      "budget", "tax", "real estate", "consulting", "project management",
    ],
  ],
  ["Marketing", ["marketing", "seo", "social media", "content creation", "copywriting", "branding", "advertis", "growth", "youtube", "instagram", "influencer", "email marketing"]],
  [
    "Design & Art",
    ["design", "ui", "ux", "figma", "graphic", "illustrat", "drawing", "painting", "sketch", "art", "photography", "video editing", "animation", "3d", "blender", "fashion", "interior", "architecture", "film", "calligraphy"],
  ],
  [
    "Music",
    ["music", "guitar", "piano", "violin", "drums", "singing", "vocal", "harmony", "composition", "music production", "audio", "ukulele", "flute", "carnatic", "hindustani", "tabla", "dj"],
  ],
  [
    "Languages",
    [
      "language", "english", "spanish", "french", "german", "japanese", "korean", "mandarin", "chinese", "hindi",
      "tamil", "telugu", "kannada", "malayalam", "sanskrit", "arabic", "italian", "portuguese", "russian", "grammar",
      "vocabulary", "spoken", "fluency", "pronunciation", "jlpt", "duolingo",
    ],
  ],
  [
    "Health & Fitness",
    ["fitness", "workout", "gym", "strength", "running", "marathon", "yoga", "meditation", "nutrition", "diet", "health", "weight loss", "calisthenics", "sleep", "mental health", "swimming", "cycling", "sport", "football", "cricket"],
  ],
  ["Cooking", ["cooking", "cook", "baking", "bake", "recipe", "cuisine", "chef", "kitchen", "pastry", "barista", "coffee"]],
  [
    "Humanities & Writing",
    [
      "history", "philosophy", "psychology", "sociology", "political", "politics", "law", "literature", "writing",
      "creative writing", "poetry", "journalism", "public speaking", "communication", "debate", "religion",
      "anthropology", "geography", "civics", "ethics", "reading", "storytelling",
    ],
  ],
];

function matcher(term: string): RegExp {
  // "=word" and short terms ("ai", "ml") match whole words only; longer ones at the start of a word ("analys" → "analysis")
  const whole = term.startsWith("=") || term.length <= 3;
  const t = term.replace(/^=/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return whole ? new RegExp(`(^|[^a-z0-9+#])${t}($|[^a-z0-9+#])`) : new RegExp(`(^|[^a-z0-9])${t}`);
}

const COMPILED: Array<[Genre, RegExp[]]> = WORDS.map(([g, terms]) => [g, terms.map(matcher)]);

export function classifyGenre(goal: string | null | undefined, title?: string | null): Genre {
  // The goal is what the learner typed; the title repeats it, so it only helps when the goal is empty
  const text = `${goal ?? ""} ${goal ? "" : title ?? ""}`
    .toLowerCase()
    .replace(/\s+/g, " ")
    // "data structures" is programming, not data
    .replace(/data structures?/g, "dsa")
    .trim();
  if (!text) return "Other";
  for (const [genre, patterns] of COMPILED) {
    if (patterns.some((re) => re.test(text))) return genre;
  }
  return "Other";
}
