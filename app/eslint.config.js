import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

/**
 * The framework's rule set (typescript-eslint strict and stylistic, type-checked, React hooks),
 * plus the app's import boundary: the framework only through its public `@chlorofil-os/*` package
 * exports, never a `dist/` path.
 */
const PUBLIC_PACKAGES = {
  regex: "^@chlorofil-os/[^/]+/dist/",
  message: "Import the framework through its package exports (@chlorofil-os/*), never its files.",
};

export default tseslint.config(
  { ignores: ["dist", "e2e/out", "e2e/migrate-check.ts", "tmp"] },
  {
    extends: [
      js.configs.recommended,
      ...tseslint.configs.strictTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
    ],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-confusing-void-expression": ["error", { ignoreArrowShorthand: true }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
      "no-restricted-imports": ["error", { patterns: [PUBLIC_PACKAGES] }],
    },
  },
);
