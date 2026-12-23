import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // SQL injection guard: Supabase filter strings must never be assembled from variables.
    // Use .eq()/.in()/.match({...}) or an RPC with parameters instead.
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name=/^(or|filter|not|textSearch)$/] > TemplateLiteral[expressions.length>0]",
          message: "Do not build Supabase filter strings from variables (SQL/filter injection). Use .eq(), .in() or an RPC with parameters.",
        },
        {
          selector:
            "CallExpression[callee.property.name=/^(or|filter|not|textSearch)$/] > BinaryExpression[operator='+']",
          message: "Do not build Supabase filter strings from variables (SQL/filter injection). Use .eq(), .in() or an RPC with parameters.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
