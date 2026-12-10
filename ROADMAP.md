# NexTerm roadmap & development status

Legend: ✅ done · 🟡 partial · ⬜ not started. "Tested" means covered by an automated test against a real
service in CI or in development; everything else is covered by unit/UI tests only.

## Phase 1 — Foundation ✅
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
- 🟡 Custom shortcut remapping (shortcuts are centralised and displayed; macros can have their own shortcuts; remapping built-in shortcuts is pending)
- 🟡 Bulk editing UI (backend supports folder/env/favorite/tags; UI exposes move/favorite/delete)

## Phase 2 — Terminal and SSH ✅
- ✅ xterm.js with fit, WebGL (auto fallback), search, web links, Unicode 11
- ✅ Local terminal through ConPTY (Windows) / openpty (Linux, macOS), shell auto-detection
- ✅ SSH: password, private key + passphrase, agent (Unix socket, Windows OpenSSH agent, Pageant), keyboard-interactive — **tested** against OpenSSH
- ✅ Host key verification + known hosts management (unknown → explicit trust, changed → refused)
- ✅ Jump host / bastion (single hop through a saved session) — **tested**
- ✅ Terminal resizing, multiple tabs, horizontal/vertical splits, synchronized input
- ✅ Telnet (option negotiation, NAWS) — **tested** against a scripted server; Serial (serialport) — unit tested only
- ⬜ Agent forwarding (option stored, not wired), X11 forwarding, Mosh
- ⬜ OpenSSH `~/.ssh/config` import/export

## Phase 3 — SFTP and editor ✅
- ✅ Dual-pane explorer (local / remote, single-pane toggle), breadcrumbs, back/forward, hidden files, sort, filter
- ✅ Create file/folder, rename, delete (recursive), copy/move, permissions (chmod), properties
- ✅ Transfer manager: queue, progress, speed, ETA, pause/resume, cancel, retry, history; folder upload/download
- ✅ Conflicts never overwrite silently: Replace / Skip / Rename / Cancel
- ✅ Monaco remote editor: managed temp workspace, dirty tracking, save & upload, remote-change conflict detection
- ✅ **Tested** against OpenSSH's SFTP server

## Phase 4 — SSH advanced ✅
- ✅ SSH key manager: generate (Ed25519, ECDSA, RSA), import, export public key, rename, delete, fingerprints, passphrase in vault
- ✅ Tunnels: local, remote, dynamic (SOCKS5), auto-start, port-conflict reporting, live status — **tested**
- ✅ Multi-execution across servers with per-server results, durations, skipped/failed reporting, dangerous-command and production safeguards
- ✅ Macros: steps (commands, delays), shortcuts that open a preview first, targeted at sessions/terminals
- 🟡 Conditional macro steps (not implemented: steps run sequentially)

## Phase 5 — Remote desktop 🟡
- ✅ VNC viewer embedded in a tab: own RFB 3.3–3.8 client in Rust (None / VNC auth; ZRLE, CopyRect, Raw, DesktopSize), scaling, full screen, clipboard, Ctrl+Alt+Del, reconnect, bastion tunnelling — **tested** against x11vnc
- 🟡 RDP: launches FreeRDP (or `mstsc` on Windows / Microsoft Remote Desktop on macOS) in its own window, password via stdin only, optional SSH tunnel. Not embedded in the tab; **not yet tested against a real RDP server**
- ⬜ Embedded RDP rendering (FreeRDP library binding), multi-monitor

## Phase 6 — Network tools and monitoring ✅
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
- 🟡 Updater: needs a signing key pair and a published `latest.json` before it can deliver updates
- ⬜ Code signing certificate
- ⬜ Performance measurements at the design targets (50+ servers, 20+ SSH connections)
- ⬜ External security audit
