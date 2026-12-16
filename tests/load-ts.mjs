// Loads the app's TypeScript (with the "@/" alias) in Node's built-in test runner
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": ROOT }, moduleCache: true });

export function loadTs(relPath) {
  return jiti.import(path.join(ROOT, relPath));
}
