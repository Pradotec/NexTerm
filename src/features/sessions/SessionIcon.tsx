import { ArrowDownUp, Database, Monitor, MonitorSmartphone, Network, Server, SquareTerminal, TerminalSquare, Usb, FolderSync } from "lucide-react";
import type { Environment, Protocol } from "@/types";
import { cn } from "@/lib/utils";
import { useSettings } from "@/stores/settings";
import { badgeStyle, environmentColor, protocolHue, type IconStyle } from "@/lib/sessionIcons";

export function ProtocolIcon({ protocol, className, color }: { protocol: Protocol; className?: string; color?: string | null }) {
  const Icon =
    protocol === "local"
      ? SquareTerminal
      : protocol === "sftp"
        ? FolderSync
        : protocol === "ftp"
          ? ArrowDownUp
          : protocol === "s3"
          ? Database
          : protocol === "rdp"
          ? Monitor
          : protocol === "vnc"
            ? MonitorSmartphone
            : protocol === "telnet"
              ? Network
              : protocol === "rlogin"
                ? TerminalSquare
                : protocol === "serial"
                  ? Usb
                  : Server;
  return <Icon className={cn("size-3.5 shrink-0", className)} style={color ? { color } : undefined} />;
}

/**
 * A rounded-square icon tile whose depth depends on the chosen icon style.
 * `classic` renders a bare, hue-coloured glyph (nothing new); the other styles
 * draw a coloured container. An optional corner dot carries the environment.
 */
export function IconBadge({
  hue,
  style,
  size = 24,
  cornerColor,
  children,
  className,
}: {
  hue: string;
  style: IconStyle;
  size?: number;
  /** Environment overlay dot colour; omit for no dot. */
  cornerColor?: string | null;
  /** A single svg glyph; it inherits the badge's glyph colour via currentColor. */
  children: React.ReactNode;
  className?: string;
}) {
  const { container, glyph } = badgeStyle(hue, style);
  const glyphPx = Math.round(size * 0.52);

  if (style === "classic") {
    return (
      <span className={cn("inline-grid shrink-0 place-items-center", className)} style={{ color: hue }}>
        {children}
      </span>
    );
  }
  return (
    <span
      data-icon-style={style}
      className={cn("relative inline-grid shrink-0 place-items-center rounded-[6px]", className)}
      style={{ width: size, height: size, color: glyph, ...container }}
    >
      <span className="grid place-items-center [&>svg]:size-full" style={{ width: glyphPx, height: glyphPx }}>
        {children}
      </span>
      {cornerColor && (
        <span
          className="nx-env-dot absolute -right-0.5 -bottom-0.5 rounded-full"
          style={{ width: 7, height: 7, background: cornerColor, boxShadow: "0 0 0 1.5px var(--nx-sidebar)" }}
        />
      )}
    </span>
  );
}

/**
 * Protocol icon for a session. Honours the `appearance.sessionIcons` setting
 * unless `styleOverride` is given (used for the Settings live previews).
 */
export function SessionBadge({
  protocol,
  environment,
  size = 24,
  showEnv = false,
  styleOverride,
  className,
}: {
  protocol: Protocol;
  environment?: Environment;
  size?: number;
  /** Draw the environment overlay dot (session rows); off for protocol-only pickers. */
  showEnv?: boolean;
  styleOverride?: IconStyle;
  className?: string;
}) {
  const setting = useSettings((s) => s.values["appearance.sessionIcons"]);
  const style = styleOverride ?? setting;
  const hue = protocolHue(protocol);
  if (style === "classic") {
    return <ProtocolIcon protocol={protocol} color={hue} className={className} />;
  }
  return (
    <IconBadge
      hue={hue}
      style={style}
      size={size}
      cornerColor={showEnv && environment ? environmentColor(environment) : null}
      className={className}
    >
      <ProtocolIcon protocol={protocol} className="size-full" />
    </IconBadge>
  );
}
