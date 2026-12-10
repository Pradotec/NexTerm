import { Network } from "lucide-react";
import type { ViewKind } from "@/stores/workspace";

const INFO: Partial<Record<ViewKind, { title: string; icon: React.ReactNode; phase: string; items: string[] }>> = {
  "network-tools": {
    title: "Network toolbox",
    icon: <Network />,
    phase: "Phase 6",
    items: ["Ping, traceroute, DNS / reverse DNS", "TCP port check (explicit target only)", "TLS certificate inspection", "HTTP request tester"],
  },
};

/** Honest placeholder for modules on the roadmap — nothing here pretends to work. */
export function PlannedView({ kind }: { kind: ViewKind }) {
  const info = INFO[kind];
  if (!info) return null;
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="w-full max-w-md rounded-lg border border-border bg-sidebar p-6">
        <div className="flex items-center gap-3 text-accent [&_svg]:size-6">
          {info.icon}
          <h1 className="text-[1.2rem] font-semibold text-fg">{info.title}</h1>
          <span className="ml-auto rounded bg-secondary px-2 py-0.5 text-[0.78rem] text-fg-2">{info.phase}</span>
        </div>
        <p className="mt-3 text-fg-2">This module is on the roadmap and not available in this build. Planned capabilities:</p>
        <ul className="mt-3 list-inside list-disc space-y-1 text-fg-2">
          {info.items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
