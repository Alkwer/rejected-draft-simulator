import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["**/node_modules/**", ".local/**", "tmp/**"] },
  js.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    rules: {
      "no-undef": ["error", { typeof: true }],
      "no-unused-vars": ["error", {
        ignoreRestSiblings: true,
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      }],
      "no-unreachable": "error",
      "no-constant-condition": ["error", { checkLoops: false }],
    },
  },
  { files: ["eslint.config.js", "src/**/*.js", "test/**/*.js", "scripts/**/*.{js,mjs}", "fixtures/**/*.js", "desktop/*.js"],
    languageOptions: { globals: globals.nodeBuiltin } },
  { files: ["web/**/*.js", "companion/**/*.js"], languageOptions: { globals: globals.browser } },
  { files: ["companion/**/*.js"], languageOptions: { globals: { GM_xmlhttpRequest: "readonly", GM_getValue: "readonly", GM_setValue: "readonly", GM_registerMenuCommand: "readonly", GM_openInTab: "readonly", unsafeWindow: "readonly" } } },
  { files: ["desktop/*.cjs"], languageOptions: { sourceType: "commonjs", globals: { ...globals.browser, require: "readonly" } } },
  // These scripts also contain callbacks evaluated inside Chromium.
  { files: ["scripts/benchmark-dashboard.js", "scripts/check-desktop.js", "scripts/check-save-editions.js", "scripts/record-native-fights.js"], languageOptions: { globals: globals.browser } },
];
