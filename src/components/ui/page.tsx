import * as React from "react";
import { cn } from "@/lib/utils";

/** Standard header for full-page views. */
export function PageHeader({
  title,
  description,
  icon,
  actions,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-end gap-3 border-b border-border px-6 py-4", className)}>
      {icon && <div className="mb-0.5 rounded-md bg-panel p-2 text-accent [&_svg]:size-5">{icon}</div>}
      <div className="min-w-0 flex-1">
        <h1 className="text-[1.25rem] font-semibold text-fg">{title}</h1>
        {description && <p className="text-fg-2">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-lg border border-border bg-sidebar", className)} {...props} />;
}

export function StatusDot({ state, className }: { state: "ok" | "warn" | "error" | "idle" | "busy"; className?: string }) {
  return (
    <span
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        state === "ok" && "bg-success",
        state === "warn" && "bg-warning",
        state === "error" && "bg-error",
        state === "idle" && "bg-muted",
        state === "busy" && "animate-pulse bg-warning",
        className,
      )}
    />
  );
}
