# NexTerm roadmap & development status

Legend: ✅ done · 🟡 partial · ⬜ not started. "Tested" means covered by an automated test against a real
service in CI or in development; everything else is covered by unit/UI tests only.

## Phase 1 — Foundation ✅

- ✅ Six layouts (Studio, Classic ribbon + side tabs, Focus icon rail, Vertical tabs, Mirrored, Bottom tabs), independent of the colour design
- ✅ Dockable panels: Sessions, Files and Details dragged to the left / right / bottom dock, beside the terminal or grouped as tabs; menu alternative; arrangement persisted
- ✅ Seven designs (6 dark + 1 light), including Hive (near-black, honey-gold accent), with per-design terminal/editor colours, suggested accents, custom accent, follow-system option; WCAG contrast checked by tests
- ✅ Tauri 2 application, Rust backend, React + TypeScript + Vite frontend
- ✅ Visual identity (logo, icons, dark/light/system themes, accent colors, density)
- ✅ Main layout: custom title bar with native window controls, collapsible & resizable sidebar, tab bar, right details panel, status bar
- ✅ Tab system: open, close, middle-click close, reorder (drag), rename, duplicate, restore closed tab, Ctrl+Tab cycling
- ✅ SQLite database with SQLx migrations, foreign keys, indexes, transactions
- ✅ Session manager: CRUD, duplicate, nested folders, drag & drop, favorites, tags, environments, search & filters, sorting, multi-select, bulk move/favorite/delete, JSON import/export without secrets
- ✅ Settings persisted in SQLite; window state and workspace layout persistence
- ✅ Credential vault backed by the OS keychain
- ✅ Global search (Ctrl+K) and command palette (Ctrl+Shift+P)
- ✅ Windows installer configuration (NSIS + MSI, WebView2 bootstrapper, icons, metadata) and CI build
- ✅ Custom shortcut remapping (Settings → Keyboard shortcuts: record a combo, conflict check, per-shortcut and global reset; menus and tooltips show the current binding)
- ✅ Bulk editing UI (environment, folder, favorite, add/remove tags on several sessions; confirmation when moving PRODUCTION sessions)

## Phase 2 — Terminal and SSH ✅
- ✅ xterm.js with fit, WebGL (auto fallback), search, web links, Unicode 11
- ✅ Local terminal through ConPTY (Windows) / openpty (Linux, macOS), shell auto-detection
- ✅ SSH: password, private key + passphrase, agent (Unix socket, Windows OpenSSH agent, Pageant), keyboard-interactive — **tested** against OpenSSH
- ✅ Host key verification + known hosts management (unknown → explicit trust, changed → refused)
- ✅ Jump host / bastion (single hop through a saved session) — **tested**
- ✅ Terminal resizing, multiple tabs, horizontal/vertical splits, synchronized input
- ✅ Telnet (option negotiation, NAWS) — **tested** against a scripted server; Serial (serialport) — unit tested only
- ✅ Agent forwarding (per session, off by default, never to the bastion; tested end to end against OpenSSH with a real ssh-agent)
- ✅ X11 forwarding (random fake cookie, real cookie swapped locally; **tested** against OpenSSH with a real Xvfb and xdpyinfo)
- ✅ Mosh (login and host-key check over SSH, then the local mosh-client; **tested** against a real mosh-server). No official Windows mosh-client
- ✅ OpenSSH `~/.ssh/config` import (Host patterns, Include, ProxyJump linked to the bastion session; unsupported options listed) and export

## Phase 3 — SFTP and editor ✅
- ✅ Dual-pane explorer (local / remote, single-pane toggle), breadcrumbs, back/forward, hidden files, sort, filter
- ✅ Create file/folder, rename, delete (recursive), copy/move, permissions (chmod), properties
- ✅ Transfer manager: queue, progress, speed, ETA, pause/resume, cancel, retry, history; folder upload/download
- ✅ Conflicts never overwrite silently: Replace / Skip / Rename / Cancel
- ✅ Monaco remote editor: managed temp workspace, dirty tracking, save & upload, remote-change conflict detection
- ✅ **Tested** against OpenSSH's SFTP server
- ✅ SSH file explorer follows the terminal's `cd` (OSC 7; optional one-line shell setup typed on request) — setup line checked in bash and zsh
- 🟡 Drag files out to Explorer (Windows, OLE `DoDragDrop` of staged copies) — staging **tested** against OpenSSH; the drag itself not yet tried on a real Windows desktop

## Phase 4 — SSH advanced ✅
- ✅ SSH key manager: generate (Ed25519, ECDSA, RSA), import, export public key, rename, delete, fingerprints, passphrase in vault
- ✅ Tunnels: local, remote, dynamic (SOCKS5), auto-start, port-conflict reporting, live status — **tested**
- ✅ Multi-execution across servers with per-server results, durations, skipped/failed reporting, dangerous-command and production safeguards
- ✅ Macros: steps (commands, delays), shortcuts that open a preview first, targeted at sessions/terminals
- ✅ Conditional macro steps ("if previous OK" / "if previous failed", run on servers where exit codes are known; refused when typing into terminals)

## Phase 5 — Remote desktop 🟡
- ✅ VNC viewer embedded in a tab: own RFB 3.3–3.8 client in Rust (None / VNC auth; ZRLE, CopyRect, Raw, DesktopSize), scaling, full screen, clipboard, Ctrl+Alt+Del, reconnect, bastion tunnelling — **tested** against x11vnc
- ✅ RDP embedded in the tab (IronRDP): TLS + NLA (CredSSP/NTLM), certificate pinning like SSH host keys, keyboard (scancodes), mouse, wheel, reactivation on server resize, bastion tunnelling — **tested** against xrdp (rendering and typing checked)
- ✅ RDP text clipboard both ways (CLIPRDR), can be turned off — **tested** against xrdp (remote `xclip` copy reaches NexTerm; NexTerm's text is read back on the server)
- ✅ RDP can still be handed to FreeRDP / `mstsc` / Microsoft Remote Desktop in its own window
- ⬜ RDP audio / drive redirection and multi-monitor in the tab (use the system client); not yet tested against a Windows RDP server

## Phase 6 — Network tools and monitoring ✅

- ✅ Server status bar under SSH terminals (CPU + history, RAM, network, uptime, user, disks), sampled over the terminal connection; tested against OpenSSH
- ✅ Ping, traceroute, route table, TCP connections (system tools, no shell)
- ✅ DNS / reverse DNS, WHOIS, TCP port check (explicit targets, ≤ 1024 ports), UDP probe
- ✅ Local IP/interfaces/DNS servers, public IP **only after consent**
- ✅ HTTP request tester and TLS certificate inspection (verification always on) — TLS **tested** with a local server
- ✅ Bandwidth test against a user-chosen URL
- ✅ SSH-based server monitoring (off by default; 5 s – 1 h interval): CPU, memory, swap, load, disks, network, processes, charts — **tested**
- ✅ Dashboard widgets (monitoring, tunnels, transfers, failures) with customizable visibility

## Phase 7 — Production readiness 🟡
- ✅ CI: frontend + Rust (Windows, Linux, macOS) + Windows installer artifacts; tagged release workflow
- ✅ Backup & restore of the whole database (manual + daily automatic, last 7 kept); restore applied at restart, previous database kept
- ✅ Local crash reports (panic hook, nothing uploaded) and per-view error isolation
- ✅ "Check for updates" UI using the signed Tauri updater
- ✅ Release workflow: draft release, signed updater artifacts and `latest.json` when `TAURI_SIGNING_PRIVATE_KEY` exists; Authenticode signing with a `.pfx` secret or Azure Trusted Signing
- 🟡 Needs the maintainer's updater key pair (public key in `tauri.conf.json`) and a published release before updates are delivered
- ⬜ Code signing certificate (purchase)
- 🟡 Performance measurements (Linux container, release build, local OpenSSH; `cargo test --release -- --ignored perf_`):
  - 1000 sessions in 20 folders: 1.1 ms per insert, full list 28 ms, bulk update of 500 in 22 ms, reopen + list 26 ms, database 1.3 MB.
  - 25 concurrent SSH shells: all answering in 0.25 s (connect p50 96 ms), backend memory +2.4 MB.
  - 50 concurrent SSH shells: all answering in 0.48 s (connect p50 227 ms), backend memory +4.4 MB.
  - Not measured: UI rendering with 1000 sessions (the session tree is not virtualised), Windows, real WAN latency.
- ⬜ External security audit
