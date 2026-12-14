<div align="center">

<img src="docs/assets/banner.png" alt="NexTerm — One workspace. Every server." width="100%">

<br>

[![CI](https://github.com/Pradotec/NexTerm/actions/workflows/ci.yml/badge.svg)](https://github.com/Pradotec/NexTerm/actions/workflows/ci.yml)
![Version](https://img.shields.io/badge/version-0.2.0-5B9CF5?style=flat)
![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=flat&logo=windows&logoColor=white)
![Linux](https://img.shields.io/badge/Linux-supported-FCC624?style=flat&logo=linux&logoColor=black)
![macOS](https://img.shields.io/badge/macOS-supported-000000?style=flat&logo=apple&logoColor=white)
<br>
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat&logo=tauri&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-backend-CE422B?style=flat&logo=rust&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat&logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-local-003B57?style=flat&logo=sqlite&logoColor=white)

**A native desktop workstation for sysadmins, developers and DevOps engineers.**<br>
SSH and local terminals, remote files, tunnels, multi-server execution, monitoring and a secure credential vault —<br>
in one fast, dark-first app. No browser, no web server, no cloud account.

[**Download**](#download) · [**Features**](#features) · [**Screenshots**](#screenshots) · [**Shortcuts**](#shortcuts) · [**User guide**](docs/user-guide/README.md) · [**Roadmap**](ROADMAP.md)

</div>

---

## ✨ Highlights

<table>
<tr>
<td width="50%" valign="top">

### 🖥️ SSH, the MobaXterm way
Connect, and the **file explorer opens beside the terminal** over the same connection — no second login.
A **live status bar** shows CPU with history, memory, network, uptime, user and disks.

</td>
<td width="50%" valign="top">

### 📂 Drag & drop files
Drop files and folders from Windows Explorer to upload them. Conflicts are always asked —
replace, skip, rename or cancel — **never silently overwritten**.

</td>
</tr>
<tr>
<td valign="top">

### 🎨 Your workspace, your way
**6 colour designs × 6 layouts** (including a MobaXterm-style ribbon), and **dockable panels**
you drag to the left, right or bottom, or group as tabs.

</td>
<td valign="top">

### 🔐 Secure by default
Passwords live in the **OS credential vault**, never in the database or exports.
Unknown host keys are always shown before connecting. Nothing is scanned automatically.

</td>
</tr>
<tr>
<td valign="top">

### ⚡ Many servers at once
Tabs, splits, **synchronized input**, one command on several servers with per-server results,
and **macros** with preview and conditional steps.

</td>
<td valign="top">

### 🧰 Full admin toolbox
SSH keys, local / remote / SOCKS **tunnels**, bastions, VNC, RDP, ping, traceroute, DNS, WHOIS,
TLS inspection, HTTP tester, monitoring charts and a complete history.

</td>
</tr>
</table>

<a id="features"></a>

## 🧩 Features

| Module | What you get |
|---|---|
| Session manager | Nested folders, drag & drop, favorites, tags, environments (PRODUCTION highlighted and confirmed before connecting), search with `tag:` `env:` `proto:` `is:fav`, sorting, multi-select, bulk edit, JSON import/export without secrets, OpenSSH `~/.ssh/config` import/export, **MobaXterm `.mobaconf` import** (sessions, folders and, with the master password, saved passwords into the OS vault) |
| Terminals | Local (ConPTY on Windows, PTY elsewhere, shells auto-detected: PowerShell, CMD, WSL, Git Bash, bash, zsh, fish), SSH, Telnet, Serial; xterm.js with WebGL, tabs, splits, search, synchronized input |
| SSH | Password, key (+ passphrase), agent (OpenSSH agent / Pageant), keyboard-interactive; strict host-key verification; bastion / jump host; keepalive; optional agent forwarding; X11 forwarding; Mosh |
| Files (SFTP) | Explorer beside the terminal that follows its `cd`, or dual-pane view; transfer queue (pause / resume / retry / cancel), permissions, drag & drop from the OS and out to Explorer (Windows), Monaco remote editor with conflict detection |
| SSH keys & tunnels | Key generation, import and export; local, remote and SOCKS tunnels with live status |
| Multi-exec & macros | One command on several servers with per-server results and safeguards; macros with preview and conditional steps (if previous succeeded / failed) |
| Remote desktop | VNC and RDP drawn in the tab by NexTerm's own clients (RDP: TLS + NLA, certificate pinning, shared text clipboard, bastion tunnelling); RDP can also be handed to FreeRDP / mstsc |
| Network tools | Ping, traceroute, DNS, WHOIS, TCP/UDP checks, HTTP tester, TLS inspection, bandwidth, routes, connections. Nothing is ever scanned automatically |
| Monitoring | Server status bar under SSH terminals; full monitoring page with charts (off by default). Linux, macOS, FreeBSD and Windows (OpenSSH) servers |
| Credential vault | Windows Credential Manager / macOS Keychain / Linux Secret Service, or an encrypted vault file (Argon2id + XChaCha20-Poly1305) when no keyring exists; SQLite stores only references |
| Appearance | 7 designs × 6 layouts, dockable panels, custom accent, density, fonts, follow Windows light/dark mode |
| Dashboard & history | Real data only, customizable widgets; connections, activity, commands and transfers history |
| Maintenance | Backup & restore, daily automatic backups (7 kept), local-only crash reports, signed in-app updates (once a release key is configured) |

The detailed status of every item — and what is tested against real servers — is in [ROADMAP.md](ROADMAP.md).

<a id="screenshots"></a>

## 📸 Screenshots

Taken from the interface running on demo data. More in [docs/screenshots](docs/screenshots).

| | |
|---|---|
| ![SSH terminal with file explorer](docs/screenshots/18-ssh-files-left.png) | ![Dashboard](docs/screenshots/01-dashboard.png) |
| ![Split terminals](docs/screenshots/02-terminal-split.png) | ![SFTP explorer](docs/screenshots/03-sftp.png) |
| ![Server monitoring](docs/screenshots/07-monitoring.png) | ![Network tools](docs/screenshots/08-network-tls.png) |

<details open>
<summary><b>Designs and layouts</b></summary>

### Designs and layouts

![The seven designs](docs/screenshots/26-designs-overview.png)

![The six layouts](docs/screenshots/29-layouts-overview.png)

</details>

### Dockable panels

| Dragging a panel | Files docked at the bottom | Sessions grouped with Details |
|---|---|---|
| ![Drop zones](docs/screenshots/30-dock-2-dragging.png) | ![Files at the bottom](docs/screenshots/30-dock-3-files-bottom.png) | ![Grouped panels](docs/screenshots/30-dock-4-grouped-right.png) |

### Remote desktop in a tab, X11 and Mosh

| RDP in a tab | A real xrdp desktop (CI test server) | X11 forwarding and Mosh options |
|---|---|---|
| ![RDP in a tab](docs/screenshots/31-rdp-embedded.png) | ![Real xrdp desktop](docs/screenshots/33-rdp-real-xrdp.png) | ![X11 and Mosh options](docs/screenshots/32-x11-mosh-options.png) |

| Files follow the terminal's `cd` | Clipboard shared with the RDP desktop |
|---|---|
| ![Files follow the terminal](docs/screenshots/34-files-follow-terminal.png) | ![RDP clipboard](docs/screenshots/35-rdp-clipboard.png) |

<a id="shortcuts"></a>

## ⌨️ Keyboard shortcuts

All of them can be changed in **Settings → Keyboard shortcuts**.

| Shortcut | Action | Shortcut | Action |
|---|---|---|---|
| `Ctrl+K` | Global search | `Ctrl+Shift+P` | Command palette |
| `Ctrl+T` | New terminal | `Ctrl+Shift+N` | New SSH session |
| `Ctrl+W` / `Ctrl+Shift+W` | Close tab (from a terminal: `Ctrl+Shift+W`) | `Ctrl+Shift+T` | Reopen closed tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab | `Ctrl+Shift+F` | Search sessions |
| `Ctrl+Shift+D` / `Ctrl+Shift+E` | Split right / down | `Ctrl+Shift+S` | Synchronized input |
| `Ctrl+Shift+O` | Show / hide the file explorer | `Ctrl+Alt+B` | Show / hide details |
| `Ctrl+B` | Collapse the sidebar | `F11` | Full screen |
| `Ctrl+,` | Settings | | |

Inside a terminal, `Ctrl+K`, `Ctrl+T` and `Ctrl+W` go to the shell.

<a id="download"></a>

## 📦 Install (Windows)

Download the installer from the **[latest Release](https://github.com/Pradotec/NexTerm/releases/latest)** (built from `main`).
Builds of the `dev` branch in progress are in the `NexTerm-windows-x64` artifact of each green
[GitHub Actions run](https://github.com/Pradotec/NexTerm/actions/workflows/ci.yml) (signed in to GitHub).

- `NexTerm_<version>_x64-setup.exe` — NSIS installer (per-user or per-machine, Start Menu shortcut, uninstaller)
- `NexTerm_<version>_x64.msi` — MSI package for managed deployment
- `NexTerm_<version>_x64.exe` — the application binary

(e.g. `NexTerm_0.3.0_x64-setup.exe`; every installer and binary carries its version in the file name.)

The installer embeds the WebView2 bootstrapper, so a clean Windows 10 machine gets the runtime installed
automatically (Windows 11 ships with it). No Node.js, Rust or other developer tools are required.

The application is not code-signed yet, so Windows SmartScreen may warn on first install.

RDP is drawn by NexTerm itself. Optional extras: [FreeRDP](https://www.freerdp.com/) to hand an RDP session to
an external client on Linux/macOS (Windows uses the built-in Remote Desktop client), a local X server for X11
forwarding (VcXsrv / X410 on Windows, XQuartz on macOS) and `mosh-client` for Mosh.

## 🚧 Known limitations

- Embedded RDP is tested against xrdp, not yet against a Windows server. Text clipboard is shared; audio,
  drive and multi-monitor redirection need the system client (one click from the RDP tab).
- Dragging files out to Explorer works on Windows only and has not yet been tried on a real Windows desktop;
  on Linux and macOS use Download.
- Mosh needs `mosh-client` on this computer: there is no official Windows build. Mosh sessions cannot go
  through a bastion.
- Automatic updates turn on once a signing key is configured and a release is published; signed installers
  need a code-signing certificate (or Azure Trusted Signing). The release workflow handles both when the
  secrets exist.
- Server statistics on macOS, FreeBSD and Windows servers are tested by running the same probes locally on
  each OS in CI, not yet against remote servers of those kinds.

## 🛠️ Build from source

See [docs/development/README.md](docs/development/README.md). In short:

```bash
npm ci
npm run tauri:dev      # run the desktop app in development
npm run tauri:build    # produce installers for the current OS
```

CI runs type checking, frontend tests, `cargo fmt`, `clippy -D warnings` and the Rust tests (including
end-to-end tests against a real OpenSSH server) on Windows, Linux and macOS, then builds the Windows installers.

## 📚 Documentation

- [User guide](docs/user-guide/README.md)
- [ARCHITECTURE.md](ARCHITECTURE.md) — layers, IPC design, data model
- [SECURITY.md](SECURITY.md) — threat model and security controls
- [ROADMAP.md](ROADMAP.md) — phases and development status checklist
- [CHANGELOG.md](CHANGELOG.md)

---

<div align="center">
<img src="docs/assets/logo.svg" width="48" alt="NexTerm logo"><br>
<sub><b>NexTerm</b> — One workspace. Every server.</sub>
</div>
