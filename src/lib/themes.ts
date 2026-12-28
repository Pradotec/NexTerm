// NexTerm designs: each one sets the whole interface palette, the terminal
// colours and the editor colours. The accent can be changed on top of any
// design; `accents[0]` is the design's own accent.

export type DesignId = "nexterm" | "midnight" | "graphite" | "ember" | "forest" | "hive" | "timon" | "timon-light" | "paper";

export interface TerminalPalette {
  foreground: string;
  /** 16 ANSI colours: black, red, green, yellow, blue, magenta, cyan, white, then the bright ones. */
  ansi: [string, string, string, string, string, string, string, string, string, string, string, string, string, string, string, string];
}

export interface Design {
  id: DesignId;
  name: string;
  description: string;
  mode: "dark" | "light";
  ui: {
    bg: string;
    sidebar: string;
    secondary: string;
    panel: string;
    border: string;
    text: string;
    text2: string;
    muted: string;
    success: string;
    warning: string;
    error: string;
    chart2: string;
  };
  accents: string[];
  terminal: TerminalPalette;
}

export const DESIGNS: Design[] = [
  {
    id: "nexterm",
    name: "NexTerm",
    description: "The reference dark theme: blue-grey, calm and dense.",
    mode: "dark",
    ui: {
      bg: "#101216",
      sidebar: "#15191F",
      secondary: "#1B2028",
      panel: "#202630",
      border: "#303844",
      text: "#E8EDF3",
      text2: "#9BA7B5",
      muted: "#657181",
      success: "#36B879",
      warning: "#E5AD4E",
      error: "#E45C68",
      chart2: "#C97A30",
    },
    accents: ["#5B9CF5", "#36B879", "#A57CF0", "#E5AD4E", "#E45C68", "#4CC2D1"],
    terminal: {
      foreground: "#E8EDF3",
      ansi: ["#1B2028", "#E45C68", "#36B879", "#E5AD4E", "#5B9CF5", "#C27FE8", "#4CC2D1", "#C9D1DB",
        "#657181", "#F07A85", "#5ED39A", "#F2C46F", "#82B6FA", "#D6A2F2", "#76D6E2", "#F2F5F8"],
    },
  },
  {
    id: "midnight",
    name: "Midnight",
    description: "Deep navy with cyan highlights, for long night shifts.",
    mode: "dark",
    ui: {
      bg: "#0B0F1A",
      sidebar: "#0F1422",
      secondary: "#151B2C",
      panel: "#1A2236",
      border: "#27314A",
      text: "#E6ECF7",
      text2: "#96A3BE",
      muted: "#5E6B87",
      success: "#3FC98A",
      warning: "#EBC06A",
      error: "#F06C7A",
      chart2: "#B48CF2",
    },
    accents: ["#4CC2D1", "#6AA6FF", "#8B7CF6", "#3FC98A", "#F07AB0", "#EBC06A"],
    terminal: {
      foreground: "#E6ECF7",
      ansi: ["#151B2C", "#F06C7A", "#3FC98A", "#EBC06A", "#6AA6FF", "#B48CF2", "#4CC2D1", "#C8D2E6",
        "#5E6B87", "#FF8E99", "#6BDDA8", "#F5D48E", "#93BEFF", "#CBAAF7", "#7AD8E3", "#F2F6FC"],
    },
  },
  {
    id: "graphite",
    name: "Graphite",
    description: "Neutral greys without any tint, close to Windows 11 dark.",
    mode: "dark",
    ui: {
      bg: "#1A1A1A",
      sidebar: "#202020",
      secondary: "#272727",
      panel: "#2D2D2D",
      border: "#3B3B3B",
      text: "#EDEDED",
      text2: "#A8A8A8",
      muted: "#737373",
      success: "#6CCB5F",
      warning: "#F2C55C",
      error: "#F1707A",
      chart2: "#FF9F5A",
    },
    accents: ["#60CDFF", "#4D9BFF", "#6CCB5F", "#FF9F5A", "#F1707A", "#C3A6FF"],
    terminal: {
      foreground: "#EDEDED",
      ansi: ["#2D2D2D", "#F1707A", "#6CCB5F", "#F2C55C", "#60A8FF", "#C792EA", "#56C8D8", "#CCCCCC",
        "#767676", "#FF9AA2", "#92DC86", "#FFD97A", "#8CC2FF", "#DDB2F5", "#85DCE6", "#F5F5F5"],
    },
  },
  {
    id: "ember",
    name: "Ember",
    description: "Warm charcoal and amber, easy on the eyes in dim rooms.",
    mode: "dark",
    ui: {
      bg: "#16110E",
      sidebar: "#1C1612",
      secondary: "#241D18",
      panel: "#2B231D",
      border: "#3D322A",
      text: "#F3EAE2",
      text2: "#BBA999",
      muted: "#85725F",
      success: "#A3C46E",
      warning: "#F0B44A",
      error: "#E8644F",
      chart2: "#7FC8B5",
    },
    accents: ["#F0A34A", "#E8794A", "#D9C27A", "#7FC8A9", "#E45C68", "#C99BE0"],
    terminal: {
      foreground: "#F3EAE2",
      ansi: ["#2B231D", "#E8644F", "#A3C46E", "#F0B44A", "#7AA6D6", "#D08BB8", "#7FC8B5", "#D8CABD",
        "#85725F", "#F58A76", "#BDD891", "#F7CB78", "#9DC0E6", "#E2AACD", "#A1DACB", "#F8F0E8"],
    },
  },
  {
    id: "forest",
    name: "Forest",
    description: "Dark green-grey with mint accents, low contrast glare.",
    mode: "dark",
    ui: {
      bg: "#0F1513",
      sidebar: "#131B18",
      secondary: "#19231F",
      panel: "#1E2A25",
      border: "#2C3B34",
      text: "#E4EEE9",
      text2: "#98AFA4",
      muted: "#627A6F",
      success: "#5CC98E",
      warning: "#D9C46A",
      error: "#E0707A",
      chart2: "#D9C46A",
    },
    accents: ["#4FBF8A", "#8FD16A", "#4CC2D1", "#D9C46A", "#E0868C", "#9DB4FF"],
    terminal: {
      foreground: "#E4EEE9",
      ansi: ["#1E2A25", "#E0707A", "#5CC98E", "#D9C46A", "#6FA8DC", "#B994D9", "#5BC4BB", "#C9D8D0",
        "#627A6F", "#F0949C", "#84DDAA", "#E8D78F", "#95C2E9", "#D0B3E6", "#85D7D0", "#F0F6F3"],
    },
  },
  {
    id: "hive",
    name: "Hive",
    description: "Near-black surfaces with a honey-gold accent, in the spirit of a database studio.",
    mode: "dark",
    ui: {
      bg: "#191919",
      sidebar: "#121212",
      secondary: "#1F1F1F",
      panel: "#202020",
      border: "#2E2E2E",
      text: "#ECECEC",
      text2: "#A6A6A6",
      muted: "#767676",
      success: "#3FB950",
      warning: "#E3A008",
      error: "#F0544F",
      chart2: "#FF7A45",
    },
    accents: ["#F5C518", "#FF7A45", "#F0544F", "#3FB950", "#39C5BB", "#539BF5"],
    terminal: {
      foreground: "#ECECEC",
      ansi: ["#2A2A2A", "#F0544F", "#3FB950", "#F5C518", "#539BF5", "#B083F0", "#39C5BB", "#C9C9C9",
        "#767676", "#FF6B66", "#56D364", "#FFD438", "#6CB0FF", "#C9A0FF", "#56D4CA", "#F2F2F2"],
    },
  },
  {
    id: "timon",
    name: "Timon",
    description: "Warm dark surfaces with a peach-champagne accent, calm rounded islands.",
    mode: "dark",
    ui: {
      bg: "#171310",
      sidebar: "#1D1813",
      secondary: "#241E18",
      panel: "#2A231C",
      border: "#3A2F25",
      text: "#F4ECE4",
      text2: "#C6B6A6",
      muted: "#93806D",
      success: "#9CC27A",
      warning: "#E8B761",
      error: "#E8705F",
      chart2: "#D98E5C",
    },
    accents: ["#F9BB91", "#E8B761", "#E8705F", "#9CC27A", "#7FC8C0", "#C7A2E0"],
    terminal: {
      foreground: "#F4ECE4",
      ansi: ["#2A231C", "#E8705F", "#9CC27A", "#E8B761", "#86B6D9", "#C7A2E0", "#7FC8C0", "#D8CBBD",
        "#93806D", "#F28A79", "#B3D694", "#F2C97D", "#9EC6E6", "#D6B8ED", "#9BD8D1", "#F7EFE7"],
    },
  },
  {
    id: "timon-light",
    name: "Timon Light",
    description: "Calm low-saturation beige with a copper-apricot accent and softly raised cards.",
    mode: "light",
    ui: {
      bg: "#F2ECE4",
      sidebar: "#E9E1D6",
      secondary: "#FBF7F1",
      panel: "#FDFAF5",
      border: "#D8CCBD",
      text: "#2A211A",
      text2: "#5C4F42",
      muted: "#83735F",
      success: "#4C7A2E",
      warning: "#9A6A16",
      error: "#C0392B",
      chart2: "#B4683F",
    },
    accents: ["#AF6238", "#A06A1E", "#C0392B", "#4C7A2E", "#2C7F86", "#7C4DB8"],
    terminal: {
      foreground: "#2A211A",
      ansi: ["#2A211A", "#C0392B", "#4C7A2E", "#9A6A16", "#2F6BB0", "#8250C0", "#1F7A80", "#6E6052",
        "#83735F", "#A82E22", "#3D6726", "#875C12", "#255A96", "#6E42A6", "#1A686D", "#4A3F35"],
    },
  },
  {
    id: "paper",
    name: "Paper",
    description: "Bright and crisp light theme for daylight and screen sharing.",
    mode: "light",
    ui: {
      bg: "#F6F7F9",
      sidebar: "#ECEEF2",
      secondary: "#FFFFFF",
      panel: "#FFFFFF",
      border: "#D5DAE1",
      text: "#161B22",
      text2: "#4A5563",
      muted: "#7D8794",
      success: "#1A7F37",
      warning: "#9A6700",
      error: "#CF222E",
      chart2: "#B8641E",
    },
    accents: ["#2E74DE", "#0F8A8A", "#7C4DDB", "#1A7F37", "#C2410C", "#BE185D"],
    terminal: {
      foreground: "#1F2328",
      ansi: ["#1F2328", "#CF222E", "#1A7F37", "#9A6700", "#0969DA", "#8250DF", "#1B7C83", "#6E7781",
        "#57606A", "#A40E26", "#24923F", "#A87600", "#1A7FE8", "#9061F0", "#2A8599", "#7A838D"],
    },
  },
];

const BY_ID = new Map(DESIGNS.map((d) => [d.id, d]));

export function designById(id: string): Design {
  // "dark" / "light" are the values used before designs existed.
  if (id === "light") return BY_ID.get("paper")!;
  return BY_ID.get(id as DesignId) ?? BY_ID.get("nexterm")!;
}

/** The design in effect: the chosen one, or Paper when following a light OS theme. */
export function resolveDesign(theme: string, followSystem: boolean, prefersDark: boolean): Design {
  const follow = followSystem || theme === "system";
  if (follow && !prefersDark) return BY_ID.get("paper")!;
  const chosen = designById(theme === "system" ? "nexterm" : theme);
  if (follow && chosen.mode === "light") return BY_ID.get("nexterm")!;
  return chosen;
}

export function prefersDarkScheme(): boolean {
  return typeof window === "undefined" || !window.matchMedia
    ? true
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** CSS custom properties for a design (the accent is set separately). */
export function designVariables(d: Design): Record<string, string> {
  const u = d.ui;
  return {
    "--nx-bg": u.bg,
    "--nx-sidebar": u.sidebar,
    "--nx-secondary": u.secondary,
    "--nx-panel": u.panel,
    "--nx-border": u.border,
    "--nx-text": u.text,
    "--nx-text-2": u.text2,
    "--nx-muted": u.muted,
    "--nx-success": u.success,
    "--nx-warning": u.warning,
    "--nx-error": u.error,
    "--nx-chart-1": "var(--nx-accent)",
    "--nx-chart-2": u.chart2,
    "--nx-hover": d.mode === "light" ? "rgba(0, 0, 0, 0.045)" : "rgba(255, 255, 255, 0.05)",
    "--nx-selected": "color-mix(in srgb, var(--nx-accent) 14%, transparent)",
  };
}
