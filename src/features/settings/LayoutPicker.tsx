import { Check } from "lucide-react";
import { useDock } from "@/stores/dock";
import { toast } from "sonner";
import { LAYOUTS, layoutById, type LayoutDef } from "@/lib/layouts";
import { useSettings } from "@/stores/settings";
import { cn } from "@/lib/utils";
import { useT, type MessageKey } from "@/lib/i18n";

/** A wireframe of where each region sits in the layout, drawn with theme tokens. */
function Wireframe({ l }: { l: LayoutDef }) {
  const tabs = (
    <div
      className={cn(
        "flex h-[11px] shrink-0 items-center gap-[3px] bg-sidebar px-[4px]",
        l.tabs === "bottom" ? "border-t border-border" : "border-b border-border",
      )}
    >
      <span className="h-[5px] w-[22px] rounded-[1px] bg-accent" />
      <span className="h-[4px] w-[16px] rounded-full bg-muted/60" />
      <span className="h-[4px] w-[12px] rounded-full bg-muted/60" />
    </div>
  );
  const sidebar =
    l.sidebarMode === "rail" ? (
      <div
        className={cn(
          "flex w-[12px] shrink-0 flex-col items-center gap-[4px] bg-sidebar py-[4px]",
          l.sidebar === "right" ? "border-l" : "border-r",
          "border-border",
        )}
      >
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={cn("size-[5px] rounded-[1px]", i === 0 ? "bg-accent" : "bg-muted/70")} />
        ))}
      </div>
    ) : (
      <div
        className={cn(
          "flex w-[30%] shrink-0 bg-sidebar",
          l.sidebar === "right" ? "flex-row-reverse border-l" : "border-r",
          "border-border",
        )}
      >
        {l.sideTabs && (
          <div
            className={cn(
              "flex w-[7px] shrink-0 flex-col gap-[3px] py-[4px]",
              l.sidebar === "right" ? "border-l" : "border-r",
              "border-border",
            )}
          >
            <span className="mx-auto h-[14px] w-[3px] rounded-full bg-accent" />
            <span className="mx-auto h-[12px] w-[3px] rounded-full bg-muted/60" />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-[4px] p-[5px]">
          {l.tabs === "sidebar" && (
            <>
              <span className="h-[6px] w-full rounded-[1px] bg-accent/70" />
              <span className="h-[4px] w-[80%] rounded-full bg-fg-2/60" />
              <span className="mb-[2px] h-px w-full bg-border" />
            </>
          )}
          {[0.75, 0.55, 0.85, 0.6, 0.5].map((w, i) => (
            <span key={i} className="h-[4px] rounded-full bg-muted/70" style={{ width: `${w * 100}%` }} />
          ))}
        </div>
      </div>
    );
  return (
    <div className="flex h-[92px] flex-col overflow-hidden rounded-[5px] border border-border bg-bg" aria-hidden>
      <div className="h-[7px] shrink-0 border-b border-border bg-sidebar" />
      {l.ribbon && (
        <div className="flex h-[12px] shrink-0 items-center gap-[4px] border-b border-border bg-secondary px-[4px]">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <span key={i} className="size-[6px] rounded-[1px] bg-fg-2/60" />
          ))}
        </div>
      )}
      <div className={cn("flex min-h-0 flex-1", l.sidebar === "right" && "flex-row-reverse")}>
        {sidebar}
        <div className="flex min-w-0 flex-1 flex-col">
          {l.tabs === "top" && tabs}
          <div className="flex flex-1 flex-col gap-[4px] p-[5px]">
            <span className="h-[3px] w-[60%] rounded-full bg-success/70" />
            <span className="h-[3px] w-[80%] rounded-full bg-fg-2/50" />
            <span className="h-[3px] w-[45%] rounded-full bg-fg-2/50" />
          </div>
          {l.tabs === "bottom" && tabs}
        </div>
      </div>
      {l.statusBar && <div className="h-[6px] shrink-0 border-t border-border bg-sidebar" />}
    </div>
  );
}

/** Settings → Appearance: where the sidebar, tabs and tools sit. */
export function LayoutPicker() {
  const t = useT();
  const value = useSettings((s) => s.values["appearance.layout"]);
  const update = useSettings((s) => s.update);
  const current = layoutById(value);
  return (
    <div role="radiogroup" aria-label={t("layout.group")} className="grid grid-cols-3 gap-3 py-3">
      {LAYOUTS.map((l) => {
        const selected = l.id === current.id;
        return (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={t("layout.name", { name: l.name })}
            onClick={() => {
              useDock.getState().reset(l);
              update({ "appearance.layout": l.id }).catch((e) => toast.error(String(e?.message ?? e)));
            }}
            className={cn(
              "flex flex-col rounded-md border p-2 text-left transition-colors hover:border-accent/60",
              selected ? "border-accent bg-selected" : "border-border bg-secondary",
            )}
          >
            <Wireframe l={l} />
            <div className="mt-2 flex items-center gap-1.5">
              <span className="font-medium text-fg">{l.name}</span>
              {selected && <Check className="ml-auto size-4 text-accent" />}
            </div>
            <p className="mt-0.5 text-[0.78rem] leading-snug text-fg-2">{t(`layout.desc.${l.id}` as MessageKey)}</p>
          </button>
        );
      })}
    </div>
  );
}
