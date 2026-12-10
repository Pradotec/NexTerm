// Monaco is bundled locally (no CDN): the editor works fully offline.
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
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

export function defineThemes() {
  monaco.editor.defineTheme("nexterm-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#101216",
      "editor.lineHighlightBackground": "#1b2028",
      "editorLineNumber.foreground": "#4b5563",
      "editorLineNumber.activeForeground": "#9ba7b5",
      "editor.selectionBackground": "#5b9cf540",
      "editorWidget.background": "#15191f",
      "editorWidget.border": "#303844",
      "editorGutter.background": "#101216",
      "scrollbarSlider.background": "#30384480",
    },
  });
  monaco.editor.defineTheme("nexterm-light", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: { "editor.background": "#ffffff" },
  });
}

export function setupMonaco() {
  registerExtraLanguages();
  defineThemes();
  return monaco;
}

export { monaco };
