import { Check } from "lucide-react";
import { toast } from "sonner";
import { useSettings } from "@/stores/settings";
import { cn } from "@/lib/utils";
import { SessionBadge } from "@/features/sessions/SessionIcon";
import type { IconStyle } from "@/lib/sessionIcons";
import type { Protocol } from "@/types";
import { useT, type MessageKey } from "@/lib/i18n";

const ICON_STYLES: { value: IconStyle; labelKey: MessageKey; hintKey: MessageKey }[] = [
  { value: "classic", labelKey: "icons.classic", hintKey: "icons.classicHint" },
  { value: "vivid", labelKey: "icons.vivid", hintKey: "icons.vividHint" },
  { value: "gradient", labelKey: "icons.gradient", hintKey: "icons.gradientHint" },
  { value: "duotone", labelKey: "icons.duotone", hintKey: "icons.duotoneHint" },
];

const PREVIEW_PROTOCOLS: Protocol[] = ["ssh", "sftp", "rdp"];

/** Settings → Appearance: the colourful session-icon treatment. */
export function SessionIconPicker() {
  const t = useT();
  const value = useSettings((s) => s.values["appearance.sessionIcons"]);
  const update = useSettings((s) => s.update);
  const save = (v: IconStyle) =>
    update({ "appearance.sessionIcons": v }).catch((e) => toast.error(String(e?.message ?? e)));
  return (
    <div role="radiogroup" aria-label={t("icons.group")} className="grid grid-cols-2 gap-3 py-3 sm:grid-cols-4">
      {ICON_STYLES.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={t("icons.name", { name: t(o.labelKey) })}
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
              <span className="font-medium text-fg">{t(o.labelKey)}</span>
              {selected && <Check className="ml-auto size-4 text-accent" />}
            </div>
            <p className="text-[0.75rem] leading-snug text-muted">{t(o.hintKey)}</p>
          </button>
        );
      })}
    </div>
  );
}

type BlockStyle = "flat" | "elevated" | "outlined" | "pill" | "glass";

const BLOCK_STYLES: { value: BlockStyle; labelKey: MessageKey; hintKey: MessageKey }[] = [
  { value: "flat", labelKey: "blocks.flat", hintKey: "blocks.flatHint" },
  { value: "elevated", labelKey: "blocks.elevated", hintKey: "blocks.elevatedHint" },
  { value: "outlined", labelKey: "blocks.outlined", hintKey: "blocks.outlinedHint" },
  { value: "pill", labelKey: "blocks.pill", hintKey: "blocks.pillHint" },
  { value: "glass", labelKey: "blocks.glass", hintKey: "blocks.glassHint" },
];

/** Settings → Appearance: how session rows and home cards are constructed. */
export function BlockStylePicker() {
  const t = useT();
  const value = useSettings((s) => s.values["appearance.blockStyle"]);
  const update = useSettings((s) => s.update);
  const save = (v: BlockStyle) =>
    update({ "appearance.blockStyle": v }).catch((e) => toast.error(String(e?.message ?? e)));
  return (
    <div role="radiogroup" aria-label={t("blocks.group")} className="grid grid-cols-2 gap-3 py-3 sm:grid-cols-5">
      {BLOCK_STYLES.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={t("blocks.name", { name: t(o.labelKey) })}
            onClick={() => save(o.value)}
            className={cn(
              "flex flex-col rounded-md border p-3 text-left transition-colors hover:border-accent/60",
              selected ? "border-accent bg-selected" : "border-border bg-secondary",
            )}
          >
            <div data-block-preview={o.value} className="mb-2 flex flex-col gap-1" aria-hidden>
              <span className="nx-block-swatch" />
              <span className="nx-block-swatch nx-block-swatch--sel" />
            </div>
            <div className="flex w-full items-center gap-1.5">
              <span className="font-medium text-fg">{t(o.labelKey)}</span>
              {selected && <Check className="ml-auto size-4 text-accent" />}
            </div>
            <p className="mt-0.5 text-[0.75rem] leading-snug text-muted">{t(o.hintKey)}</p>
          </button>
        );
      })}
    </div>
  );
}

const HOME_SCREENS: { value: "dashboard" | "launcher" | "zones"; labelKey: MessageKey; hintKey: MessageKey }[] = [
  { value: "dashboard", labelKey: "home.dashboard", hintKey: "home.dashboardHint" },
  { value: "launcher", labelKey: "home.launcher", hintKey: "home.launcherHint" },
  { value: "zones", labelKey: "home.zones", hintKey: "home.zonesHint" },
];

/** Settings → Appearance: which home screen the Dashboard tab shows. */
export function HomePicker() {
  const t = useT();
  const value = useSettings((s) => s.values["appearance.home"]);
  const update = useSettings((s) => s.update);
  const save = (v: "dashboard" | "launcher" | "zones") =>
    update({ "appearance.home": v }).catch((e) => toast.error(String(e?.message ?? e)));
  return (
    <div role="radiogroup" aria-label={t("home.group")} className="grid grid-cols-3 gap-3 py-3">
      {HOME_SCREENS.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={t("home.name", { name: t(o.labelKey) })}
            onClick={() => save(o.value)}
            className={cn(
              "flex flex-col rounded-md border p-3 text-left transition-colors hover:border-accent/60",
              selected ? "border-accent bg-selected" : "border-border bg-secondary",
            )}
          >
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-fg">{t(o.labelKey)}</span>
              {selected && <Check className="ml-auto size-4 text-accent" />}
            </div>
            <p className="mt-0.5 text-[0.78rem] leading-snug text-fg-2">{t(o.hintKey)}</p>
          </button>
        );
      })}
    </div>
  );
}
