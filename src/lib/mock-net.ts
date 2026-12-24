// Network toolbox and monitoring stand-ins for tests and UI previews only.
// Nothing here touches the network: every result is synthetic and clearly
// derived from the target the user typed.

import type {
  BandwidthEvent,
  LineEvent,
  MonitorEvent,
  MonitorSample,
  MonitorSummary,
  PortEvent,
  Session,
} from "@/types";

type Handler = (args: Record<string, any>) => unknown;
type Chan<T> = { onmessage: (t: T) => void };

let seq = 0;
const uid = (p: string) => `${p}-${(seq++).toString(36)}`;
const timers = new Map<string, ReturnType<typeof setInterval>[]>();
const monitors = new Map<
  string,
  { sessionId: string; last: MonitorSample | null; chan: Chan<MonitorEvent>; statusBar?: boolean }
>();

export function resetMockNet() {
  for (const id of timers.keys()) stopTimers(id);
  monitors.clear();
}

function stopTimers(id: string) {
  for (const t of timers.get(id) ?? []) clearInterval(t);
  timers.delete(id);
}

const fail = (kind: string, message: string): never => {
  throw { kind, message, hostKey: null };
};

function checkHost(h: unknown): string {
  const s = String(h ?? "").trim();
  if (!s || s.length > 253 || /[\s;&|`$<>]/.test(s) || s.startsWith("-"))
    fail("invalid_input", "Enter a valid host name or IP address");
  return s;
}

/** A deterministic pseudo-random stream so demo charts look plausible. */
function wave(seed: number, i: number, base: number, amp: number) {
  return Math.max(
    0,
    base +
      amp * Math.sin((i + seed) / 5) +
      (amp / 2) * Math.sin((i * 7 + seed) / 3),
  );
}

function demoSample(
  session: Session | undefined,
  i: number,
  at: Date,
  prev: MonitorSample | null,
): MonitorSample {
  const seed = (session?.name.length ?? 3) * 3;
  const memTotal = 16_384_000;
  const rx =
    (prev?.net[0]?.rxBytes ?? 9_800_000_000) +
    Math.round(wave(seed, i, 2_400_000, 1_600_000) * 5);
  const tx =
    (prev?.net[0]?.txBytes ?? 3_100_000_000) +
    Math.round(wave(seed + 4, i, 900_000, 600_000) * 5);
  return {
    at: at.toISOString(),
    hostname: session?.name || "demo",
    kernel: "6.8.0-49-generic",
    distro: "Ubuntu 24.04.1 LTS",
    distroId: "ubuntu",
    user: session?.username || "deploy",
    cpus: 8,
    cpuPercent: prev ? Math.min(100, wave(seed, i, 34, 18)) : null,
    memTotalKb: memTotal,
    memAvailableKb: Math.round(memTotal * (0.46 - wave(seed, i, 0.05, 0.04))),
    swapTotalKb: 4_194_300,
    swapFreeKb: 3_870_000,
    load: [
      +wave(seed, i, 2.1, 0.9).toFixed(2),
      +wave(seed, i, 1.8, 0.4).toFixed(2),
      1.52,
    ],
    uptimeSecs: 3_456_000 + i * 5,
    disks: [
      {
        filesystem: "/dev/nvme0n1p2",
        mount: "/",
        totalKb: 245_000_000,
        usedKb: 151_000_000,
      },
      {
        filesystem: "/dev/nvme1n1",
        mount: "/var/lib/postgresql",
        totalKb: 960_000_000,
        usedKb: 812_000_000,
      },
      {
        filesystem: "/dev/nvme0n1p1",
        mount: "/boot/efi",
        totalKb: 524_000,
        usedKb: 6_300,
      },
    ],
    net: [
      {
        iface: "eth0",
        rxBytes: rx,
        txBytes: tx,
        rxRate: prev ? (rx - prev.net[0].rxBytes) / 5 : null,
        txRate: prev ? (tx - prev.net[0].txBytes) / 5 : null,
      },
    ],
    processes: [
      {
        pid: 1287,
        user: "postgres",
        cpu: +wave(seed, i, 14, 8).toFixed(1),
        mem: 18.4,
        command: "postgres: checkpointer",
      },
      {
        pid: 2214,
        user: "www-data",
        cpu: +wave(seed + 2, i, 9, 5).toFixed(1),
        mem: 3.1,
        command: "nginx: worker process",
      },
      {
        pid: 3051,
        user: "app",
        cpu: +wave(seed + 5, i, 7, 4).toFixed(1),
        mem: 9.7,
        command: "node /srv/api/server.js",
      },
      {
        pid: 911,
        user: "root",
        cpu: 0.8,
        mem: 0.6,
        command: "/usr/sbin/sshd -D",
      },
      { pid: 4410, user: "root", cpu: 0.3, mem: 0.4, command: "containerd" },
    ],
  };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function netHandlers(
  sessions: () => Session[],
): Record<string, Handler> {
  return {
    net_run_process: ({ tool, host, count, onEvent }) => {
      const ch = onEvent as Chan<LineEvent>;
      const h =
        tool === "ping" || tool === "traceroute" ? checkHost(host) : null;
      const id = uid("net");
      timers.set(id, []);
      const lines =
        tool === "ping"
          ? [
              `PING ${h} (192.0.2.10) 56(84) bytes of data.`,
              ...Array.from(
                { length: Number(count) || 4 },
                (_, i) =>
                  `64 bytes from 192.0.2.10: icmp_seq=${i + 1} ttl=57 time=${(11 + Math.sin(i) * 2).toFixed(1)} ms`,
              ),
              "",
              `--- ${h} ping statistics ---`,
              `${count || 4} packets transmitted, ${count || 4} received, 0% packet loss`,
            ]
          : tool === "traceroute"
            ? [
                `traceroute to ${h} (192.0.2.10), 30 hops max`,
                " 1  192.168.1.1  0.612 ms",
                " 2  10.10.0.1  4.902 ms",
                " 3  198.51.100.33  9.874 ms",
                " 4  192.0.2.10  11.203 ms",
              ]
            : tool === "routes"
              ? [
                  "default via 192.168.1.1 dev eth0 proto dhcp metric 100",
                  "10.8.0.0/24 dev tun0 proto kernel scope link src 10.8.0.6",
                  "192.168.1.0/24 dev eth0 proto kernel scope link src 192.168.1.42",
                ]
              : [
                  "State   Local Address:Port    Peer Address:Port",
                  "ESTAB   192.168.1.42:52114    203.0.113.10:22",
                  "ESTAB   127.0.0.1:15432       127.0.0.1:41822",
                  "LISTEN  127.0.0.1:1080        0.0.0.0:*",
                ];
      (async () => {
        for (const text of lines) {
          if (!timers.has(id))
            return ch.onmessage({ type: "done", code: null, cancelled: true });
          await delay(tool === "ping" ? 120 : 20);
          ch.onmessage({ type: "line", text });
        }
        timers.delete(id);
        ch.onmessage({ type: "done", code: 0, cancelled: false });
      })();
      return id;
    },
    net_cancel: ({ id }) => {
      const had = timers.has(id);
      stopTimers(id);
      return had;
    },
    net_dns: ({ name, recordType }) => {
      const n = checkHost(name);
      const value: Record<string, string[]> = {
        A: ["192.0.2.10", "192.0.2.11"],
        AAAA: ["2001:db8::10"],
        MX: [`10 mail.${n}.`],
        TXT: ['"v=spf1 -all"'],
        NS: [`ns1.${n}.`, `ns2.${n}.`],
        CNAME: [`edge.${n}.`],
      };
      return {
        query: `${n} ${recordType}`,
        records: (value[recordType] ?? []).map((v) => ({
          recordType,
          ttl: 300,
          value: v,
        })),
        server: "system (192.168.1.1)",
        elapsedMs: 14,
      };
    },
    net_reverse_dns: ({ ip }) => ({
      query: ip,
      records: [
        { recordType: "PTR", ttl: 3600, value: "host-10.example.net." },
      ],
      server: "system (192.168.1.1)",
      elapsedMs: 21,
    }),
    net_port_check: ({ host, ports, onEvent }) => {
      checkHost(host);
      const ch = onEvent as Chan<PortEvent>;
      const list: number[] = [];
      for (const part of String(ports).split(/[, ]+/).filter(Boolean)) {
        const [a, b] = part.split("-").map(Number);
        if (!a || a > 65535 || (b && (b < a || b > 65535)))
          fail("invalid_input", `Invalid port or range: ${part}`);
        for (let p = a; p <= (b || a); p++) list.push(p);
      }
      if (list.length > 1024)
        fail("invalid_input", "At most 1024 ports per check");
      const id = uid("net");
      timers.set(id, []);
      setTimeout(() => {
        let open = 0,
          closed = 0,
          filtered = 0;
        for (const port of list) {
          const state = [22, 80, 443].includes(port)
            ? "open"
            : port % 7 === 0
              ? "filtered"
              : "closed";
          if (state === "open") open++;
          else if (state === "closed") closed++;
          else filtered++;
          ch.onmessage({
            type: "result",
            port,
            state,
            elapsedMs: state === "filtered" ? 2000 : 12,
            address: "192.0.2.10",
          });
        }
        timers.delete(id);
        ch.onmessage({
          type: "done",
          open,
          closed,
          filtered,
          cancelled: false,
          elapsedMs: 2010,
        });
      }, 30);
      return id;
    },
    net_udp_probe: ({ host, port }) => ({
      address: `${checkHost(host)}:${port}`,
      reply: null,
      replyBytes: 0,
      elapsedMs: 3000,
      note: "No reply (UDP gives no confirmation: the port may be open or filtered)",
    }),
    net_whois: ({ query }) => ({
      server: "whois.iana.org",
      text: `domain:       ${String(query).toUpperCase()}\n\norganisation: Example Registry\nstatus:       ACTIVE\n\n(demo data)`,
    }),
    net_local_info: () => ({
      hostname: "ADMIN-WS01",
      interfaces: [
        {
          name: "Ethernet",
          addresses: ["192.168.1.42/24", "fe80::1c2b:9aff:fe31:7d10/64"],
          loopback: false,
        },
        { name: "WireGuard", addresses: ["10.8.0.6/24"], loopback: false },
        {
          name: "Loopback",
          addresses: ["127.0.0.1/8", "::1/128"],
          loopback: true,
        },
      ],
      dnsServers: ["192.168.1.1", "1.1.1.1"],
    }),
    net_public_ip: ({ consent }) =>
      consent === true
        ? "203.0.113.77"
        : fail("invalid_input", "Public IP lookup needs your consent"),
    net_http: ({ request }) => {
      if (!/^https?:\/\/[^\s/]+/.test(request.url))
        fail("invalid_input", "Only http:// and https:// URLs are supported");
      const body = JSON.stringify(
        { status: "ok", version: "2.14.1", uptime: 345600 },
        null,
        2,
      );
      return {
        status: 200,
        reason: "OK",
        version: "HTTP/2.0",
        url: request.url,
        remoteAddr: "192.0.2.10:443",
        headers: [
          ["content-type", "application/json"],
          ["server", "nginx"],
          ["cache-control", "no-store"],
        ],
        body,
        bodyBytes: body.length,
        truncated: false,
        elapsedMs: 87,
      };
    },
    net_tls: ({ host, port }) => {
      const h = checkHost(host);
      return {
        host: h,
        port,
        address: "192.0.2.10:443",
        trusted: true,
        trustError: null,
        protocol: "TLSv1.3",
        cipherSuite: "TLS13_AES_256_GCM_SHA384",
        alpn: "h2",
        elapsedMs: 64,
        chain: [
          {
            subject: `CN=${h}`,
            issuer: "C=US, O=Let's Encrypt, CN=R11",
            serial: "04:a1:9c",
            notBefore: "2026-11-02",
            notAfter: "2027-01-31",
            daysLeft: 52,
            san: [h, `www.${h}`],
            signatureAlgorithm: "sha256WithRSAEncryption",
            publicKey: "EC P-256",
            sha256:
              "3F:9A:11:C2:7B:5E:90:44:DE:01:8A:6C:2B:F0:13:77:A4:5D:E9:62:0C:B8:41:7E:95:3A:D2:66:08:FB:1C:4E",
            isCa: false,
          },
          {
            subject: "C=US, O=Let's Encrypt, CN=R11",
            issuer: "C=US, O=Internet Security Research Group, CN=ISRG Root X1",
            serial: "8a:7d:3e",
            notBefore: "2024-03-13",
            notAfter: "2027-03-12",
            daysLeft: 457,
            san: [],
            signatureAlgorithm: "sha256WithRSAEncryption",
            publicKey: "RSA 2048",
            sha256:
              "59:1E:2A:04:6D:BB:73:C4:02:9F:E1:5A:88:30:6B:D7:14:C9:0A:F2:3E:77:B1:58:C6:20:9D:4F:81:E3:6A:05",
            isCa: true,
          },
        ],
      };
    },
    net_bandwidth: ({ url, maxMb, onEvent }) => {
      if (!/^https?:\/\//.test(String(url)))
        fail("invalid_input", "Only http:// and https:// URLs are supported");
      const ch = onEvent as Chan<BandwidthEvent>;
      const id = uid("net");
      let bytes = 0;
      let ms = 0;
      const t = setInterval(() => {
        ms += 250;
        bytes += 11_500_000;
        const mbps = (bytes * 8) / 1e6 / (ms / 1000);
        if (bytes >= maxMb * 1_048_576) {
          stopTimers(id);
          ch.onmessage({
            type: "done",
            bytes,
            elapsedMs: ms,
            mbps,
            cancelled: false,
            error: null,
          });
        } else ch.onmessage({ type: "progress", bytes, elapsedMs: ms, mbps });
      }, 50);
      timers.set(id, [t]);
      return id;
    },
    monitor_start: ({ sessionId, intervalSecs, onEvent }) => {
      const s = sessions().find((x) => x.id === sessionId);
      if (!s) fail("not_found", "Session not found");
      if (s!.protocol !== "ssh")
        fail("invalid_input", "Monitoring needs an SSH session");
      const ch = onEvent as Chan<MonitorEvent>;
      const id = uid("mon");
      const entry = { sessionId, last: null as MonitorSample | null, chan: ch };
      monitors.set(id, entry);
      let i = 0;
      const push = (at: Date) => {
        entry.last = demoSample(s, i++, at, entry.last);
        ch.onmessage({ type: "sample", sample: entry.last });
      };
      // Demo builds use a short history so charts are not empty on first open.
      const backlog = import.meta.env?.MODE === "test" ? 2 : 60;
      setTimeout(() => {
        for (let k = backlog; k > 0; k--)
          push(new Date(Date.now() - k * intervalSecs * 1000));
      }, 0);
      timers.set(id, [
        setInterval(() => push(new Date()), Math.max(intervalSecs, 1) * 1000),
      ]);
      return id;
    },
    terminal_monitor_start: ({ intervalSecs, onEvent }) => {
      const ch = onEvent as Chan<MonitorEvent>;
      const s = sessions().find((x) => x.protocol === "ssh");
      const id = uid("mon");
      const entry = { sessionId: s?.id ?? "", last: null as MonitorSample | null, chan: ch, statusBar: true };
      monitors.set(id, entry);
      let i = 0;
      const push = () => {
        entry.last = demoSample(s, i++, new Date(), entry.last);
        ch.onmessage({ type: "sample", sample: entry.last });
      };
      setTimeout(() => {
        push();
        push();
      }, 0);
      timers.set(id, [setInterval(push, Math.max(intervalSecs, 1) * 1000)]);
      return id;
    },
    monitor_stop: ({ id }) => {
      const m = monitors.get(id);
      stopTimers(id);
      monitors.delete(id);
      m?.chan.onmessage({ type: "stopped" });
      return !!m;
    },
    backup_list_auto: () => [
      { path: "C:\\Users\\admin\\AppData\\Roaming\\NexTerm\\backups\\auto-2026-12-10.ntbak", bytes: 412_672, modified: new Date(Date.now() - 3_600_000).toISOString(), schemaVersion: 5, sessions: sessions().length, folders: 4, credentials: 3, sshKeys: 2, tunnels: 3, macros: 3 },
      { path: "C:\\Users\\admin\\AppData\\Roaming\\NexTerm\\backups\\auto-2026-12-09.ntbak", bytes: 409_600, modified: new Date(Date.now() - 90_000_000).toISOString(), schemaVersion: 5, sessions: sessions().length, folders: 4, credentials: 3, sshKeys: 2, tunnels: 3, macros: 3 },
    ],
    backup_inspect: ({ path }) => ({ path, bytes: 409_600, modified: null, schemaVersion: 5, sessions: sessions().length, folders: 0, credentials: 0, sshKeys: 0, tunnels: 0, macros: 0 }),
    backup_create: ({ path }) => ({ path, bytes: 409_600, modified: null, schemaVersion: 5, sessions: sessions().length, folders: 0, credentials: 0, sshKeys: 0, tunnels: 0, macros: 0 }),
    backup_restore: ({ path }) => ({ info: { path, bytes: 409_600, modified: null, schemaVersion: 5, sessions: 0, folders: 0, credentials: 0, sshKeys: 0, tunnels: 0, macros: 0 }, restartRequired: true }),
    backup_cancel_restore: () => false,
    full_backup_create: ({ path, destPath }) => ({
      appVersion: "0.4.0",
      createdAt: new Date().toISOString(),
      schemaVersion: 5,
      sessions: sessions().length,
      credentials: 3,
      sshKeys: 2,
      managedKeyFiles: 2,
      path: String(destPath ?? path ?? ""),
    }),
    full_backup_inspect: ({ path, srcPath }) => ({
      appVersion: "0.4.0",
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      schemaVersion: 5,
      sessions: sessions().length,
      credentials: 3,
      sshKeys: 2,
      managedKeyFiles: 2,
      path: String(srcPath ?? path ?? ""),
    }),
    full_backup_restore: ({ path, srcPath }) => ({
      info: {
        appVersion: "0.4.0",
        createdAt: new Date(Date.now() - 86_400_000).toISOString(),
        schemaVersion: 5,
        sessions: sessions().length,
        credentials: 3,
        sshKeys: 2,
        managedKeyFiles: 2,
        path: String(srcPath ?? path ?? ""),
      },
      restartRequired: true,
    }),
    crash_reports_pending: () => [],
    crash_reports_dismiss: () => 0,
    log_frontend_error: () => null,
    monitor_list: (): MonitorSummary[] =>
      [...monitors.entries()].filter(([, m]) => !m.statusBar).map(([id, m]) => ({
        id,
        sessionId: m.sessionId,
        last: m.last,
      })),
  };
}
