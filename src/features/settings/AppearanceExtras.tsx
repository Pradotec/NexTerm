import { Check } from "lucide-react";
import { toast } from "sonner";
import { useSettings } from "@/stores/settings";
import { cn } from "@/lib/utils";
import { SessionBadge } from "@/features/sessions/SessionIcon";
import type { IconStyle } from "@/lib/sessionIcons";
import type { Protocol } from "@/types";

const ICON_STYLES: { value: IconStyle; label: string; hint: string }[] = [
  { value: "classic", label: "Classic", hint: "Bare glyph, no tile" },
  { value: "vivid", label: "Vivid", hint: "Tinted fill + ring" },
  { value: "gradient", label: "Gradient", hint: "Filled, white glyph" },
  { value: "duotone", label: "Duotone", hint: "Deep tile, bright glyph" },
];

const PREVIEW_PROTOCOLS: Protocol[] = ["ssh", "sftp", "rdp"];

/** Settings → Appearance: the colourful session-icon treatment. */
export function SessionIconPicker() {
  const value = useSettings((s) => s.values["appearance.sessionIcons"]);
  const update = useSettings((s) => s.update);
  const save = (v: IconStyle) =>
    update({ "appearance.sessionIcons": v }).catch((e) => toast.error(String(e?.message ?? e)));
  return (
    <div role="radiogroup" aria-label="Session icons" className="grid grid-cols-2 gap-3 py-3 sm:grid-cols-4">
      {ICON_STYLES.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`Session icons ${o.label}`}
            onClick={() => save(o.value)}
            className={cn(
              "flex flex-col items-start gap-2 rounded-md border p-3 text-left transition-colors hover:border-accent/60",
              selected ? "border-accent bg-selected" : "border-border bg-secondary",
            )}
          >
            <div className="flex items-center gap-1.5">
              {PREVIEW_PROTOCOLS.map((p) => (
                <SessionBadge key={p} protocol={p} size={26} styleOverride={o.value} />
              ))}
            </div>
            <div className="flex w-full items-center gap-1.5">
              <span className="font-medium text-fg">{o.label}</span>
              {selected && <Check className="ml-auto size-4 text-accent" />}
            </div>
            <p className="text-[0.75rem] leading-snug text-muted">{o.hint}</p>
          </button>
        );
      })}
    </div>
  );
}

const HOME_SCREENS: { value: "dashboard" | "launcher" | "zones"; label: string; hint: string }[] = [
  { value: "dashboard", label: "Dashboard", hint: "Widgets & activity overview" },
  { value: "launcher", label: "Launcher", hint: "Colourful session cards by environment" },
  { value: "zones", label: "Zones", hint: "One column per environment" },
];

/** Settings → Appearance: which home screen the Dashboard tab shows. */
export function HomePicker() {
  const value = useSettings((s) => s.values["appearance.home"]);
  const update = useSettings((s) => s.update);
  const save = (v: "dashboard" | "launcher" | "zones") =>
    update({ "appearance.home": v }).catch((e) => toast.error(String(e?.message ?? e)));
  return (
    <div role="radiogroup" aria-label="Home screen" className="grid grid-cols-3 gap-3 py-3">
      {HOME_SCREENS.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`Home screen ${o.label}`}
            onClick={() => save(o.value)}
            className={cn(
              "flex flex-col rounded-md border p-3 text-left transition-colors hover:border-accent/60",
              selected ? "border-accent bg-selected" : "border-border bg-secondary",
            )}
          >
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-fg">{o.label}</span>
              {selected && <Check className="ml-auto size-4 text-accent" />}
            </div>
            <p className="mt-0.5 text-[0.78rem] leading-snug text-fg-2">{o.hint}</p>
          </button>
        );
      })}
    </div>
  );
}
