# Changelog

All notable changes to NexTerm are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.9.11] — 2026-12-30

### Added
- **Network drives (SMB/CIFS, WebDAV, FTP):** from the Mounted Drives view you can now add and mount a standalone server (not tied to an SSH session) — server/share or URL, credentials, drive letter / mountpoint, remote path, cache mode and auto-mount. Passwords are kept in the OS vault; the same reconnect / stop / retry controls apply.

## [0.9.10] — 2026-12-30

### Added
- **Manage mounts from the Mounted Drives view:** each mountable session now has an inline, saved editor there — remote path (empty = home, / = server root), drive letter / mountpoint, and a "mount at startup" toggle — plus Mount/Remount. The mount log now records the exact rclone remote (e.g. :sftp:/) for diagnostics.

## [0.9.9] — 2026-12-29

### Added
- **Quick mount dialog:** the Mounted Drives view can now mount a session with a one-off remote path, drive letter / mountpoint and cache mode — set them right when mounting, without editing the session.

### Fixed
- **Mount remote path "/" now mounts the server filesystem root** instead of the login home directory (e.g. a root session no longer landed in /root). An empty path still means home; a relative path stays home-relative.

## [0.9.8] — 2026-12-29

### Added
- **Mount configuration (per session):** choose the drive letter / mountpoint (or Auto), a remote path to expose as the drive root, and mount as a different SSH user (its own managed key or password) even when the terminal session is root. Plus a "mount automatically at startup" option.
- **Cache mode explained in-app:** the mount cache dropdown now shows what off / minimal / writes / full each do.

### Changed
- **Gentler mount retry:** a dropped drive now retries at 5s, 30s, 1m, 2m and then stops with a clear error (no permanent loop); "Retry" forces an immediate re-attempt with a fresh budget, and is also available while reconnecting.

## [0.9.7] — 2026-12-29

### Fixed
- **Mounting now avoids drive letters Windows already uses** (disks, network drives, or a leftover mount), so it no longer picks an occupied letter like Z: and fails. Retry also moves a drive to a free letter if its old one is taken. This fully resolves the "mountpoint path already exists" case without manual steps.

## [0.9.6] — 2026-12-29

### Fixed
- **Mounted drive stuck reconnecting ("mountpoint path already exists: Z:").** NexTerm now refuses to mount two drives on the same letter, and treats a drive-letter-in-use / missing-WinFsp failure as a clear, non-retryable error (with Retry/Stop) instead of looping. Pick another drive letter or unmount the existing one to recover.

## [0.9.5] — 2026-12-29

### Added
- **rclone's own log is now captured** into the app log file (NOTICE level, secrets redacted), so a Diagnostics bundle shows exactly what rclone reported when a mounted drive fails or reconnects.

## [0.9.4] — 2026-12-29

### Fixed
- **Windows: console window no longer pops up when a mounted drive reconnects.** rclone is now launched with CREATE_NO_WINDOW, so a flapping SFTP/S3 mount stops opening a terminal window on each retry.
- **Mount drop reason is now logged** (rclone's error tail) so a Diagnostics bundle shows *why* a drive reconnected, not just that it did.

## [0.9.3] — 2026-12-29

### Changed
- **New app icon:** a cleaner connected-nodes mark (the app icon, the in-app logo and the README banner).

## [0.9.2] — 2026-12-29

### Added
- **Logs & diagnostics:** runtime logs are now written to a daily-rolling file in the app log folder (previously they were lost in the packaged app). A new Settings → Diagnostics panel shows the log in-app, opens the log folders, and offers **Copy diagnostics** (version, OS, recent logs + last crash report) to paste into a bug report.
- **S3 upload resume:** a large multipart S3 upload interrupted by a crash or app restart now resumes from the parts already uploaded instead of starting over; a changed file or a dead server-side upload restarts cleanly.

## [0.9.1] — 2026-12-29

### Added
- **Mount stop/retry:** a failed (Error) drive can now be dismissed, and any failed or stopped mount can be retried in place from the Mounted Drives list — no need to re-enter the password.

### Fixed
- **Mount "key mismatch":** mounting an SFTP session as a drive could fail with `knownhosts: key mismatch` when rclone negotiated a different host-key type than the one trusted over SSH. The mount now pins the trusted host keys directly (rclone restricts the host-key algorithm to a trusted type), so it connects while still refusing a genuinely changed key.

## [0.9.0] — 2026-12-29

### Added
- **Terminal mouse copy/paste (PuTTY/MobaXterm-style):** selecting text copies it automatically, right-click pastes (Shift+right-click still opens the menu) and Ctrl+V pastes (Cmd+V on macOS). All three are toggles in Settings → Terminal.
- **Output syntax coloring:** the terminal output highlighter now colorizes IP addresses, dates/times, URLs and numbers (in addition to error/warning/success keywords), MobaXterm-style. On by default; toggle it in Settings → Terminal.

## [0.8.0] — 2026-12-29

### Added
- **Open in new window:** pop a session out into its own OS window (session row, tab menu or command palette) for multi-monitor use — a fresh instance in a focused, chrome-light window.
- **Timon design:** a new warm design inspired by Timon AI — a dark peach-champagne variant and a light copper/beige variant, with rounded "island" panels. Both pass the WCAG contrast checks.
- **Tunnel auto-reconnect:** SSH tunnels now re-establish themselves (through the jump chain) with bounded backoff when the connection drops, showing a "reconnecting" state and health dot; a tunnel you stop is never resurrected.

## [0.7.0] — 2026-12-28

### Added
- **Search across panes & scrollback export:** the terminal find box can search every pane of a tab ("All panes"), and you can save a pane's full scrollback to a file or copy it all (pane menu / command palette).
- **First-run onboarding:** a friendly welcome on first launch (create or quick-connect, import from ~/.ssh/config / MobaXterm / PuTTY, set up the vault, pick a design) that never shows again once you have sessions, plus a small one-time "What's new" card per version.
- **Broadcast groups:** synchronized input can now target a subset of panes — assign panes to groups A–D (from the sync bar or a pane's context menu) and typing mirrors only within the same group; the plain sync toggle still broadcasts to all.
- **Split-pane layouts:** quick "2 columns", "2 rows" and "2×2 grid" presets (ribbon, pane menu, command palette) that arrange the active tab without unmounting existing terminals.
- **Two-way directory sync:** a "⇄ Sync" mode in the dual-pane explorer that copies newer files both ways and lists conflicts (both sides changed) for you to resolve per file — keep local, keep remote, keep both, or skip. It never deletes anything.
- **S3 multipart uploads:** large S3 uploads now use multipart (per-part retry, abort on cancel, bandwidth-limited), lifting the previous 5 GiB single-request cap.
- **Audit log:** a filterable activity timeline (connections, transfers, mounts, tunnels, macros, confirmed dangerous commands, …) with category/text/date filters and CSV/JSON export; transfers, unmounts and confirmed dangerous commands are now recorded too (metadata only, never secrets).
- **Import from PuTTY:** import sessions from a PuTTY `.reg` export (host, port, user, protocol, compression, key path) with a preview and per-session warnings for anything unsupported.
- **Transfer throttling:** new settings for the maximum number of concurrent transfers (1–16) and a global bandwidth limit (MB/s, 0 = unlimited), enforced by a shared token bucket across all running transfers.
- **SFTP checksum verify:** an optional "Verify transfers" setting that compares the SHA-256 of each transferred file (remote hash computed over SSH) and flags any mismatch, without deleting the file.
- **Directory sync:** one-way mirror in the dual-pane explorer (local↔remote), copying only missing/changed files after a confirmation that summarises what will change; deleting extraneous files is strictly opt-in.
- **Quick connect:** type `user@host:port` (Ctrl+Shift+Q or the command palette) to connect on the spot without building a session first; the connection is saved under a "Quick connections" folder.
- **Multi-hop ProxyJump:** chain several jump hosts to reach a target (ordered add/remove/reorder in the session editor; each hop is a saved SSH session or inline host). Every hop's host key is verified, and `~/.ssh/config` `ProxyJump a,b,c` imports as a full chain. The old single bastion still works.
- **SSH compression:** an optional per-session zlib compression toggle (negotiated only if the server offers it).
- **Output triggers:** per-session and global regex rules that fire a toast and/or flash the matched line in the terminal (Settings → Terminal, or per session). Includes ReDoS guards (pattern length cap, catastrophic-pattern rejection, line-scan cap, toast debounce).
- **Export known hosts:** the vault's trusted host-key list gains an Export action that copies the entries as OpenSSH `known_hosts` content (public keys only).
- **Per-session notes:** attach a free-text note to a session (purpose, runbook, non-secret hints) in the session editor; it shows in the Details panel and is matched by search. The old "Notes" field is now labelled "Description".
- **Command snippets:** a searchable library of reusable commands (Snippets in the sidebar and command palette). Send one into the active terminal — or into every synced pane when synchronized input is on — with placeholders (`{{host}}`, `{{user}}`, `{{port}}`, `{{name}}`) expanded per host, and a confirmation for destructive commands.
- **Session logging:** record a terminal session's output to a file (Settings → Terminal, or per session in the session editor), either raw (with colours) or clean (ANSI stripped). Logs go to the app's `logs/` folder (openable from Settings), one file per connection. Off by default.
- **Mount auto-reconnect:** a mounted drive whose rclone process exits unexpectedly now remounts automatically with bounded exponential backoff (up to 5 tries), showing a "Reconnecting…" state; a user-initiated unmount never triggers a retry.

### Fixed
- **Empty remotes now mount:** a mount of an empty SFTP home or empty S3 bucket no longer hangs in "Mounting…" — readiness is detected by the FUSE mountpoint itself, not by whether it has contents.
- **Mount errors are readable:** the stderr filter no longer drops whole lines containing words like "key"/"pass"; it redacts only the secret values, so real diagnostics ("host key mismatch", "AccessDenied", "no such host") are surfaced. Secrets are still never logged.
- **Stale mounts cleaned on startup:** orphaned "Transport endpoint not connected" mountpoints left by a crash are detected and cleared when the app starts.

### Changed
- **History retention:** connection, command, transfer and audit history is pruned to a configurable age ("Keep history for (days)") and per-log row cap, applied on startup and on demand, so the local database no longer grows without bound.
- **Accessibility:** connection-status and transfer completion/failure are now announced to screen readers via a live region, folder rows in the session tree toggle with Enter/Space, and the status cues keep their non-colour labels.
- **Faster startup:** heavy views (dashboard, network tools, remote desktop, monitoring, settings, …) are now code-split and loaded on demand, and the app shell re-renders far less (narrow store selectors), so the main bundle is smaller and switching tabs stays snappy.
- **Much smaller download/footprint:** the editor now bundles only the syntax highlighting the app needs, dropping the TypeScript/CSS/HTML language-service web workers and ~65 unused grammars. The built assets shrank ~56% (about 8.8 MB), with no change to editing the supported config languages.
- **Mounts & accessibility polish:** the Mounts view gains cache profiles (Low latency / Throughput / Offline-friendly / Minimal) with the raw options moved under Advanced, and failed mounts show an expandable, copyable error. The connected-session accent strip now carries an accessible environment label (e.g. "Production environment") so the cue is not colour-only, and Mounts and Network tools are reachable from the command palette.
- **Faster mounted drives:** the default VFS cache is now tuned for low latency — `--dir-cache-time` raised from 30s to 5m and `--attr-timeout` set to 5s (rclone's default is 1s). Benchmarked over a ~26ms link, warm navigation and re-reads of many small files are ~16× faster (2.5s → 0.15s for 300 files), with new remote files appearing within the cache window. Both remain configurable.

## [0.6.0] — 2026-12-27

### Added
- **Rlogin:** connect to legacy rlogin servers (BSD rlogin, RFC 1282), wired like Telnet with the same clear-text warning. Rlogin is unencrypted; connect through an SSH bastion where possible. Note: it connects from an ordinary (non-privileged) local port, so servers that require a privileged source port will refuse it, and it has not been tested against a real rlogin server.
- **Connected-session colour cue:** a connected remote terminal now shows a thin accent strip across the top, and its server status bar is tinted to match, coloured by the session's environment (production red, staging amber, development blue, …) or its custom colour when set — so you can tell at a glance which server, and especially which environment, a terminal is on. Local shells are unaffected.
- **Connection status indicator:** a small colour-coded pill in each terminal shows the connection state (amber connecting, green connected then auto-hides, red on failure), and a failed connection shows a red banner with a Reconnect button.
- **Output keyword highlighting (opt-in):** an optional setting (Settings → Terminal, off by default) tints plain log lines that mention errors (red), warnings (amber) or success (green). It is deliberately conservative — lines already carrying colour/escape codes (vim, htop, `ls --color`, coloured prompts) are left untouched, and output is never altered byte-for-byte beyond the inserted colours.
- **Browser tab:** an in-app browser tab (New browser tab in the + menu or command palette) with a back/forward/reload toolbar, an address bar and an "Open in system browser" button. It uses a sandboxed frame; some sites refuse to embed, which the external-browser button handles.
- **Mount as drive:** mount an SFTP or S3 session as a real OS drive (a drive letter on Windows, a mountpoint on macOS/Linux), driven by the external `rclone` CLI and tuned for speed and live read/write (a VFS cache with configurable mode, size and read-ahead). A "Mounts" view lists active mounts with open/unmount, dependencies (rclone + WinFsp/macFUSE) are detected with install guidance, and rclone can be downloaded with SHA-256 verification. Secrets go to the child process via environment variables (never argv or logs); SFTP mounts verify the host key against the ones you have already trusted (an untrusted host is refused). Not yet tested against a live mount; needs rclone and a filesystem driver installed.
- **S3 object storage:** a new "S3 (object storage)" session type that connects to AWS S3 or any S3-compatible service (MinIO, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, Scaleway, Ceph…) via a configurable endpoint, region, bucket and path-style toggle, with the access key as username and the secret key in the vault. It browses in the dual-pane explorer: buckets and `/`-prefixes as folders, upload/download, make folder, rename (server-side copy), delete, and editing a text object in Monaco. Not yet tested against a live endpoint; S3 has no Unix permissions and object upload has no resume.

### Fixed
- **FTP (and Rlogin) sessions could not be saved:** the database constraint from the first release only allowed ssh/sftp/rdp/vnc/telnet/serial/local, so saving an FTP session — a feature shipped in 0.3.0 — failed on a fresh database with a CHECK error. A migration widens the constraint to include `ftp` and `rlogin`; existing sessions, tags, tunnels and history are preserved by the rebuild.

## [0.5.0] — 2026-12-24

### Added
- **Full encrypted backup:** a new "Full encrypted backup" option (Settings → Storage) that writes one portable `.nxbackup` file carrying everything a normal backup leaves out — the managed SSH private keys and the vault secret values (passwords, passphrases, tokens) — all encrypted under a backup password you choose (Argon2id + XChaCha20-Poly1305, the same scheme as the encrypted vault). Restoring asks for the password, confirms the contents, then replaces the current data on the next restart, puts the keys back (paths recomputed for this machine) and re-adds the secrets to the vault. The normal metadata-only backup is unchanged. Secrets are never written in clear, never logged; a wrong password, a tampered file or a backup from a newer version are all refused.

## [0.4.0] — 2026-12-24

### Added
- **Block styles:** a new "Block style" setting (Settings → Appearance) with five constructions for session rows and connection cards — Flat (today's look, the default), Elevated (raised panels with shadow), Outlined (borders and dividers), Pill (dense rows, rounded selection) and Glass (translucent, airy). It changes only construction (radius, borders, elevation, density), not colours, so it combines with any design and layout.
- **French interface (i18n):** a built-in, dependency-free translation layer with a Language selector (System / English / Français) in Settings → Appearance, applied live. `System` follows the OS language. The whole UI is translated; technical tokens (SSH, SFTP, RDP, protocol names, shortcuts, file paths) and brand/preset names stay as-is. English catalog is the source of truth and French parity is enforced at compile time.

## [0.3.0] — 2026-12-14

### Added
- **FTP & FTPS:** connect to FTP servers in the same dual-pane file explorer and transfer queue as SFTP. Explicit FTPS (AUTH TLS) encrypts the connection and verifies the server certificate against the system trust store; plain FTP is unencrypted and the app warns before connecting, as it does for Telnet. Login uses a username and a vault-stored password, or anonymous when no username is set. MobaXterm FTP sessions (type 6) are now imported instead of skipped.
- **Hive design:** a seventh design with near-black surfaces and a honey-gold accent, in the spirit of a database studio, with its own warm terminal and editor palette and six suggested accents (gold, orange, red, green, teal, blue). WCAG contrast is checked by tests like the other designs.

### Changed
- **Release assets carry the version in every file name**, matching the `.deb` and `.dmg`: `NexTerm_<version>_x64-setup.exe`, `NexTerm_<version>_x64.msi`, `NexTerm_<version>_x64.exe` and `NexTerm_<version>_amd64.AppImage` (previously the Windows files and the AppImage had no version in the name).

## [0.2.0] — 2026-12-13

### Added
- **MobaXterm import:** read a `.mobaconf` export and bring its sessions and folders into NexTerm. With the master password, saved passwords are decrypted on your machine (AES-256-CFB8) and stored in the OS credential vault — never written to the database in clear and never logged. SSH, RDP, VNC, SFTP, Telnet, Serial and Mosh sessions are mapped; unsupported types are listed but skipped. A preview lets you pick what to import and the destination folder.
- **Pre-update database backup:** when a newer build has schema migrations to apply, NexTerm writes a `pre-update-vN-*.ntbak` snapshot of the previous database into the backups folder *before* migrating, so an update can never leave you without a copy of your data. Migrations remain additive and a backup from a newer version is still refused on restore.
- **SFTP & editor (Phase 3):** dual-pane explorer, transfer queue with pause/resume/cancel/retry and conflict handling (replace/skip/rename/cancel), permissions, Monaco remote editor with conflict detection.
- **SSH advanced (Phase 4):** SSH key manager (generate/import/export), local/remote/dynamic tunnels, multi-server execution with safeguards, macros with shortcut previews.
- **Remote desktop (Phase 5):** embedded VNC viewer (Rust RFB client), RDP via FreeRDP/mstsc in a separate window, Telnet and Serial terminals.
- **Network & monitoring (Phase 6):** network toolbox (ping, traceroute, DNS, WHOIS, port check, UDP, HTTP, TLS, bandwidth, local info, consented public IP), SSH-based server monitoring with charts, new dashboard widgets with customizable visibility.
- **SSH file explorer beside the terminal:** SFTP panel next to connected SSH terminals, over the same SSH connection (no second login), left or right, resizable, hideable (Ctrl+Shift+O).
- **Drag & drop from the operating system:** files and folders dropped from Explorer/Finder onto a remote file list are uploaded (staged in a private temporary folder, removed afterwards).
- **Dockable panels:** Sessions, Files and Details can be dragged to the left, right or bottom dock, beside the terminal, or grouped as tabs; each panel menu offers the same moves without a mouse. The SSH file explorer keeps its connection and folder across moves and tab switches.
- **Six layouts:** Studio, Classic (ribbon and side tabs), Focus (icon rail with an overlay session list), Vertical tabs, Mirrored (sidebar on the right) and Bottom tabs, chosen in Settings → Appearance or from the command palette, independently of the colour design.
- **Six designs:** NexTerm, Midnight, Graphite, Ember, Forest (dark) and Paper (light), each with its own interface, terminal and editor colours and six suggested accents (or any custom accent); optional switch to Paper when Windows is in light mode.
- **Server status bar under SSH terminals:** hostname, CPU with a history curve, memory, upload/download, uptime, user and disk usage, read over the terminal's own connection every 3 s (configurable, can be hidden).
- **OpenSSH config import/export:** import hosts from `~/.ssh/config` (patterns, `Include`, `ProxyJump` → bastion), with a preview listing unsupported options; export sessions as an SSH config file (never passwords).
- **SSH agent forwarding:** per-session option, off by default, never forwarded to the bastion.
- **Bulk editing:** change environment, folder, favorite and tags of several sessions at once.
- **Custom keyboard shortcuts:** remap every built-in shortcut in Settings, with conflict detection.
- **Conditional macro steps:** run a command only if the previous one succeeded or failed (e.g. test → deploy / rollback).
- **Performance tests** for 1000 sessions and 25–50 concurrent SSH shells (see ROADMAP).
- **Embedded RDP:** RDP sessions are drawn in the tab by NexTerm's own client (IronRDP): TLS and Network Level Authentication, certificate pinned on first use like an SSH host key (OS-trusted certificates accepted), keyboard, mouse, wheel, Ctrl+Alt+Del, typed clipboard, bastion tunnelling. The external FreeRDP / mstsc launcher remains one click away.
- **X11 forwarding:** per SSH session; the server only gets a random cookie, NexTerm swaps in the real one locally. Works with VcXsrv / X410 / Xming (Windows), XQuartz (macOS) and Xorg / XWayland (Linux). `ForwardX11` is read from and written to `~/.ssh/config`.
- **Mosh:** per SSH session; NexTerm logs in over SSH (host key and vault as usual), starts `mosh-server` and runs the local `mosh-client` in a terminal tab.
- **Monitoring for macOS, FreeBSD and Windows servers:** the status bar and the monitoring page detect the server OS and use a read-only probe for it (sysctl / vm_stat / netstat, or PowerShell CIM over Windows OpenSSH).
- **Encrypted file vault:** where no OS keyring exists (headless Linux, or `NEXTERM_VAULT=file`), secrets are kept in `vault.json`, encrypted with XChaCha20-Poly1305 under an Argon2id key derived from a master password asked at startup, instead of being lost at exit.
- **RDP clipboard:** text copied on either side is available on the other (Settings → Security, or the clipboard button in the RDP tab to stop sharing).
- **Files follow the terminal:** the SSH file explorer moves to the shell's folder after `cd` (OSC 7). Shells that do not report it can be set up with one visible line, typed on request.
- **Drag files out (Windows):** drag remote files from the SSH file explorer to Explorer or the desktop; they are copied to a private staging folder first (files only, up to 100 files / 512 MB).
- **Large session lists:** the sessions tree only renders the rows on screen above 150 rows.
- **Updates:** "Check for updates" says when the build has no update signing key instead of failing.
- **Release pipeline:** draft releases with signed updater artifacts and `latest.json`, and Windows code signing (certificate or Azure Trusted Signing), each enabled by its repository secrets.
- **Production readiness (Phase 7):** database backup & restore (manual and daily automatic), local crash reports, error isolation per view, "Check for updates".

## [0.1.0] — 2026-12-10

### Added
- Native desktop application (Tauri 2 + Rust + React/TypeScript), Windows-first with Linux/macOS support.
- NexTerm visual identity: logo, application icons, dark/light/system themes, accent colors.
- Main workspace: custom title bar, collapsible/resizable sidebar, tab bar with drag reordering, details panel, status bar.
- Session manager with nested folders, drag & drop, favorites, tags, environments, search qualifiers, sorting, multi-select, bulk actions, JSON import/export (no secrets).
- SQLite persistence with migrations; settings and workspace layout persistence; window state persistence.
- Credential vault using the OS keychain (Windows Credential Manager, macOS Keychain, Secret Service).
- Local terminals via ConPTY / openpty with shell auto-detection.
- SSH terminals (russh): password, key, agent, keyboard-interactive; strict host-key verification; bastion hop; keepalive; startup command; env vars.
- xterm.js terminal with WebGL rendering, search, splits, synchronized input, copy/paste.
- Dashboard and connection history based on real recorded data.
- Global search (Ctrl+K), command palette, keyboard shortcuts.
- Rust unit/integration tests (incl. real SSH server), Vitest UI tests, GitHub Actions CI and Windows installer builds.
