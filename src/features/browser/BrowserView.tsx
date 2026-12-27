import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Info, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/misc";
import { useWorkspace, type Tab } from "@/stores/workspace";
import { useT } from "@/lib/i18n";

/**
 * Normalizes a user-typed address: a bare host (no scheme) gets `https://`.
 * Leaves `about:` and anything with an explicit scheme untouched.
 */
export function normalizeUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  // Has a scheme like "https:", "http:", "about:" → keep as-is.
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return v;
  return `https://${v}`;
}

/**
 * In-app browser tab, mirroring MobaXterm's "Browser" session.
 *
 * History: cross-origin iframes cannot be observed, so we keep our OWN stack
 * (`history` array + `index`). Navigating truncates any forward entries and
 * pushes; Back/Forward just move the index and re-point the iframe (the `key`
 * includes the index so React remounts it). The *current* address is persisted
 * back onto the tab via `setTabUrl`, so switching tabs and returning keeps the
 * page; the Back/Forward stack itself lives only in component state.
 */
export function BrowserView({ tab }: { tab: Tab }) {
  const t = useT();
  const setTabUrl = useWorkspace((s) => s.setTabUrl);
  const initial = tab.url ?? "";
  const [history, setHistory] = useState<string[]>(initial ? [initial] : []);
  const [index, setIndex] = useState(initial ? 0 : -1);
  const [input, setInput] = useState(initial);
  // Bumped to force the iframe to reload the same URL.
  const [reloadNonce, setReloadNonce] = useState(0);
  const [hintDismissed, setHintDismissed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const current = index >= 0 ? history[index] : "";

  // Keep the tab's stored url in step with what's shown.
  useEffect(() => {
    setTabUrl(tab.id, current);
  }, [current, tab.id, setTabUrl]);

  const navigate = (raw: string) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    setHistory((h) => [...h.slice(0, index + 1), url]);
    setIndex((i) => i + 1);
    setInput(url);
  };

  const canBack = index > 0;
  const canForward = index >= 0 && index < history.length - 1;
  const goBack = () => {
    if (!canBack) return;
    setIndex((i) => i - 1);
    setInput(history[index - 1]);
  };
  const goForward = () => {
    if (!canForward) return;
    setIndex((i) => i + 1);
    setInput(history[index + 1]);
  };
  const reload = () => setReloadNonce((n) => n + 1);
  const openExternal = () => {
    if (current) window.open(current, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-sidebar px-2 py-1.5">
        <Tooltip content={t("browser.back")}>
          <Button size="icon" variant="ghost" aria-label={t("browser.back")} disabled={!canBack} onClick={goBack}>
            <ArrowLeft />
          </Button>
        </Tooltip>
        <Tooltip content={t("browser.forward")}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("browser.forward")}
            disabled={!canForward}
            onClick={goForward}
          >
            <ArrowRight />
          </Button>
        </Tooltip>
        <Tooltip content={t("browser.reload")}>
          <Button size="icon" variant="ghost" aria-label={t("browser.reload")} disabled={!current} onClick={reload}>
            <RotateCw />
          </Button>
        </Tooltip>
        <form
          className="min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(input);
          }}
        >
          <Input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-label={t("browser.address")}
            placeholder="https://"
            className="h-7 font-mono text-[0.85rem]"
          />
        </form>
        <Button size="sm" variant="secondary" onClick={() => navigate(input)}>
          {t("browser.go")}
        </Button>
        <Tooltip content={t("browser.openSystem")}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("browser.openSystem")}
            disabled={!current}
            onClick={openExternal}
          >
            <ExternalLink />
          </Button>
        </Tooltip>
      </div>
      {!hintDismissed && (
        <div className="flex items-center gap-2 border-b border-border bg-panel px-3 py-1.5 text-[0.8rem] text-fg-2">
          <Info className="size-3.5 shrink-0 text-muted" />
          <span className="min-w-0 flex-1">{t("browser.frameHint")}</span>
          <button
            aria-label={t("browser.dismissHint")}
            onClick={() => setHintDismissed(true)}
            className="rounded p-0.5 text-muted hover:bg-hover hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1">
        {current ? (
          <iframe
            key={`${index}-${reloadNonce}`}
            src={current}
            title={t("browser.frameTitle")}
            className="h-full w-full border-0 bg-white"
            // Desktop webview: allow ordinary page behaviour but keep the frame
            // from reaching the Tauri runtime. No `allow-same-origin` + script
            // combination that would let a page escape the sandbox to our origin.
            sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center text-muted">
            {t("browser.emptyHint")}
          </div>
        )}
      </div>
    </div>
  );
}
