// Interface layouts: where the sidebar, tabs and tools sit. Independent of
// the colour design (lib/themes), so any layout works with any design.

export type LayoutId = "studio" | "classic" | "focus" | "vertical" | "mirrored" | "bottom";

export interface LayoutDef {
  id: LayoutId;
  name: string;
  description: string;
  sidebar: "left" | "right";
  /** "rail": icon rail, the full sidebar opens as an overlay on demand. */
  sidebarMode: "full" | "rail";
  tabs: "top" | "bottom" | "sidebar";
  /** Ribbon of large buttons under the title bar (MobaXterm style). */
  ribbon: boolean;
  /** Sessions / Tools side tabs on the sidebar's outer edge. */
  sideTabs: boolean;
  statusBar: boolean;
}

export const LAYOUTS: LayoutDef[] = [
  {
    id: "studio",
    name: "Studio",
    description: "Sessions on the left, tabs on top, tools under the session tree.",
    sidebar: "left",
    sidebarMode: "full",
    tabs: "top",
    ribbon: false,
    sideTabs: false,
    statusBar: true,
  },
  {
    id: "classic",
    name: "Classic",
    description: "A ribbon of large buttons on top and Sessions / Tools side tabs, square corners.",
    sidebar: "left",
    sidebarMode: "full",
    tabs: "top",
    ribbon: true,
    sideTabs: true,
    statusBar: true,
  },
  {
    id: "focus",
    name: "Focus",
    description: "Icon rail only: the session list opens over the terminal when you need it.",
    sidebar: "left",
    sidebarMode: "rail",
    tabs: "top",
    ribbon: false,
    sideTabs: false,
    statusBar: false,
  },
  {
    id: "vertical",
    name: "Vertical tabs",
    description: "Open tabs listed in the sidebar above the sessions; no tab bar.",
    sidebar: "left",
    sidebarMode: "full",
    tabs: "sidebar",
    ribbon: false,
    sideTabs: false,
    statusBar: true,
  },
  {
    id: "mirrored",
    name: "Mirrored",
    description: "Sessions and tools on the right, details panel on the left.",
    sidebar: "right",
    sidebarMode: "full",
    tabs: "top",
    ribbon: false,
    sideTabs: false,
    statusBar: true,
  },
  {
    id: "bottom",
    name: "Bottom tabs",
    description: "Tabs along the bottom edge, like tmux or a spreadsheet.",
    sidebar: "left",
    sidebarMode: "full",
    tabs: "bottom",
    ribbon: false,
    sideTabs: false,
    statusBar: true,
  },
];

export function layoutById(id: string | undefined): LayoutDef {
  return LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[0];
}
