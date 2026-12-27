import type { CSSProperties } from "react";
import type { Environment, Protocol } from "@/types";
import { envMeta } from "@/lib/sessions";

/** The four selectable looks for the protocol icon badges (see settings `appearance.sessionIcons`). */
export type IconStyle = "classic" | "vivid" | "gradient" | "duotone";

/**
 * Fixed brand hue per protocol. Anchored to the colour spec mockups
 * (viz-spec.html). SSH blue, Local green, SFTP cyan, FTP purple, RDP amber,
 * VNC red, Telnet orange, Rlogin teal-green, Serial slate, S3 green-gold.
 */
export const PROTOCOL_HUES: Record<Protocol, string> = {
  ssh: "#5B9CF5",
  local: "#36B879",
  sftp: "#4CC2D1",
  ftp: "#A57CF0",
  rdp: "#E5AD4E",
  vnc: "#E45C68",
  telnet: "#E07A4E",
  rlogin: "#4FB49A",
  serial: "#8B93A3",
  s3: "#7BB662",
};

export const protocolHue = (p: Protocol): string => PROTOCOL_HUES[p] ?? "#8B93A3";

/** The environment accent, for the corner overlay dot and folder tints. */
export const environmentColor = (e: Environment): string => envMeta(e).color;

/**
 * Resolves the container style and glyph colour for a given hue and style.
 * `classic` has no container: callers draw a bare glyph in `glyph`.
 */
export function badgeStyle(hue: string, style: IconStyle): { container?: CSSProperties; glyph: string } {
  switch (style) {
    case "vivid":
      // tinted fill (~16%), full-hue glyph, a faint ring (~30%).
      return {
        container: {
          background: `color-mix(in srgb, ${hue} 16%, transparent)`,
          boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${hue} 30%, transparent)`,
        },
        glyph: hue,
      };
    case "gradient":
      // darker hue -> hue, white glyph, inner hairline + soft shadow.
      return {
        container: {
          background: `linear-gradient(145deg, color-mix(in srgb, ${hue} 55%, #0b0b0d), ${hue})`,
          boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.08), 0 1px 3px rgba(0,0,0,0.4)",
        },
        glyph: "#ffffff",
      };
    case "duotone":
      // saturated tinted bg on near-black, brightened hue glyph (reads on dark designs).
      return {
        container: {
          background: `color-mix(in srgb, ${hue} 24%, #11110f)`,
          boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)",
        },
        glyph: `color-mix(in srgb, ${hue} 76%, #ffffff)`,
      };
    default:
      return { glyph: hue };
  }
}
