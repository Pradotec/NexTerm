import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDownUp,
  Copy,
  Gauge,
  Globe,
  Loader2,
  Lock,
  Network,
  Play,
  Radar,
  Route,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Square,
  Waypoints,
  Wifi,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { writeClipboard } from "@/lib/clipboard";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/misc";
import { Card, PageHeader } from "@/components/ui/page";
import { confirmDialog } from "@/components/ui/prompt";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/features/sftp/fs";
import type {
  CertInfo,
  DnsResult,
  HttpResponse,
  LocalNetwork,
  PortResult,
  TlsReport,
  UdpResult,
} from "@/types";

type ToolId =
  | "ping"
  | "traceroute"
  | "dns"
  | "reverse"
  | "ports"
  | "udp"
  | "whois"
  | "local"
  | "routes"
  | "connections"
  | "http"
  | "tls"
  | "bandwidth";

const TOOLS: {
  id: ToolId;
  label: string;
  icon: React.ReactNode;
  group: string;
}[] = [
  { id: "ping", label: "Ping", icon: <Activity />, group: "Reachability" },
  {
    id: "traceroute",
    label: "Traceroute",
    icon: <Route />,
    group: "Reachability",
  },
  {
    id: "ports",
    label: "TCP port check",
    icon: <Radar />,
    group: "Reachability",
  },
  {
    id: "udp",
    label: "UDP probe",
    icon: <ArrowDownUp />,
    group: "Reachability",
  },
  { id: "dns", label: "DNS lookup", icon: <Search />, group: "Names" },
  { id: "reverse", label: "Reverse DNS", icon: <Workflow />, group: "Names" },
  { id: "whois", label: "WHOIS", icon: <Globe />, group: "Names" },
  { id: "http", label: "HTTP request", icon: <Server />, group: "Web" },
  { id: "tls", label: "TLS certificate", icon: <Lock />, group: "Web" },
  { id: "bandwidth", label: "Bandwidth test", icon: <Gauge />, group: "Web" },
  { id: "local", label: "This computer", icon: <Wifi />, group: "Local" },
  { id: "routes", label: "Route table", icon: <Waypoints />, group: "Local" },
  {
    id: "connections",
    label: "TCP connections",
    icon: <Network />,
    group: "Local",
  },
];

/** Recent targets per tool, kept on this computer only. */
function useRecent(tool: string): [string[], (v: string) => void] {
  const key = `nexterm.net.recent.${tool}`;
  const [list, setList] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "[]");
    } catch {
      return [];
    }
  });
  const add = (v: string) => {
    const next = [v, ...list.filter((x) => x !== v)].slice(0, 10);
    setList(next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  return [list, add];
}

function TargetInput({
  tool,
  value,
  onChange,
  placeholder,
  label = "Target",
}: {
  tool: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label?: string;
}) {
  const [recent] = useRecent(tool);
  return (
    <Field label={label} htmlFor={`net-${tool}`}>
      <Input
        id={`net-${tool}`}
        list={`net-${tool}-recent`}
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
      />
      <datalist id={`net-${tool}-recent`}>
        {recent.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
    </Field>
  );
}

function CopyButton({ text }: { text: string }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={!text}
      onClick={() => writeClipboard(text).then(() => toast.success("Copied"))}
    >
      <Copy /> Copy
    </Button>
  );
}

function Output({
  text,
  busy,
  empty = "Results appear here.",
}: {
  text: string;
  busy?: boolean;
  empty?: string;
}) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return (
    <Card className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center border-b border-border px-3 py-1.5 text-[0.82rem] text-fg-2">
        {busy && <Loader2 className="mr-2 size-3.5 animate-spin" />}
        Output
        <span className="ml-auto">
          <CopyButton text={text} />
        </span>
      </div>
      <pre
        ref={ref}
        data-testid="net-output"
        className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[0.8rem] whitespace-pre-wrap text-fg"
      >
        {text || <span className="text-muted">{empty}</span>}
      </pre>
    </Card>
  );
}

/** Ping, traceroute, route table, TCP connections: system programs, streamed. */
function ProcessTool({
  tool,
}: {
  tool: "ping" | "traceroute" | "routes" | "connections";
}) {
  const needsHost = tool === "ping" || tool === "traceroute";
  const [host, setHost] = useState("");
  const [count, setCount] = useState(4);
  const [out, setOut] = useState("");
  const [run, setRun] = useState<string | null>(null);
  const [, addRecent] = useRecent(tool);
  const start = async () => {
    if (needsHost && !host.trim())
      return toast.error("Enter a host name or IP address");
    setOut("");
    try {
      let id: string | null = null;
      id = await api.netRunProcess(
        tool,
        needsHost ? host.trim() : null,
        tool === "ping" ? count : null,
        (e) => {
          if (e.type === "line") setOut((o) => o + e.text + "\n");
          else if (e.type === "done") {
            setRun(null);
            setOut(
              (o) =>
                o +
                (e.cancelled
                  ? "\n— cancelled —\n"
                  : e.code && e.code !== 0
                    ? `\n— exited with code ${e.code} —\n`
                    : ""),
            );
          } else setOut((o) => `${o}\n${e.message}\n`);
        },
      );
      setRun(id);
      if (needsHost) addRecent(host.trim());
    } catch (e) {
      setOut(toAppError(e).message);
    }
  };
  return (
    <div className="flex h-full flex-col gap-3">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!run) start();
        }}
      >
        {needsHost && (
          <div className="max-w-md flex-1">
            <TargetInput
              tool={tool}
              value={host}
              onChange={setHost}
              placeholder="example.com or 10.0.0.1"
            />
          </div>
        )}
        {tool === "ping" && (
          <Field label="Count" htmlFor="ping-count">
            <Input
              id="ping-count"
              type="number"
              min={1}
              max={100}
              className="w-20"
              value={count}
              onChange={(e) => setCount(Number(e.target.value) || 4)}
            />
          </Field>
        )}
        {run ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => api.netCancel(run)}
          >
            <Square /> Stop
          </Button>
        ) : (
          <Button type="submit">
            <Play /> {needsHost ? "Run" : "Show"}
          </Button>
        )}
      </form>
      <Output text={out} busy={!!run} />
    </div>
  );
}

function DnsRecords({ r }: { r: DnsResult }) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-[0.82rem] text-fg-2">
        <span className="font-mono text-fg">{r.query}</span> ·{" "}
        {r.records.length} record{r.records.length === 1 ? "" : "s"} ·{" "}
        {r.elapsedMs} ms · server {r.server}
        <span className="ml-auto">
          <CopyButton
            text={r.records
              .map((x) => `${x.recordType}\t${x.ttl}\t${x.value}`)
              .join("\n")}
          />
        </span>
      </div>
      <table className="w-full text-left text-[0.85rem]" data-selectable>
        <tbody>
          {r.records.map((x, i) => (
            <tr key={i} className="border-t border-border/60 first:border-0">
              <td className="w-20 px-3 py-1.5">
                <Badge color="var(--color-accent)">{x.recordType}</Badge>
              </td>
              <td className="w-24 py-1.5 text-muted tabular-nums">{x.ttl}s</td>
              <td className="py-1.5 pr-3 font-mono break-all text-fg">
                {x.value}
              </td>
            </tr>
          ))}
          {r.records.length === 0 && (
            <tr>
              <td className="px-3 py-3 text-fg-2">No records.</td>
            </tr>
          )}
        </tbody>
      </table>
    </Card>
  );
}

function DnsTool({ reverse }: { reverse?: boolean }) {
  const [name, setName] = useState("");
  const [type, setType] = useState("A");
  const [server, setServer] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<DnsResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [, addRecent] = useRecent(reverse ? "reverse" : "dns");
  const run = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = reverse
        ? await api.netReverseDns(name.trim(), server || null)
        : await api.netDns(name.trim(), type, server || null);
      setResults((x) => [r, ...x].slice(0, 10));
      addRecent(name.trim());
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <div className="max-w-md flex-1">
          <TargetInput
            tool={reverse ? "reverse" : "dns"}
            value={name}
            onChange={setName}
            placeholder={reverse ? "8.8.8.8" : "example.com"}
            label={reverse ? "IP address" : "Name"}
          />
        </div>
        {!reverse && (
          <Field label="Type" htmlFor="dns-type">
            <Select
              id="dns-type"
              className="w-24"
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              {[
                "A",
                "AAAA",
                "CNAME",
                "MX",
                "TXT",
                "NS",
                "SOA",
                "SRV",
                "CAA",
              ].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="DNS server (optional)" htmlFor="dns-server">
          <Input
            id="dns-server"
            className="w-40"
            value={server}
            onChange={(e) => setServer(e.target.value)}
            placeholder="system"
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Play />} Lookup
        </Button>
      </form>
      {error && <p className="text-error">{error}</p>}
      {results.map((r, i) => (
        <DnsRecords key={`${r.query}-${i}`} r={r} />
      ))}
    </div>
  );
}

function PortsTool() {
  const [host, setHost] = useState("");
  const [ports, setPorts] = useState("22,80,443");
  const [timeout, setTimeoutMs] = useState(3000);
  const [rows, setRows] = useState<PortResult[]>([]);
  const [summary, setSummary] = useState<string | null>(null);
  const [run, setRun] = useState<string | null>(null);
  const [, addRecent] = useRecent("ports");
  const start = async () => {
    if (!host.trim()) return toast.error("Enter the host to check");
    const count = ports
      .split(/[, ]+/)
      .filter(Boolean)
      .reduce((n, p) => {
        const [a, b] = p.split("-").map(Number);
        return n + (b ? b - a + 1 : 1);
      }, 0);
    if (
      count > 20 &&
      !(await confirmDialog({
        title: `Check ${count} ports on ${host}?`,
        message:
          "Only check hosts you are allowed to test. Many connection attempts can trigger intrusion detection.",
        confirmLabel: "Check ports",
      }))
    )
      return;
    setRows([]);
    setSummary(null);
    try {
      const id = await api.netPortCheck(host.trim(), ports, timeout, (e) => {
        if (e.type === "result")
          setRows((r) => [...r, e].sort((a, b) => a.port - b.port));
        else {
          setRun(null);
          setSummary(
            `${e.open} open · ${e.closed} closed · ${e.filtered} filtered (no answer) · ${(e.elapsedMs / 1000).toFixed(1)} s${e.cancelled ? " · cancelled" : ""}`,
          );
        }
      });
      setRun(id);
      addRecent(host.trim());
    } catch (e) {
      setSummary(toAppError(e).message);
    }
  };
  return (
    <div className="space-y-3">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!run) start();
        }}
      >
        <div className="max-w-sm flex-1">
          <TargetInput
            tool="ports"
            value={host}
            onChange={setHost}
            placeholder="db.example.internal"
            label="Host"
          />
        </div>
        <Field label="Ports (e.g. 22,80,8000-8010)" htmlFor="ports">
          <Input
            id="ports"
            className="w-56 font-mono"
            value={ports}
            onChange={(e) => setPorts(e.target.value)}
          />
        </Field>
        <Field label="Timeout (ms)" htmlFor="ports-timeout">
          <Input
            id="ports-timeout"
            type="number"
            className="w-24"
            value={timeout}
            onChange={(e) => setTimeoutMs(Number(e.target.value) || 3000)}
          />
        </Field>
        {run ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => api.netCancel(run)}
          >
            <Square /> Stop
          </Button>
        ) : (
          <Button type="submit">
            <Play /> Check
          </Button>
        )}
      </form>
      <p className="text-[0.82rem] text-muted">
        Only the host and ports you enter are contacted (TCP connect, max 1024
        ports).
      </p>
      {summary && <p className="text-fg-2">{summary}</p>}
      {rows.length > 0 && (
        <Card className="max-w-2xl overflow-hidden">
          <table className="w-full text-left text-[0.85rem]" data-selectable>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.port}
                  className="border-t border-border/60 first:border-0"
                >
                  <td className="w-24 px-3 py-1.5 font-mono text-fg">
                    {r.port}
                  </td>
                  <td className="py-1.5">
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[0.78rem] font-medium",
                        r.state === "open"
                          ? "bg-success/15 text-success"
                          : r.state === "closed"
                            ? "bg-secondary text-fg-2"
                            : "bg-warning/15 text-warning",
                      )}
                    >
                      {r.state}
                    </span>
                  </td>
                  <td className="py-1.5 text-muted tabular-nums">
                    {r.elapsedMs} ms
                  </td>
                  <td className="py-1.5 pr-3 font-mono text-muted">
                    {r.address}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

function UdpTool() {
  const [host, setHost] = useState("");
  const [port, setPort] = useState(53);
  const [payload, setPayload] = useState("");
  const [r, setR] = useState<UdpResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-3">
      <form
        className="flex items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            setR(await api.netUdpProbe(host.trim(), port, payload, 3000));
          } catch (err) {
            setError(toAppError(err).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="max-w-sm flex-1">
          <TargetInput
            tool="udp"
            value={host}
            onChange={setHost}
            placeholder="10.0.0.53"
            label="Host"
          />
        </div>
        <Field label="Port" htmlFor="udp-port">
          <Input
            id="udp-port"
            type="number"
            className="w-24"
            value={port}
            onChange={(e) => setPort(Number(e.target.value))}
          />
        </Field>
        <Field label="Payload (text)" htmlFor="udp-payload">
          <Input
            id="udp-payload"
            className="w-56"
            value={payload}
            onChange={(e) => setPayload(e.target.value)}
            placeholder="optional"
          />
        </Field>
        <Button type="submit" disabled={busy || !host.trim()}>
          {busy ? <Loader2 className="animate-spin" /> : <Play />} Send
        </Button>
      </form>
      {error && <p className="text-error">{error}</p>}
      {r && (
        <Card className="max-w-2xl space-y-1 p-3 text-[0.9rem]">
          <div className="text-fg">{r.note}</div>
          <div className="text-fg-2">
            {r.address} · {r.elapsedMs} ms
            {r.replyBytes ? ` · ${r.replyBytes} bytes` : ""}
          </div>
          {r.reply && (
            <pre className="rounded bg-bg p-2 font-mono text-[0.8rem] whitespace-pre-wrap text-fg">
              {r.reply}
            </pre>
          )}
        </Card>
      )}
    </div>
  );
}

function WhoisTool() {
  const [q, setQ] = useState("");
  const [out, setOut] = useState("");
  const [busy, setBusy] = useState(false);
  const [, addRecent] = useRecent("whois");
  return (
    <div className="flex h-full flex-col gap-3">
      <form
        className="flex items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!q.trim()) return;
          setBusy(true);
          try {
            const r = await api.netWhois(q.trim());
            setOut(`% server: ${r.server}\n\n${r.text}`);
            addRecent(q.trim());
          } catch (err) {
            setOut(toAppError(err).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="max-w-md flex-1">
          <TargetInput
            tool="whois"
            value={q}
            onChange={setQ}
            placeholder="example.com or 192.0.2.1"
            label="Domain or IP"
          />
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Play />} Query
        </Button>
      </form>
      <Output text={out} busy={busy} />
    </div>
  );
}

function LocalTool() {
  const [info, setInfo] = useState<LocalNetwork | null>(null);
  const [pub, setPub] = useState<string | null>(null);
  useEffect(() => {
    api
      .netLocalInfo()
      .then(setInfo)
      .catch(() => {});
  }, []);
  const lookup = async () => {
    const ok = await confirmDialog({
      title: "Look up your public IP?",
      message:
        "NexTerm will contact an external service (api.ipify.org, or ifconfig.me as a fallback), which sees your public IP address.",
      confirmLabel: "Look it up",
    });
    if (!ok) return;
    try {
      setPub(await api.netPublicIp(true));
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };
  const text = info
    ? [
        `Hostname: ${info.hostname}`,
        `DNS servers: ${info.dnsServers.join(", ") || "—"}`,
        ...info.interfaces.map((i) => `${i.name}: ${i.addresses.join(", ")}`),
        pub ? `Public IP: ${pub}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button variant="secondary" onClick={lookup}>
          <Globe /> {pub ? "Refresh public IP" : "Look up public IP…"}
        </Button>
        {pub && <span className="font-mono text-fg">{pub}</span>}
        <span className="ml-auto">
          <CopyButton text={text} />
        </span>
      </div>
      {info && (
        <div className="grid gap-3 md:grid-cols-2">
          <Card className="p-3">
            <div className="mb-1 text-[0.78rem] text-muted uppercase">
              Hostname
            </div>
            <div className="font-mono text-fg">{info.hostname || "—"}</div>
            <div className="mt-3 mb-1 text-[0.78rem] text-muted uppercase">
              DNS servers
            </div>
            {info.dnsServers.length ? (
              info.dnsServers.map((d) => (
                <div key={d} className="font-mono text-fg">
                  {d}
                </div>
              ))
            ) : (
              <div className="text-fg-2">—</div>
            )}
          </Card>
          {info.interfaces.map((i) => (
            <Card key={i.name} className="p-3">
              <div className="mb-1 flex items-center gap-2">
                <span className="font-medium text-fg">{i.name}</span>
                {i.loopback && <Badge>loopback</Badge>}
              </div>
              {i.addresses.map((a) => (
                <div key={a} className="font-mono text-[0.85rem] text-fg-2">
                  {a}
                </div>
              ))}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function HttpTool() {
  const [method, setMethod] = useState("GET");
  const [url, setUrl] = useState("https://");
  const [headers, setHeaders] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<HttpResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, addRecent] = useRecent("http");
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const hs = headers
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const i = l.indexOf(":");
          return [l.slice(0, i).trim(), l.slice(i + 1).trim()] as [
            string,
            string,
          ];
        });
      if (hs.some(([k]) => !k))
        throw { message: "Headers must look like 'Name: value'" };
      setR(
        await api.netHttp({
          method,
          url: url.trim(),
          headers: hs,
          body: body || null,
        }),
      );
      addRecent(url.trim());
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full flex-col gap-3">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <Field label="Method" htmlFor="http-method">
          <Select
            id="http-method"
            className="w-28"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            {["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].map(
              (m) => (
                <option key={m}>{m}</option>
              ),
            )}
          </Select>
        </Field>
        <div className="flex-1">
          <TargetInput
            tool="http"
            value={url}
            onChange={setUrl}
            placeholder="https://api.example.com/health"
            label="URL"
          />
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Play />} Send
        </Button>
      </form>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Headers (one per line)" htmlFor="http-headers">
          <Textarea
            id="http-headers"
            rows={3}
            className="font-mono"
            value={headers}
            onChange={(e) => setHeaders(e.target.value)}
            placeholder="Accept: application/json"
          />
        </Field>
        <Field label="Body" htmlFor="http-body">
          <Textarea
            id="http-body"
            rows={3}
            className="font-mono"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={method === "GET" || method === "HEAD"}
          />
        </Field>
      </div>
      <p className="text-[0.82rem] text-muted">
        Certificates are always verified. Responses over 1 MB are truncated.
      </p>
      {error && <p className="text-error">{error}</p>}
      {r && (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
          <Card className="min-h-0 overflow-auto p-3 text-[0.82rem]">
            <div className="mb-2 flex items-center gap-2">
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 font-semibold",
                  r.status < 300
                    ? "bg-success/15 text-success"
                    : r.status < 400
                      ? "bg-secondary text-fg"
                      : "bg-error/15 text-error",
                )}
              >
                {r.status} {r.reason}
              </span>
              <span className="text-fg-2">
                {r.elapsedMs} ms · {formatBytes(r.bodyBytes)} · {r.version}
              </span>
            </div>
            {r.remoteAddr && (
              <div className="mb-2 font-mono text-muted">{r.remoteAddr}</div>
            )}
            {r.headers.map(([k, v], i) => (
              <div key={i} className="font-mono break-all">
                <span className="text-accent">{k}</span>:{" "}
                <span className="text-fg-2">{v}</span>
              </div>
            ))}
          </Card>
          <Output text={r.body + (r.truncated ? "\n\n— truncated —" : "")} />
        </div>
      )}
    </div>
  );
}

function CertCard({ c, index }: { c: CertInfo; index: number }) {
  const expiring = c.daysLeft < 0 ? "error" : c.daysLeft < 21 ? "warn" : "ok";
  return (
    <Card className="p-3 text-[0.85rem]">
      <div className="mb-2 flex items-center gap-2">
        <Badge>{index === 0 ? "leaf" : c.isCa ? "CA" : `#${index}`}</Badge>
        <span className="truncate font-medium text-fg">{c.subject}</span>
      </div>
      <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted">Issuer</dt>
        <dd className="break-all text-fg-2">{c.issuer}</dd>
        <dt className="text-muted">Valid</dt>
        <dd
          className={cn(
            expiring === "error"
              ? "text-error"
              : expiring === "warn"
                ? "text-warning"
                : "text-fg-2",
          )}
        >
          {c.notBefore} → {c.notAfter} (
          {c.daysLeft < 0
            ? `expired ${-c.daysLeft} days ago`
            : `${c.daysLeft} days left`}
          )
        </dd>
        {c.san.length > 0 && (
          <>
            <dt className="text-muted">Names</dt>
            <dd className="font-mono break-all text-fg-2">
              {c.san.join(", ")}
            </dd>
          </>
        )}
        <dt className="text-muted">Key / signature</dt>
        <dd className="text-fg-2">
          {c.publicKey} · {c.signatureAlgorithm}
        </dd>
        <dt className="text-muted">SHA-256</dt>
        <dd className="font-mono text-[0.75rem] break-all text-fg-2">
          {c.sha256}
        </dd>
      </dl>
    </Card>
  );
}

function TlsTool() {
  const [host, setHost] = useState("");
  const [port, setPort] = useState(443);
  const [sni, setSni] = useState("");
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<TlsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, addRecent] = useRecent("tls");
  return (
    <div className="space-y-3">
      <form
        className="flex items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!host.trim()) return;
          setBusy(true);
          setError(null);
          try {
            setR(await api.netTls(host.trim(), port, sni.trim() || null));
            addRecent(host.trim());
          } catch (err) {
            setError(toAppError(err).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="max-w-sm flex-1">
          <TargetInput
            tool="tls"
            value={host}
            onChange={setHost}
            placeholder="example.com"
            label="Host"
          />
        </div>
        <Field label="Port" htmlFor="tls-port">
          <Input
            id="tls-port"
            type="number"
            className="w-24"
            value={port}
            onChange={(e) => setPort(Number(e.target.value) || 443)}
          />
        </Field>
        <Field label="SNI (optional)" htmlFor="tls-sni">
          <Input
            id="tls-sni"
            className="w-48"
            value={sni}
            onChange={(e) => setSni(e.target.value)}
            placeholder="same as host"
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Play />} Inspect
        </Button>
      </form>
      {error && <p className="text-error">{error}</p>}
      {r && (
        <>
          <Card
            className={cn(
              "flex items-center gap-3 p-3",
              r.trusted ? "border-success/40" : "border-error/40",
            )}
          >
            {r.trusted ? (
              <ShieldCheck className="size-6 text-success" />
            ) : (
              <ShieldAlert className="size-6 text-error" />
            )}
            <div>
              <div
                className={
                  r.trusted
                    ? "font-medium text-success"
                    : "font-medium text-error"
                }
              >
                {r.trusted ? "Trusted by this computer" : "NOT trusted"}
              </div>
              <div className="text-[0.85rem] text-fg-2">
                {r.trustError ? `${r.trustError} · ` : ""}
                {r.protocol} · {r.cipherSuite}
                {r.alpn ? ` · ALPN ${r.alpn}` : ""} · {r.address} ·{" "}
                {r.elapsedMs} ms
              </div>
            </div>
          </Card>
          {r.chain.map((c, i) => (
            <CertCard key={c.sha256} c={c} index={i} />
          ))}
        </>
      )}
    </div>
  );
}

function BandwidthTool() {
  const [url, setUrl] = useState("");
  const [maxMb, setMaxMb] = useState(100);
  const [run, setRun] = useState<string | null>(null);
  const [state, setState] = useState<{
    bytes: number;
    mbps: number;
    elapsedMs: number;
    done?: boolean;
    error?: string | null;
  } | null>(null);
  const [, addRecent] = useRecent("bandwidth");
  const start = async () => {
    if (!url.trim()) return toast.error("Enter the URL of a file to download");
    setState(null);
    try {
      const id = await api.netBandwidth(url.trim(), maxMb, (e) => {
        if (e.type === "progress")
          setState({ bytes: e.bytes, mbps: e.mbps, elapsedMs: e.elapsedMs });
        else {
          setRun(null);
          setState({
            bytes: e.bytes,
            mbps: e.mbps,
            elapsedMs: e.elapsedMs,
            done: true,
            error: e.error,
          });
        }
      });
      setRun(id);
      addRecent(url.trim());
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };
  return (
    <div className="space-y-3">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!run) start();
        }}
      >
        <div className="flex-1">
          <TargetInput
            tool="bandwidth"
            value={url}
            onChange={setUrl}
            placeholder="https://mirror.example.org/100MB.bin"
            label="Download URL (you choose the server)"
          />
        </div>
        <Field label="Stop after (MB)" htmlFor="bw-max">
          <Input
            id="bw-max"
            type="number"
            min={1}
            max={1024}
            className="w-24"
            value={maxMb}
            onChange={(e) => setMaxMb(Number(e.target.value) || 100)}
          />
        </Field>
        {run ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => api.netCancel(run)}
          >
            <Square /> Stop
          </Button>
        ) : (
          <Button type="submit">
            <Play /> Start
          </Button>
        )}
      </form>
      <p className="text-[0.82rem] text-muted">
        The data is downloaded and discarded. Only the URL you enter is
        contacted.
      </p>
      {state && (
        <Card className="flex max-w-xl items-center gap-6 p-4">
          <div>
            <div className="text-[0.75rem] text-muted uppercase">
              Throughput
            </div>
            <div className="text-[1.8rem] font-semibold text-fg tabular-nums">
              {state.mbps.toFixed(1)}{" "}
              <span className="text-[1rem] text-fg-2">Mbit/s</span>
            </div>
          </div>
          <div className="text-fg-2">
            {formatBytes(state.bytes)} in {(state.elapsedMs / 1000).toFixed(1)}{" "}
            s{state.done ? (state.error ? "" : " · finished") : "…"}
            {state.error && <div className="text-error">{state.error}</div>}
          </div>
        </Card>
      )}
    </div>
  );
}

export function NetworkToolsView() {
  const [tool, setTool] = useState<ToolId>("ping");
  const groups = Array.from(new Set(TOOLS.map((t) => t.group)));
  const current = TOOLS.find((t) => t.id === tool)!;
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Network />}
        title="Network tools"
        description="Diagnostics on targets you enter. Nothing is scanned automatically."
      />
      <div className="grid min-h-0 flex-1 grid-cols-[220px_1fr]">
        <nav
          className="overflow-y-auto border-r border-border py-2"
          aria-label="Network tools"
        >
          {groups.map((g) => (
            <div key={g} className="mb-2">
              <div className="px-4 py-1 text-[0.72rem] font-semibold tracking-wide text-muted uppercase">
                {g}
              </div>
              {TOOLS.filter((t) => t.group === g).map((t) => (
                <button
                  key={t.id}
                  className={cn(
                    "flex w-full items-center gap-2 px-4 py-1.5 text-left text-fg-2 hover:bg-hover hover:text-fg [&_svg]:size-4",
                    tool === t.id && "bg-selected text-fg",
                  )}
                  onClick={() => setTool(t.id)}
                >
                  {t.icon}
                  {t.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="flex min-h-0 flex-col overflow-y-auto p-5">
          <h2 className="mb-3 flex items-center gap-2 text-[1.05rem] font-semibold text-fg [&_svg]:size-4">
            {current.icon} {current.label}
          </h2>
          <div className="min-h-0 flex-1" key={tool}>
            {tool === "ping" ||
            tool === "traceroute" ||
            tool === "routes" ||
            tool === "connections" ? (
              <ProcessTool tool={tool} />
            ) : tool === "dns" ? (
              <DnsTool />
            ) : tool === "reverse" ? (
              <DnsTool reverse />
            ) : tool === "ports" ? (
              <PortsTool />
            ) : tool === "udp" ? (
              <UdpTool />
            ) : tool === "whois" ? (
              <WhoisTool />
            ) : tool === "local" ? (
              <LocalTool />
            ) : tool === "http" ? (
              <HttpTool />
            ) : tool === "tls" ? (
              <TlsTool />
            ) : (
              <BandwidthTool />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
