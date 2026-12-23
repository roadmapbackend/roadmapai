import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

const { renderLatexFallback, escapeHtml } = await loadTs("lib/safe-html.ts");

test("math fallback never turns lesson text into HTML", () => {
  const out = renderLatexFallback('<img src=x onerror="alert(1)"> x^2 + y_{i}');
  assert.ok(!/<img/i.test(out), out);
  assert.ok(out.includes("&lt;img"));
  assert.ok(out.includes("<sup>2</sup>"), "our own superscript markup still works");
  assert.ok(out.includes("<sub>i</sub>"));
  assert.equal(escapeHtml(`"'<>&`), "&quot;&#39;&lt;&gt;&amp;");
});
