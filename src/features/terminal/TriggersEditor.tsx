import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Switch } from "@/components/ui/misc";
import { useT } from "@/lib/i18n";
import type { OutputTrigger, TriggerAction } from "@/types";
import { MAX_PATTERN_LENGTH, compileTrigger } from "./triggers";

/** A fresh trigger row (enabled, case-insensitive, toast action). */
export function emptyTrigger(): OutputTrigger {
  return { name: "", pattern: "", action: "toast", enabled: true, caseInsensitive: true };
}

/** The compile error of an enabled trigger with a non-empty pattern, else null. */
function patternError(tr: OutputTrigger): string | null {
  if (!tr.enabled || !tr.pattern.trim()) return null;
  return compileTrigger(tr).error ?? null;
}

/**
 * A list editor for output triggers, shared by the session editor (per-session
 * list) and Settings → Terminal (global list). Controlled: `value`/`onChange`.
 */
export function TriggersEditor({
  value,
  onChange,
  idPrefix = "trigger",
}: {
  value: OutputTrigger[];
  onChange: (next: OutputTrigger[]) => void;
  idPrefix?: string;
}) {
  const t = useT();
  const triggers = value ?? [];

  const patch = (i: number, p: Partial<OutputTrigger>) =>
    onChange(triggers.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const remove = (i: number) => onChange(triggers.filter((_, j) => j !== i));
  const add = () => onChange([...triggers, emptyTrigger()]);

  return (
    <div className="space-y-2">
      {triggers.length === 0 && <p className="text-[0.82rem] text-muted">{t("trigger.empty")}</p>}
      {triggers.map((tr, i) => {
        const err = patternError(tr);
        const errLabel =
          err === "invalid"
            ? t("trigger.err.invalid")
            : err === "too_long"
              ? t("trigger.err.tooLong", { max: MAX_PATTERN_LENGTH })
              : err === "catastrophic"
                ? t("trigger.err.catastrophic")
                : null;
        return (
          <div key={i} data-testid="trigger-row" className="space-y-1 rounded border border-border/60 p-2">
            <div className="flex items-center gap-2">
              <Input
                aria-label={t("trigger.name")}
                className="w-40"
                value={tr.name}
                placeholder={t("trigger.namePlaceholder")}
                onChange={(e) => patch(i, { name: e.target.value })}
              />
              <Input
                aria-label={t("trigger.pattern")}
                className="flex-1 font-mono"
                value={tr.pattern}
                placeholder={t("trigger.patternPlaceholder")}
                maxLength={MAX_PATTERN_LENGTH}
                onChange={(e) => patch(i, { pattern: e.target.value })}
              />
              <Select
                aria-label={t("trigger.action")}
                className="w-32"
                value={tr.action}
                onChange={(e) => patch(i, { action: e.target.value as TriggerAction })}
              >
                <option value="toast">{t("trigger.action.toast")}</option>
                <option value="highlight">{t("trigger.action.highlight")}</option>
                <option value="both">{t("trigger.action.both")}</option>
              </Select>
              <Button variant="ghost" size="icon" aria-label={t("trigger.remove")} onClick={() => remove(i)}>
                <Trash2 />
              </Button>
            </div>
            <div className="flex items-center gap-4 pl-0.5">
              <label className="flex items-center gap-2 text-[0.82rem] text-fg-2">
                <Switch
                  checked={!!tr.caseInsensitive}
                  onCheckedChange={(x) => patch(i, { caseInsensitive: x })}
                  aria-label={t("trigger.caseInsensitive")}
                />
                {t("trigger.caseInsensitive")}
              </label>
              <label className="flex items-center gap-2 text-[0.82rem] text-fg-2">
                <Switch
                  checked={tr.enabled}
                  onCheckedChange={(x) => patch(i, { enabled: x })}
                  aria-label={`${idPrefix}-enabled-${i}`}
                />
                {t("trigger.enabled")}
              </label>
              {errLabel && (
                <span role="alert" className="text-[0.8rem] text-error">
                  {errLabel}
                </span>
              )}
            </div>
          </div>
        );
      })}
      <Button variant="secondary" size="sm" onClick={add}>
        <Plus /> {t("trigger.add")}
      </Button>
    </div>
  );
}
