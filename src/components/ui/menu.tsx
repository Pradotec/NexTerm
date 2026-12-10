import * as React from "react";
import { ContextMenu as CM, DropdownMenu as DM } from "radix-ui";
import { cn, shortcutLabel } from "@/lib/utils";

const contentClass =
  "z-50 min-w-[190px] overflow-hidden rounded-md border border-border bg-panel p-1 text-[0.92rem] text-fg shadow-xl";
const itemClass =
  "relative flex h-7 cursor-default items-center gap-2 rounded px-2 outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-selected [&_svg]:size-3.5 [&_svg]:text-fg-2";

export interface MenuEntry {
  label?: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  separator?: boolean;
  items?: MenuEntry[];
}

function renderEntries(entries: MenuEntry[], M: typeof CM | typeof DM): React.ReactNode {
  return entries.map((e, i) => {
    if (e.separator) return <M.Separator key={i} className="my-1 h-px bg-border" />;
    if (e.items) {
      return (
        <M.Sub key={i}>
          <M.SubTrigger className={itemClass}>
            {e.icon}
            <span className="flex-1">{e.label}</span>›
          </M.SubTrigger>
          <M.Portal>
            <M.SubContent className={contentClass}>{renderEntries(e.items, M)}</M.SubContent>
          </M.Portal>
        </M.Sub>
      );
    }
    return (
      <M.Item
        key={i}
        disabled={e.disabled}
        onSelect={e.onSelect}
        className={cn(itemClass, e.danger && "text-error [&_svg]:text-error")}
      >
        {e.icon}
        <span className="flex-1">{e.label}</span>
        {e.shortcut ? <span className="text-[0.78rem] text-muted">{shortcutLabel(e.shortcut)}</span> : null}
      </M.Item>
    );
  });
}

export function ContextMenu({ entries, children }: { entries: MenuEntry[]; children: React.ReactNode }) {
  return (
    <CM.Root>
      <CM.Trigger asChild>{children}</CM.Trigger>
      <CM.Portal>
        <CM.Content className={contentClass}>{renderEntries(entries, CM)}</CM.Content>
      </CM.Portal>
    </CM.Root>
  );
}

export function DropdownMenu({
  entries,
  children,
  align = "start",
}: {
  entries: MenuEntry[];
  children: React.ReactNode;
  align?: "start" | "end" | "center";
}) {
  return (
    <DM.Root>
      <DM.Trigger asChild>{children}</DM.Trigger>
      <DM.Portal>
        <DM.Content align={align} sideOffset={4} className={contentClass}>
          {renderEntries(entries, DM)}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
