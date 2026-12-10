import * as React from "react";
import { Switch as S, Tooltip as T } from "radix-ui";
import { cn, shortcutLabel } from "@/lib/utils";

export function Switch({
  checked,
  onCheckedChange,
  id,
  disabled,
  "aria-label": ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  id?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  return (
    <S.Root
      id={id}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
      aria-label={ariaLabel}
      className="relative h-[18px] w-8 shrink-0 rounded-full border border-border bg-secondary transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent disabled:opacity-50"
    >
      <S.Thumb className="block size-3 translate-x-[2px] rounded-full bg-fg-2 transition-transform data-[state=checked]:translate-x-[15px] data-[state=checked]:bg-white" />
    </S.Root>
  );
}

export function TooltipProvider({ children }: { children: React.ReactNode }) {
  return <T.Provider delayDuration={400}>{children}</T.Provider>;
}

export function Tooltip({
  content,
  shortcut,
  children,
  side = "bottom",
}: {
  content: React.ReactNode;
  shortcut?: string;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={5}
          className="z-50 flex items-center gap-2 rounded border border-border bg-panel px-2 py-1 text-[0.82rem] text-fg shadow-lg"
        >
          {content}
          {shortcut ? <Kbd>{shortcutLabel(shortcut)}</Kbd> : null}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "rounded border border-border bg-secondary px-1 py-px font-mono text-[0.75rem] text-fg-2",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function Badge({
  children,
  color,
  className,
}: {
  children: React.ReactNode;
  color?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] items-center rounded px-1.5 text-[0.72rem] font-semibold tracking-wide uppercase",
        className,
      )}
      style={color ? { color, background: `color-mix(in srgb, ${color} 16%, transparent)` } : undefined}
    >
      {children}
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon ? <div className="text-muted [&_svg]:size-8">{icon}</div> : null}
      <div className="font-medium text-fg">{title}</div>
      {children ? <div className="max-w-sm text-[0.9rem] text-fg-2">{children}</div> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
