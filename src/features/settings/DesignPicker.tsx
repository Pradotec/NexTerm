import { Check } from "lucide-react";
import { toast } from "sonner";
import { DESIGNS, designById, type Design } from "@/lib/themes";
import { useSettings } from "@/stores/settings";
import { cn } from "@/lib/utils";
import { useT, type MessageKey } from "@/lib/i18n";

/** A miniature of the app drawn with the design's own colours. */
function Preview({ d, accent }: { d: Design; accent: string }) {
  const u = d.ui;
  const a = d.terminal.ansi;
  const line = (parts: [string, string][]) => (
    <div className="flex gap-[3px]">
      {parts.map(([w, c], i) => (
        <span key={i} className="h-[3px] rounded-full" style={{ width: w, background: c }} />
      ))}
    </div>
  );
  return (
    <div className="flex h-[92px] overflow-hidden rounded-[5px] border" style={{ background: u.bg, borderColor: u.border }} aria-hidden>
      <div className="flex w-[30%] flex-col gap-[5px] border-r p-[6px]" style={{ background: u.sidebar, borderColor: u.border }}>
        <span className="h-[5px] w-[70%] rounded-full" style={{ background: u.text2 }} />
        <span className="h-[8px] w-full rounded-[2px]" style={{ background: `${accent}33` }} />
        {[0.8, 0.6, 0.75, 0.5].map((w, i) => (
          <span key={i} className="h-[4px] rounded-full" style={{ width: `${w * 100}%`, background: i === 1 ? a[1] : u.muted }} />
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[13px] items-end gap-[3px] border-b px-[5px]" style={{ background: u.sidebar, borderColor: u.border }}>
          <span className="h-[9px] w-[34px] rounded-t-[2px] border-b-2" style={{ background: u.bg, borderColor: accent }} />
          <span className="mb-[2px] h-[4px] w-[22px] rounded-full" style={{ background: u.muted }} />
        </div>
        <div className="flex flex-1 flex-col gap-[4px] p-[6px]">
          {line([["14px", a[2]], ["26px", a[4]], ["10px", d.terminal.foreground]])}
          {line([["36px", d.terminal.foreground], ["12px", a[3]]])}
          {line([["10px", a[5]], ["20px", a[6]], ["16px", a[1]]])}
          {line([["14px", a[2]], ["6px", accent]])}
        </div>
        <div className="flex h-[9px] items-center gap-[3px] border-t px-[5px]" style={{ background: u.sidebar, borderColor: u.border }}>
          {[u.success, a[6], u.warning].map((c, i) => (
            <span key={i} className="h-[3px] w-[16px] rounded-full" style={{ background: c }} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Settings → Appearance: pick one of the designs, then an accent for it. */
export function DesignPicker() {
  const t = useT();
  const values = useSettings((s) => s.values);
  const update = useSettings((s) => s.update);
  const current = designById(values["appearance.theme"] === "system" ? "nexterm" : values["appearance.theme"]);
  const accent = values["appearance.accent"];
  const save = (patch: Parameters<typeof update>[0]) => update(patch).catch((e) => toast.error(String(e?.message ?? e)));

  return (
    <div className="space-y-4 py-3">
      <div role="radiogroup" aria-label={t("design.group")} className="grid grid-cols-3 gap-3">
        {DESIGNS.map((d) => {
          const selected = d.id === current.id;
          return (
            <button
              key={d.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={t("design.name", { name: d.name })}
              onClick={() => save({ "appearance.theme": d.id, "appearance.accent": d.accents[0] })}
              className={cn(
                "group flex flex-col rounded-md border p-2 text-left transition-colors hover:border-accent/60",
                selected ? "border-accent bg-selected" : "border-border bg-secondary",
              )}
            >
              <Preview d={d} accent={selected ? accent : d.accents[0]} />
              <div className="mt-2 flex items-center gap-1.5">
                <span className="font-medium text-fg">{d.name}</span>
                <span className="text-[0.75rem] text-muted">{d.mode === "light" ? t("design.light") : t("design.dark")}</span>
                {selected && <Check className="ml-auto size-4 text-accent" />}
              </div>
              <p className="mt-0.5 text-[0.78rem] leading-snug text-fg-2">{t(`design.desc.${d.id}` as MessageKey)}</p>
              <div className="mt-2 flex gap-1">
                {d.accents.map((c) => (
                  <span key={c} className="size-3 rounded-full" style={{ background: c }} />
                ))}
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-6 border-t border-border/60 pt-3">
        <div className="flex-1">
          <div className="text-fg">{t("design.accentColor")}</div>
          <div className="text-[0.82rem] text-muted">{t("design.accentHint", { name: current.name })}</div>
        </div>
        <div className="flex items-center gap-1.5">
          {current.accents.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={t("design.accent", { color: c })}
              onClick={() => save({ "appearance.accent": c })}
              className={cn("size-6 rounded-full", accent.toLowerCase() === c.toLowerCase() && "ring-2 ring-fg ring-offset-2 ring-offset-bg")}
              style={{ background: c }}
            />
          ))}
          <input
            aria-label={t("design.customAccent")}
            type="color"
            value={accent}
            onChange={(e) => save({ "appearance.accent": e.target.value })}
            className="size-6 cursor-pointer rounded border-0 bg-transparent p-0"
          />
        </div>
      </div>
    </div>
  );
}
