import { useEffect, useState } from "react";
import { toast } from "sonner";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/misc";
import { useSettings } from "@/stores/settings";
import {
  SHORTCUTS,
  comboFromEvent,
  conflictsFor,
  isValidCombo,
  keysFor,
  setRecordingShortcut,
  type ShortcutId,
} from "@/lib/shortcuts";
import { cn, shortcutLabel } from "@/lib/utils";
import { useT, type MessageKey } from "@/lib/i18n";

/** Settings section listing every shortcut, with "record a new combo", conflict
 *  checks and per-shortcut / global reset. */
export function ShortcutEditor() {
  const t = useT();
  const shortcutName = (id: ShortcutId) => t(`shortcut.${id}` as MessageKey);
  const overrides = useSettings((s) => s.values["keyboard.shortcuts"]);
  const update = useSettings((s) => s.update);
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = (next: Record<string, string>) =>
    update({ "keyboard.shortcuts": next }).catch((e) => toast.error(String(e?.message ?? e)));

  useEffect(() => {
    if (!recording) return;
    setRecordingShortcut(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRecording(null);
        setError(null);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      if (!isValidCombo(combo)) {
        setError(t("shortcuts.invalid", { combo }));
        return;
      }
      const clash = conflictsFor(combo, recording);
      if (clash.length) {
        setError(t("shortcuts.conflict", { combo, label: shortcutName(clash[0]) }));
        return;
      }
      const next = { ...overrides };
      if (combo === SHORTCUTS[recording].keys) delete next[recording];
      else next[recording] = combo;
      save(next);
      setRecording(null);
      setError(null);
    };
    // Capture phase so the global shortcut handler never sees the key being recorded.
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      setRecordingShortcut(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, overrides]);

  const customised = Object.keys(overrides).length > 0;

  return (
    <div>
      <p className="mb-2 text-[0.85rem] text-muted">
        {t("shortcuts.intro")}
      </p>
      <div className="divide-y divide-border/60">
        {(Object.keys(SHORTCUTS) as ShortcutId[]).map((id) => {
          const s = SHORTCUTS[id];
          const keys = keysFor(id);
          const changed = keys !== s.keys;
          const isRec = recording === id;
          const name = shortcutName(id);
          return (
            <div key={id} className="flex items-center gap-2 py-2">
              <span className="flex-1 text-fg">{name}</span>
              {!s.global && <span className="text-[0.78rem] text-muted">{t("shortcuts.outsideTerminals")}</span>}
              <button
                type="button"
                aria-label={t("shortcuts.change", { label: name })}
                onClick={() => {
                  setError(null);
                  setRecording(isRec ? null : id);
                }}
                className={cn(
                  "min-w-[8.5rem] rounded border border-transparent px-1.5 py-0.5 text-right hover:border-border",
                  isRec && "border-accent",
                )}
              >
                {isRec ? (
                  <span className="text-[0.82rem] text-accent">{t("shortcuts.pressKeys")}</span>
                ) : (
                  <Kbd className={cn(changed && "border-accent/60 text-fg")}>{shortcutLabel(keys)}</Kbd>
                )}
              </button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("shortcuts.reset", { label: name })}
                className={cn(!changed && "invisible")}
                onClick={() => {
                  const next = { ...overrides };
                  delete next[id];
                  save(next);
                }}
              >
                <RotateCcw />
              </Button>
            </div>
          );
        })}
        <div className="flex items-center py-2">
          <span className="flex-1 text-fg">{t("shortcuts.copyPaste")}</span>
          <Kbd>{shortcutLabel("Ctrl+Shift+C")}</Kbd>
          <span className="mx-1 text-muted">/</span>
          <Kbd>{shortcutLabel("Ctrl+Shift+V")}</Kbd>
          <span className="w-9" />
        </div>
      </div>
      {error && (
        <div role="alert" className="mt-2 text-[0.85rem] text-error">
          {error}
        </div>
      )}
      <div className="mt-4">
        <Button variant="secondary" disabled={!customised} onClick={() => save({})}>
          {t("shortcuts.restoreDefaults")}
        </Button>
      </div>
    </div>
  );
}
