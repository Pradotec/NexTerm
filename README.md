# NexTerm

**One workspace. Every server.**

NexTerm is a native desktop application for system administrators, developers and DevOps engineers:
SSH sessions, local terminals, session management and a secure credential vault in one fast, dark-first
workspace. Windows 10/11 x64 is the primary target; Linux and macOS are supported from the same codebase.

NexTerm is **desktop software**, not a website: it ships as `NexTerm.exe` with NSIS and MSI installers,
runs without a browser, without a web server and without an internet connection.

## Status

Version 0.1.0 + unreleased Phases 3–7. See [ROADMAP.md](ROADMAP.md) for the detailed checklist, including
what is tested against real servers and what is not yet.

| Module | |
|---|---|
| Session manager | Create / edit / duplicate / delete, nested folders, drag & drop, favorites, tags, environments (PROD/STAGING/…), search with `tag:` `env:` `proto:` `is:fav`, sorting, multi-select & bulk actions, JSON import/export (never includes secrets) |
| Terminals | Local (ConPTY / openpty, auto-detected shells), SSH, Telnet, Serial; xterm.js with WebGL, tabs, splits, search, synchronized input |
| SSH | Password, key (+ passphrase), agent (OpenSSH agent / Pageant), keyboard-interactive; strict host-key verification; bastion; keepalive |
| SFTP | Dual-pane explorer, transfer manager (pause/resume/retry, conflict handling), permissions, Monaco remote editor |
| SSH keys & tunnels | Key generation/import/export; local, remote and SOCKS tunnels with live status |
| Multi-exec & macros | Run commands on several servers with per-server results; macros with preview before running |
| Remote desktop | Embedded VNC viewer; RDP launched through FreeRDP / mstsc (separate window, not yet tested against a real RDP server) |
| Network tools | Ping, traceroute, DNS, WHOIS, TCP/UDP checks, HTTP tester, TLS inspection, bandwidth, routes, connections |
| Monitoring | Off by default; SSH-based CPU/memory/disk/network/process charts |
| Credential vault | Windows Credential Manager / macOS Keychain / Linux Secret Service. SQLite stores only references |
| Dashboard & history | Real data only; customizable widgets; connections, activity, commands and transfers history |
| Maintenance | Backup & restore, daily automatic backups, local crash reports, update check |

## Screenshots

| | |
|---|---|
| ![Dashboard](docs/screenshots/01-dashboard.png) | ![Split terminals](docs/screenshots/02-terminal-split.png) |
| ![SFTP explorer](docs/screenshots/03-sftp.png) | ![Server monitoring](docs/screenshots/07-monitoring.png) |
| ![Network tools](docs/screenshots/08-network-tls.png) | ![Light theme](docs/screenshots/17-dashboard-light.png) |
| ![SSH terminal with file explorer](docs/screenshots/18-ssh-files-left.png) | ![File explorer on the right](docs/screenshots/19-ssh-files-right.png) |

More in [docs/screenshots](docs/screenshots). They are taken from the UI running on demo data.

## Install (Windows)

Download from the GitHub Actions artifacts (or a Release):

- `NexTerm_x64-setup.exe` — NSIS installer (per-user or per-machine, Start Menu shortcut, uninstaller)
- `NexTerm_x64.msi` — MSI package for managed deployment
- `NexTerm.exe` — the application binary

Optional: install [FreeRDP](https://www.freerdp.com/) to open RDP sessions on Linux/macOS (Windows can use
the built-in Remote Desktop client).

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
