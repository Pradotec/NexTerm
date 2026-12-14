import { ArrowDownUp, Monitor, MonitorSmartphone, Network, Server, SquareTerminal, Usb, FolderSync } from "lucide-react";
import type { Protocol } from "@/types";
import { cn } from "@/lib/utils";

export function ProtocolIcon({ protocol, className, color }: { protocol: Protocol; className?: string; color?: string | null }) {
  const Icon =
    protocol === "local"
      ? SquareTerminal
      : protocol === "sftp"
        ? FolderSync
        : protocol === "ftp"
          ? ArrowDownUp
          : protocol === "rdp"
          ? Monitor
          : protocol === "vnc"
            ? MonitorSmartphone
            : protocol === "telnet"
              ? Network
              : protocol === "serial"
                ? Usb
                : Server;
  return <Icon className={cn("size-3.5 shrink-0", className)} style={color ? { color } : undefined} />;
}
