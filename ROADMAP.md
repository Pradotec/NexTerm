# NexTerm roadmap & development status

Legend: ✅ done · 🟡 partial · ⬜ not started

## Phase 1 — Foundation ✅
- ✅ Tauri 2 application, Rust backend, React + TypeScript + Vite frontend
- ✅ Visual identity (logo, icons, dark/light/system themes, accent colors, density)
- ✅ Main layout: custom title bar with native window controls, collapsible & resizable sidebar, tab bar, right details panel, status bar
- ✅ Tab system: open, close, middle-click close, reorder (drag), rename, duplicate, restore closed tab, Ctrl+Tab cycling
- ✅ SQLite database with SQLx migrations, foreign keys, indexes, transactions
- ✅ Session manager: CRUD, duplicate, nested folders, drag & drop, favorites, tags, environments, search & filters, sorting, multi-select, bulk move/favorite/delete, JSON import/export without secrets
- ✅ Settings (appearance, terminal, connections, security, storage, shortcuts, advanced) persisted in SQLite
- ✅ Window size/position persistence (window-state plugin), workspace layout persistence
- ✅ Credential vault backed by the OS keychain
- ✅ Dashboard with real data only; connection history with filters and date ranges
- ✅ Global search (Ctrl+K) and command palette (Ctrl+Shift+P)
- ✅ Windows installer configuration (NSIS + MSI, WebView2 bootstrapper, icons, metadata) and CI build
- 🟡 Custom shortcut remapping (shortcuts are centralised and displayed; remapping UI pending)
- 🟡 Bulk editing UI (backend supports folder/env/favorite/tags; UI exposes move/favorite/delete)

## Phase 2 — Terminal and SSH ✅
- ✅ xterm.js with fit, WebGL (auto fallback), search, web links, Unicode 11
- ✅ Local terminal through ConPTY (Windows) / openpty (Linux, macOS), shell auto-detection
- ✅ SSH: password, private key + passphrase, agent (Unix socket, Windows OpenSSH agent, Pageant), keyboard-interactive
- ✅ Host key verification + known hosts management
- ✅ Jump host / bastion (single hop through a saved session)
- ✅ Terminal resizing, multiple tabs, horizontal/vertical splits, synchronized input
- ✅ Connection status, diagnostics messages, connection test, history recording
- ✅ Integration test against a real OpenSSH server (key auth, passphrase, PTY, resize, env, exit code, bastion, MITM refusal)
- ⬜ Agent forwarding, X11 forwarding, Mosh
- ⬜ Telnet and serial engines

## Phase 3 — SFTP and editor ⬜
Dual-pane explorer, transfer queue with progress/conflict handling, permissions, Monaco remote editor.

## Phase 4 — SSH advanced ⬜
SSH key manager (generate/import/export), local/remote/dynamic tunnels, multi-execution engine, macros.

## Phase 5 — Remote desktop ⬜
FreeRDP and VNC engines, isolated from the core, embedded in tabs.

## Phase 6 — Network tools and monitoring ⬜
Ping, traceroute, DNS, port check, TLS inspection, HTTP tester; SSH-based server monitoring with charts (off by default).

## Phase 7 — Production readiness 🟡
- ✅ CI: frontend + Rust (Windows, Linux, macOS) + Windows installer artifacts; tagged release workflow
- 🟡 Updater: plugin wired, needs a signing key pair and release endpoint before enabling artifacts
- ⬜ Code signing certificate
- ⬜ Backup/restore UI (export covers sessions; full DB backup pending)
- ⬜ Crash reporting (local only, secret-free)
