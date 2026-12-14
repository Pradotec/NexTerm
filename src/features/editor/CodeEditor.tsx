import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, FileCode2, Loader2, RotateCcw, Save, Server, HardDrive, WrapText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/misc";
import { confirmDialog } from "@/components/ui/prompt";
import { api } from "@/lib/ipc";
import { errorMessage, toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useSettings } from "@/stores/settings";
import { useWorkspace, type EditorTarget, type Tab } from "@/stores/workspace";
import { languageFor } from "@/features/sftp/fs";
import { t as tmsg, useT } from "@/lib/i18n";
import { monaco, setupMonaco } from "./monaco";
import { prefersDarkScheme, resolveDesign } from "@/lib/themes";

const LANGUAGES = [
  "plaintext", "apache", "bat", "c", "cpp", "csharp", "css", "dockerfile", "go", "html", "ini", "java",
  "javascript", "json", "lua", "makefile", "markdown", "nginx", "php", "powershell", "python", "ruby", "rust",
  "scss", "shell", "sql", "typescript", "xml", "yaml",
];

type Version = { size: number; modified: number | null };

export default function CodeEditor({ tab, file, visible }: { tab: Tab; file: EditorTarget; visible: boolean }) {
  const tr = useT();
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const savedValue = useRef("");
  const version = useRef<Version | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [language, setLanguage] = useState(languageFor(file.path));
  const [wrap, setWrap] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const themeSetting = useSettings((s) => s.values["appearance.theme"]);
  const followSystem = useSettings((s) => s.values["appearance.followSystem"]);
  const theme = `nexterm-${resolveDesign(themeSetting, followSystem, prefersDarkScheme()).id}`;
  const fontFamily = useSettings((s) => s.values["terminal.fontFamily"]) as string | undefined;
  const setTabDirty = useWorkspace((s) => s.setTabDirty);

  const load = useCallback(async () => {
    setStatus("loading");
    try {
      const f = await api.editorOpen(file.sftpId, file.path);
      savedValue.current = f.content;
      version.current = { size: f.size, modified: f.modified };
      editorRef.current?.setValue(f.content);
      editorRef.current?.updateOptions({ readOnly: f.readonly });
      setDirty(false);
      setStatus("ready");
    } catch (e) {
      setError(errorMessage(e));
      setStatus("error");
    }
  }, [file.sftpId, file.path]);

  // Create the editor once.
  useEffect(() => {
    setupMonaco();
    if (!host.current) return;
    const ed = monaco.editor.create(host.current, {
      value: "",
      language,
      theme,
      automaticLayout: true,
      fontFamily: fontFamily || "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
      fontSize: 13,
      minimap: { enabled: true, scale: 1 },
      scrollBeyondLastLine: false,
      renderWhitespace: "selection",
      smoothScrolling: true,
      tabSize: 4,
      wordWrap: "off",
    });
    editorRef.current = ed;
    ed.onDidChangeModelContent(() => setDirty(ed.getValue() !== savedValue.current));
    ed.onDidChangeCursorPosition((e) => setCursor({ line: e.position.lineNumber, col: e.position.column }));
    load();
    return () => {
      ed.getModel()?.dispose();
      ed.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => setTabDirty(tab.id, dirty), [dirty, tab.id, setTabDirty]);

  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (model) monaco.editor.setModelLanguage(model, language);
  }, [language]);

  useEffect(() => {
    monaco.editor.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    editorRef.current?.updateOptions({ wordWrap: wrap ? "on" : "off" });
  }, [wrap]);

  useEffect(() => {
    if (visible) setTimeout(() => editorRef.current?.focus(), 0);
  }, [visible]);

  const save = useCallback(
    async (force = false) => {
      const ed = editorRef.current;
      if (!ed || saving) return;
      const content = ed.getValue();
      setSaving(true);
      try {
        const entry = await api.editorSave(file.sftpId, file.path, content, version.current, force);
        savedValue.current = content;
        version.current = { size: entry.size, modified: entry.modified };
        setDirty(false);
        toast.success(tmsg("editor.saved", { name: file.name }), {
          description: file.sftpId ? tmsg("editor.uploaded") : undefined,
        });
      } catch (e) {
        const err = toAppError(e);
        if (err.kind === "conflict") {
          const overwrite = await confirmDialog({
            title: tmsg("editor.fileChanged"),
            message: tmsg("editor.overwriteMsg", { message: err.message }),
            confirmLabel: tmsg("editor.overwrite"),
            danger: true,
          });
          setSaving(false);
          if (overwrite) await save(true);
          return;
        }
        toast.error(tmsg("editor.couldNotSave", { name: file.name }), { description: err.message });
      } finally {
        setSaving(false);
      }
    },
    [file, saving],
  );

  // Ctrl+S inside the editor.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const d = ed.addAction({
      id: "nexterm.save",
      label: tmsg("editor.save"),
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => void save(),
    });
    return () => d.dispose();
  }, [save]);

  const reload = async () => {
    if (dirty) {
      const ok = await confirmDialog({
        title: tmsg("editor.discardTitle"),
        message: tmsg("editor.discardMsg"),
        confirmLabel: tmsg("editor.reload"),
        danger: true,
      });
      if (!ok) return;
    }
    load();
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-2 text-[0.82rem]">
        {file.sftpId ? <Server className="size-3.5 text-accent" /> : <HardDrive className="size-3.5 text-fg-2" />}
        <span className="truncate font-mono text-[0.8rem] text-fg-2" title={file.path}>
          {file.path}
        </span>
        {dirty && <span className="rounded bg-warning/15 px-1.5 text-[0.72rem] text-warning">{tr("editor.modified")}</span>}
        <div className="ml-auto flex items-center gap-1">
          <Select
            aria-label={tr("editor.language")}
            className="h-6 w-32 py-0 text-[0.78rem]"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
          >
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
          <Tooltip content={tr("editor.wordWrap")}>
            <Button variant="ghost" size="icon-sm" aria-pressed={wrap} aria-label={tr("editor.wordWrap")} className={cn(wrap && "text-accent")} onClick={() => setWrap((w) => !w)}>
              <WrapText />
            </Button>
          </Tooltip>
          <Tooltip content={tr("editor.reloadFromSource")}>
            <Button variant="ghost" size="icon-sm" aria-label={tr("editor.reload")} onClick={reload}>
              <RotateCcw />
            </Button>
          </Tooltip>
          <Button size="sm" disabled={!dirty || saving || status !== "ready"} onClick={() => save()}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />} {tr("editor.save")}
          </Button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={host} className="absolute inset-0" data-selectable />
        {status !== "ready" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-main text-fg-2">
            {status === "loading" ? (
              <>
                <Loader2 className="size-5 animate-spin text-accent" /> {tr("editor.opening", { name: file.name })}
              </>
            ) : (
              <>
                <AlertTriangle className="size-6 text-warning" />
                <div className="max-w-[480px] text-center">{error}</div>
                <Button variant="secondary" onClick={load}>
                  {tr("editor.tryAgain")}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="flex h-6 shrink-0 items-center gap-4 border-t border-border bg-sidebar px-3 text-[0.75rem] text-muted">
        <FileCode2 className="size-3" />
        <span>{language}</span>
        <span>{tr("editor.lnCol", { line: cursor.line, col: cursor.col })}</span>
        <span>UTF-8</span>
        <span className="ml-auto">{file.sftpId ? tr("editor.savingUploads") : tr("editor.localFile")}</span>
      </div>
    </div>
  );
}
