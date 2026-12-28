// Pure parser for the Quick-connect omnibar. It turns an ad-hoc connection entry
// such as `root@10.0.0.9:2222` into `{ user, host, port }`, or a machine-readable
// validation error. It has no React/i18n dependency so it can be unit-tested in
// isolation; the UI maps `error` codes to localized messages.
//
// Grammar (whitespace around the whole entry is ignored):
//   entry      := ("ssh" WS | "ssh://")? authority
//   authority  := (user "@")? host (":" port)?
//   host       := bracketed-ipv6 | bare-host
// A bare host with more than one ":" and no brackets is treated as a port-less
// IPv6 literal (e.g. `fe80::1`). Use `[fe80::1]:22` to give such a host a port.

export interface QuickConnectTarget {
  user: string;
  host: string;
  port: number;
}

export type QuickConnectError = "empty" | "missingUser" | "invalidPort" | "invalidHost";

export type QuickConnectResult = { ok: true; value: QuickConnectTarget } | { ok: false; error: QuickConnectError };

export interface QuickConnectOptions {
  /** Used when the entry omits `user@`. When absent and no user is typed, the
   *  entry is rejected with `missingUser`. */
  defaultUser?: string | null;
  /** Used when the entry omits `:port`. Defaults to 22 (SSH). */
  defaultPort?: number;
}

// Hostnames and IPv4; no spaces or shell metacharacters (mirrors the session
// editor's host validation). IPv6 literals are validated separately.
const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const IPV6_RE = /^[0-9A-Fa-f:.]+$/;

function parsePort(raw: string, out: { port: number }): boolean {
  if (!/^\d{1,5}$/.test(raw)) return false;
  const n = Number(raw);
  if (n < 1 || n > 65535) return false;
  out.port = n;
  return true;
}

export function parseQuickConnect(raw: string, opts: QuickConnectOptions = {}): QuickConnectResult {
  const defaultPort = opts.defaultPort ?? 22;
  let s = raw.trim();
  if (!s) return { ok: false, error: "empty" };

  // Strip an optional leading `ssh://` scheme or `ssh ` command word. The command
  // word is only removed when followed by whitespace or the end of the entry, so a
  // real host such as `ssh.example.com` or `sshgateway` keeps its leading "ssh".
  s = s.replace(/^ssh:\/\//i, "");
  s = s.replace(/^ssh(?=\s|$)\s*/i, "").trim();
  if (!s) return { ok: false, error: "empty" };

  // Split off an optional `user@` prefix (last @, so passwords are not expected
  // but an @ in a username is tolerated by taking the final separator).
  let user = (opts.defaultUser ?? "").trim();
  const at = s.lastIndexOf("@");
  if (at >= 0) {
    user = s.slice(0, at).trim();
    s = s.slice(at + 1).trim();
  }
  if (!user) return { ok: false, error: "missingUser" };

  let host = s;
  const port = { port: defaultPort };

  if (host.startsWith("[")) {
    // Bracketed IPv6, optionally `]:port`.
    const close = host.indexOf("]");
    if (close < 0) return { ok: false, error: "invalidHost" };
    const inner = host.slice(1, close);
    const rest = host.slice(close + 1);
    if (rest) {
      if (!rest.startsWith(":") || !parsePort(rest.slice(1), port)) return { ok: false, error: "invalidPort" };
    }
    host = inner;
    if (!host || !IPV6_RE.test(host) || !host.includes(":")) return { ok: false, error: "invalidHost" };
  } else {
    const colons = (host.match(/:/g) ?? []).length;
    if (colons === 1) {
      const idx = host.indexOf(":");
      const portRaw = host.slice(idx + 1);
      if (!parsePort(portRaw, port)) return { ok: false, error: "invalidPort" };
      host = host.slice(0, idx);
    } else if (colons > 1) {
      // Bare IPv6 literal with no port.
      if (!IPV6_RE.test(host)) return { ok: false, error: "invalidHost" };
      return { ok: true, value: { user, host, port: port.port } };
    }
    if (!host) return { ok: false, error: "invalidHost" };
    if (!HOST_RE.test(host)) return { ok: false, error: "invalidHost" };
  }

  return { ok: true, value: { user, host, port: port.port } };
}
