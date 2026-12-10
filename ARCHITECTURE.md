# NexTerm architecture

## Overview

```
┌──────────────────────────── NexTerm.exe (single native process) ───────────────────────────┐
│  WebView2 / WebKit (presentation only)                Rust (Tauri 2, Tokio)                  │
│  ┌───────────────────────────────┐   typed IPC    ┌──────────────────────────────────────┐  │
│  │ React 19 + TypeScript         │  commands  ──► │ commands/   strongly-typed handlers   │  │
│  │ Zustand (UI state)            │                │   │ validate every input              │  │
│  │ TanStack Query (server state) │ ◄── channels ─ │   ▼                                   │  │
│  │ xterm.js (+ WebGL)            │  (terminal     │ database/  SQLx + SQLite, migrations  │  │
│  │ Radix/shadcn-style UI         │   output)      │ terminal/  PTY engine (ConPTY/openpty)│  │
│  └───────────────────────────────┘                │ ssh/       russh client engine        │  │
│                                                   │ security/  validation, OS vault       │  │
│                                                   └──────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The frontend is compiled by Vite into static assets embedded in the binary. There is no HTTP server, no
localhost port and no browser involvement at runtime. The Vite dev server is used only by `tauri dev`.

## Repository layout

```
src/                      React frontend (presentation only)
  components/ui/          shadcn-style primitives on Radix (dialog, menus, tooltip, switch…)
  layouts/                TitleBar, Sidebar, TabBar, RightPanel, StatusBar
  features/               dashboard, sessions, terminal, sftp, editor, ssh-keys, tunnels, multi-exec,
                          macros, remote-desktop, network, monitoring, history, settings, vault,
                          palette, maintenance
  stores/                 Zustand stores: workspace (tabs/splits), ui, settings, terminals
  hooks/                  TanStack Query hooks, global shortcuts, layout persistence
  lib/                    ipc (typed command wrappers), transport, sessions logic, shortcuts, mock backend
  types/                  TypeScript mirrors of the Rust models
src-tauri/
  src/commands/           IPC surface (only these functions are callable from the UI)
  src/database/           repositories: sessions, folders, settings, credentials, history, known_hosts
  src/models/             domain types + input validation
  src/security/           validation (hosts, paths, names), secret store (keyring)
  src/terminal/           terminal manager, local PTY, shell detection, UTF-8 stream decoder
  src/ssh/                SSH engine: connect, host-key check, auth, jump host, shell, exec
  src/sftp/, transfer/    SFTP sessions and the transfer queue (pause/resume, conflicts)
  src/tunnels/            local / remote / dynamic (SOCKS5) forwarding
  src/vnc/                RFB client (protocol, decoders) streaming frame batches to the UI
  src/rdp/                FreeRDP / mstsc launcher (separate process)
  src/network/            diagnostics: DNS, port checks, HTTP, TLS, WHOIS, system tools
  src/monitoring/         SSH probe + parser for server metrics
  src/logging/            crash reports
  src/database/backup.rs  snapshot (VACUUM INTO), inspection, staged restore
  migrations/             SQLite schema migrations (embedded at compile time)
  capabilities/           Tauri least-privilege permissions
  tests/                  integration tests (database, real SSH server)
docs/                     architecture, development, security, user guide
```

The suggested `src/frontend/...` path from the original specification was flattened to `src/` (Vite/Tauri
convention); the module split is otherwise as specified.

## IPC design

* **Commands** (`#[tauri::command]`) are request/response, `async`, and return `Result<T, AppError>`.
  `AppError` serializes to `{ kind, message, hostKey }` so the UI can react to structured cases
  (`auth_required`, `host_key_unknown`, `host_key_mismatch`, `validation`, …).
* **Channels** (`tauri::ipc::Channel<TerminalEvent>`) stream terminal output, status changes and exit
  codes. Output is decoded to UTF-8 in Rust with an incremental decoder so multi-byte characters split
  across reads are never corrupted.
* `src/lib/ipc.ts` is the only place the frontend names commands; every call is typed.
* Long-running work never blocks the IPC thread: PTY I/O runs on dedicated threads, SSH on Tokio tasks.
  Closing a tab sends `terminal_close`, which kills the PTY child / closes the SSH channel.

## Terminal engine

`TerminalManager` keeps a registry `terminal id → input sender`. Every backend (local PTY, SSH; later
Telnet/Serial) implements the same contract: accept `TermInput::{Data, Resize, Close}` and emit
`TerminalEvent::{Data, Status, Exit}` to an `OutputSink`. The frontend's `TerminalView` therefore does
not care which protocol is behind a pane.

Reconnection is always explicit (press Enter in a closed pane). Interactive sessions are never resumed
automatically and the startup command is sent exactly once per connection, so commands are never
duplicated.

## SSH engine

Built on [`russh`](https://github.com/Eugeny/russh) (pure Rust, Apache-2.0). Flow:

1. Resolve the target and authentication from the session + vault (`commands/terminal.rs`).
2. TCP connect (with timeout) — or open a `direct-tcpip` channel through the bastion and run the SSH
   handshake over it (`connect_stream`).
3. `check_server_key` compares the host key with NexTerm's `known_hosts` table: unknown → abort and
   report a `HostKeyPrompt`; changed → refuse; trusted → continue.
4. Authenticate (password / key / agent / keyboard-interactive / none).
5. Open a session channel: env vars, PTY, shell, optional startup command; pump data both ways.

## Remote desktop

* **VNC** — implemented in Rust (`vnc/rfb.rs`) instead of binding LibVNCClient: no C dependency to ship on
  Windows, and the protocol subset needed (RFB 3.3–3.8, VNC auth, ZRLE/CopyRect/Raw) is small. Decoded
  rectangles are sent to the UI as compact binary batches over a channel and painted on a canvas.
* **RDP** — FreeRDP is GPL-compatible but large; binding its library is planned. Today NexTerm starts
  the system's FreeRDP client (or `mstsc` on Windows) as a separate, supervised process. Passwords go
  through stdin (`/from-stdin`), never the command line; output lines are filtered before display.

## Network tools and monitoring

* System programs (ping, traceroute, route/netstat equivalents) are started with an argument vector, a
  validated host and no shell; output streams line by line and can be cancelled.
* DNS uses hickory-resolver; HTTP uses reqwest with rustls; TLS inspection records the certificate chain
  and the platform verifier's verdict without sending any application data.
* Monitoring runs one fixed, read-only command over SSH per interval and computes rates from deltas
  in Rust. It is never started automatically.

## Backup, restore and crash reports

* Backups are SQLite snapshots made with `VACUUM INTO` into a temporary file renamed on success.
* A restore is checked (SQLite header, `integrity_check`, schema version not newer than the app), copied
  next to the database and applied at the next start *before* the pool opens; the previous database and
  its WAL files are renamed, never deleted. One automatic snapshot per day is kept for 7 days.
* A panic hook writes a local crash report (version, OS, location, truncated message, backtrace). The UI
  mentions it at the next start. Each tab is wrapped in an error boundary so one broken view does not
  blank the window; uncaught frontend errors go to the native log.

## Data model (SQLite)

`sessions`, `folders`, `tags`, `session_tags`, `credentials` (metadata + vault reference only),
`ssh_keys`, `tunnels`, `macros`, `macro_steps`, `connection_history`, `command_history`,
`transfer_history`, `application_settings`, `workspace_layouts`, `recent_items`, `known_hosts`.

UUID primary keys, RFC 3339 timestamps, foreign keys with `ON DELETE` rules, indexes on lookup columns,
WAL journal. Multi-table writes run in transactions. Protocol-specific options live in a JSON `options`
column with forward-compatible deserialization (unknown keys ignored, missing keys defaulted).

## Frontend state

* **TanStack Query** caches backend data (sessions, folders, credentials, stats) and invalidates after
  mutations.
* **Zustand** holds UI state: tabs and the split-pane tree (`PaneNode` = leaf | split), sidebar, dialogs,
  terminal runtime status, settings (mirrored to SQLite).
* All tab contents stay mounted while hidden so terminals keep their scrollback; `fit` runs on
  `ResizeObserver`, visibility changes and DPI changes.

## Testing

* Rust unit tests (validation, models, UTF-8 decoder, PTY round-trip, secret store, RFB decoders, telnet,
  network parsing, TLS, monitoring parser, backup/restore, crash reports) and integration tests:
  `tests/database.rs` (SQLite), `tests/ssh.rs` (throwaway local `sshd`: SSH, SFTP, tunnels, telnet,
  monitoring), `tests/vnc.rs` (Xvfb + x11vnc). Integration tests skip when the server binaries are absent.
* Frontend tests with Vitest + Testing Library against an in-memory mock backend (`lib/mock-backend.ts`)
  that is only loaded outside the desktop runtime.
* GitHub Actions: frontend checks, Rust fmt/clippy/tests on Windows/Linux/macOS, Windows installer build.
