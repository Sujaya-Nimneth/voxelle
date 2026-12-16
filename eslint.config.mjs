import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src/themes/**/*.d.ts",
    "src/themes/**/*.doc.mjs",
  ]),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@astryxdesign/core",
              message:
                "Import Astryx components from per-module subpaths (e.g. '@astryxdesign/core/Button'), never the root barrel.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/app/**/*.{ts,tsx}", "src/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: 'JSXOpeningElement[name.name="div"]',
          message:
            "Avoid raw <div>; use Astryx layout components (HStack, VStack, Layout, Card, etc.).",
        },
        {
          selector: 'JSXOpeningElement[name.name="span"]',
          message:
            "Avoid raw <span>; use Astryx Text or VisuallyHidden.",
        },
        {
          selector: 'JSXAttribute[name.name="style"]',
          message:
            "Avoid inline style={{...}}; use Astryx component props or token-backed utilities.",
        },
        {
          selector:
            'JSXAttribute[name.name="className"] Literal[value=/\\[[^\\]]*(?:#[0-9a-fA-F]{3,8}|[0-9]px)[^\\]]*\\]/]',
          message:
            "Avoid hardcoded hex/px arbitrary Tailwind classes; use Astryx tokens (var(--*)) or component props.",
        },
        {
          selector:
            'JSXAttribute[name.name="className"] TemplateElement[value.raw=/\\[[^\\]]*(?:#[0-9a-fA-F]{3,8}|[0-9]px)[^\\]]*\\]/]',
          message:
            "Avoid hardcoded hex/px arbitrary Tailwind classes; use Astryx tokens (var(--*)) or component props.",
        },
      ],
    },
  },
]);

export default eslintConfig;
