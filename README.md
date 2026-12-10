# NexTerm

**One workspace. Every server.**

NexTerm is a native desktop application for system administrators, developers and DevOps engineers:
SSH sessions, local terminals, session management and a secure credential vault in one fast, dark-first
workspace. Windows 10/11 x64 is the primary target; Linux and macOS are supported from the same codebase.

NexTerm is **desktop software**, not a website: it ships as `NexTerm.exe` with NSIS and MSI installers,
runs without a browser, without a web server and without an internet connection.

## Status

Version 0.1.0 — Phase 1 (foundation) complete, Phase 2 (terminal & SSH) implemented. See [ROADMAP.md](ROADMAP.md)
for the detailed checklist. Modules that are not built yet (SFTP, tunnels, RDP/VNC, network tools, monitoring)
are shown in the app as clearly-labelled roadmap entries and never pretend to work.

| Works today | |
|---|---|
| Session manager | Create / edit / duplicate / delete, nested folders, drag & drop, favorites, tags, environments (PROD/STAGING/…), search with `tag:` `env:` `proto:` `is:fav`, sorting, multi-select & bulk actions, JSON import/export (never includes secrets) |
| Local terminal | Native pseudo-console (ConPTY on Windows, openpty on Linux/macOS); auto-detected shells (PowerShell, Windows PowerShell, CMD, WSL, Git Bash, bash, zsh, fish) |
| SSH terminal | Password, private key (+ passphrase), SSH agent (OpenSSH agent / Pageant on Windows), keyboard-interactive; strict host-key verification; bastion / jump host; keepalive; startup command; env vars; live resize |
| Terminal UI | xterm.js with WebGL renderer (automatic fallback), tabs, horizontal/vertical splits, search, copy/paste, true color, Unicode 11, synchronized input across panes |
| Credential vault | Windows Credential Manager / macOS Keychain / Linux Secret Service. SQLite stores only references |
| Workspace | Custom title bar, resizable/collapsible sidebar, details panel, Ctrl+K global search, command palette, restore closed tab, persisted layout and window state |
| Dashboard & history | Real data only: configured servers, open connections, favorites, recent sessions, connection activity, failures; filterable history with date ranges |
| Settings | Theme (dark / light / system), accent color, density, terminal font/cursor/scrollback/renderer, connection defaults, security, storage, shortcuts |

## Install (Windows)

Download from the GitHub Actions artifacts (or a Release):

- `NexTerm_x64-setup.exe` — NSIS installer (per-user or per-machine, Start Menu shortcut, uninstaller)
- `NexTerm_x64.msi` — MSI package for managed deployment
- `NexTerm.exe` — the application binary

The installer embeds the WebView2 bootstrapper, so a clean Windows 10 machine gets the runtime installed
automatically (Windows 11 ships with it). No Node.js, Rust or other developer tools are required.

## Build from source

See [docs/development/README.md](docs/development/README.md). In short:

```bash
npm ci
npm run tauri:dev      # run the desktop app in development
npm run tauri:build    # produce installers for the current OS
```

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — layers, IPC design, data model
- [SECURITY.md](SECURITY.md) — threat model and security controls
- [ROADMAP.md](ROADMAP.md) — phases and development status checklist
- [CHANGELOG.md](CHANGELOG.md)
- [User guide](docs/user-guide/README.md)
