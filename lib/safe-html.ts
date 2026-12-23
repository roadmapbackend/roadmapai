/**
 * Turning AI-written lesson text into HTML safely. Lesson text comes from the AI, and the AI reads
 * text users type and upload, so nothing in it may ever reach the page as live HTML.
 */

/** Escapes text so it can never become HTML tags or attributes */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderLatexFallback(tex: string, isBlock: boolean = false): string {
  // Escape first: lesson text comes from the AI, so it must never reach the page as HTML
  const cleaned = escapeHtml(tex)
    .replace(/\\text\{([^}]+)\}/g, "$1")
    .replace(/\\mathbb\{E\}/g, "𝔼")
    .replace(/\\mathbb\{R\}/g, "ℝ")
    .replace(/\\mathbb\{P\}/g, "ℙ")
    .replace(/\\mathcal\{N\}/g, "𝒩")
    .replace(/\\mu/g, "μ")
    .replace(/\\sigma/g, "σ")
    .replace(/\\alpha/g, "α")
    .replace(/\\beta/g, "β")
    .replace(/\\gamma/g, "γ")
    .replace(/\\theta/g, "θ")
    .replace(/\\lambda/g, "λ")
    .replace(/\\varphi/g, "φ")
    .replace(/\\Delta/g, "Δ")
    .replace(/\\Phi/g, "Φ")
    .replace(/\\epsilon/g, "ε")
    .replace(/\\rho/g, "ρ")
    .replace(/\\dots/g, "…")
    .replace(/\\cdot/g, "·")
    .replace(/\\times/g, "×")
    .replace(/\\le/g, "≤")
    .replace(/\\ge/g, "≥")
    .replace(/\\neq/g, "≠")
    .replace(/\\approx/g, "≈")
    .replace(/\\to/g, "→")
    .replace(/\\infty/g, "∞")
    .replace(/\\in/g, "∈")
    .replace(/\\pm/g, "±")
    .replace(/\\sqrt\{([^}]+)\}/g, "√($1)")
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, "($1 / $2)")
    .replace(/\\sum_\{([^}]+)\}\^\{([^}]+)\}/g, "∑($1..$2)")
    .replace(/\\sum/g, "∑")
    .replace(/\\lim_\{([^}]+)\}/g, "lim($1)")
    .replace(/\^\{([^}]+)\}/g, "<sup>$1</sup>")
    .replace(/\^([0-9a-zA-Z])/g, "<sup>$1</sup>")
    .replace(/_\{([^}]+)\}/g, "<sub>$1</sub>")
    .replace(/_([0-9a-zA-Z])/g, "<sub>$1</sub>");

  if (isBlock) {
    return `<div class="math-display-card text-foreground font-serif tracking-wide py-3 text-base">${cleaned}</div>`;
  }
  return `<span class="math-inline text-foreground font-serif text-[1.05em] px-1">${cleaned}</span>`;
}
