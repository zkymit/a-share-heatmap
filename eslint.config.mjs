import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@next/next/no-img-element": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Local tooling / caches that must never be parsed as project sources:
    // .corepack holds a pnpm install, .venv a Python env, backend/ is Python.
    ".corepack/**",
    ".preview/**",
    ".tmp/**",
    ".venv/**",
    "backend/**",
  ]),
]);

export default eslintConfig;
