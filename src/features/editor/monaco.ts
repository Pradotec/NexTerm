// Monaco is bundled locally (no CDN): the editor works fully offline.
//
// Slim build: we import the editor CORE from `editor.api` (not the `monaco-editor`
// barrel, which pulls in ALL ~100 language grammars and the heavy TypeScript/CSS/
// HTML/JSON language SERVICES and their multi-megabyte web workers). NexTerm is a
// remote config-file editor, so we only need syntax highlighting, not full language
// intelligence. We then re-add the editor's UX contributions (find/folding/hover/…)
// via `./monaco.contrib`, register only the grammars we ship, and keep a single
// editor worker (plus the lightweight JSON language service + its small worker).
import * as monaco from "monaco-editor/editor/editor.api";
import "./monaco.contrib";

// Basic-languages grammars (Monarch). Each is lazily chunked by Vite and only
// fetched when a file of that language is actually opened — registering one just
// adds a tiny stub to the main chunk. These cover every language NexTerm offers in
// its editor language picker and file-extension mapping (see `languageFor`).
import "monaco-editor/languages/definitions/bat/register.js";
import "monaco-editor/languages/definitions/cpp/register.js";
import "monaco-editor/languages/definitions/csharp/register.js";
import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/dockerfile/register.js";
import "monaco-editor/languages/definitions/go/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/ini/register.js";
import "monaco-editor/languages/definitions/java/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/less/register.js";
import "monaco-editor/languages/definitions/lua/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/php/register.js";
import "monaco-editor/languages/definitions/powershell/register.js";
import "monaco-editor/languages/definitions/python/register.js";
import "monaco-editor/languages/definitions/ruby/register.js";
import "monaco-editor/languages/definitions/rust/register.js";
import "monaco-editor/languages/definitions/scss/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/sql/register.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/xml/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";

// JSON is NexTerm's most common config format, so we keep the lightweight JSON
// language service (schema validation + formatting). It ships a small JSON worker —
// the only language worker we bundle. We deliberately do NOT import the CSS/HTML/
// TypeScript services (their workers are the ~7 MB ts.worker and ~2 MB css/html).
import "monaco-editor/languages/features/json/register.js";

// Dedicated workers. Everything uses the base editor worker except JSON, which has
// its own small language-service worker. No ts/css/html workers are emitted.
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/languages/features/json/json.worker.js?worker";
import { DESIGNS } from "@/lib/themes";

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === "json") return new JsonWorker();
    return new EditorWorker();
  },
};

let registered = false;

/** Simple tokenizers for configuration languages Monaco does not ship. */
function registerExtraLanguages() {
  if (registered) return;
  registered = true;
  monaco.languages.register({ id: "nginx" });
  monaco.languages.setMonarchTokensProvider("nginx", {
    tokenizer: {
      root: [
        [/#.*$/, "comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/'([^'\\]|\\.)*'/, "string"],
        [/\$[A-Za-z_][\w]*/, "variable"],
        [/^\s*[a-z_]+(?=\s|;|\{)/, "keyword"],
        [/\b(on|off|http|server|location|upstream|events|if|return|rewrite)\b/, "keyword"],
        [/\b\d+[kKmMgGsShHdD]?\b/, "number"],
        [/[{};]/, "delimiter"],
      ],
    },
  });
  monaco.languages.setLanguageConfiguration("nginx", {
    comments: { lineComment: "#" },
    brackets: [["{", "}"]],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: '"', close: '"' },
    ],
  });
  monaco.languages.register({ id: "apache" });
  monaco.languages.setMonarchTokensProvider("apache", {
    tokenizer: {
      root: [
        [/#.*$/, "comment"],
        [/<\/?[A-Za-z]+[^>]*>/, "tag"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/%\{[^}]+\}/, "variable"],
        [/\$\{?[A-Za-z_]\w*\}?/, "variable"],
        [/^\s*[A-Z][A-Za-z]+/, "keyword"],
        [/\b(On|Off|All|None)\b/, "keyword"],
        [/\b\d+\b/, "number"],
      ],
    },
  });
  monaco.languages.setLanguageConfiguration("apache", { comments: { lineComment: "#" } });
  monaco.languages.register({ id: "makefile" });
  monaco.languages.setMonarchTokensProvider("makefile", {
    tokenizer: {
      root: [
        [/#.*$/, "comment"],
        [/^[\w.%/-]+(?=\s*:)/, "type"],
        [/\$[({][^)}]+[)}]/, "variable"],
        [/"([^"\\]|\\.)*"/, "string"],
      ],
    },
  });
}

/** One Monaco theme per NexTerm design: `nexterm-<design id>`. */
export function defineThemes() {
  for (const d of DESIGNS) {
    monaco.editor.defineTheme(`nexterm-${d.id}`, {
      base: d.mode === "light" ? "vs" : "vs-dark",
      inherit: true,
      rules: [],
      colors: {
        "editor.background": d.mode === "light" ? "#FFFFFF" : d.ui.bg,
        "editor.foreground": d.terminal.foreground,
        "editor.lineHighlightBackground": d.mode === "light" ? "#F1F3F6" : d.ui.secondary,
        "editorLineNumber.foreground": d.ui.muted,
        "editorLineNumber.activeForeground": d.ui.text2,
        "editorWidget.background": d.ui.sidebar,
        "editorWidget.border": d.ui.border,
        "editorGutter.background": d.mode === "light" ? "#FFFFFF" : d.ui.bg,
        "scrollbarSlider.background": `${d.ui.border}80`,
      },
    });
  }
}

export function setupMonaco() {
  registerExtraLanguages();
  defineThemes();
  return monaco;
}

export { monaco };
