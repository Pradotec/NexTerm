# Changelog

All notable changes to NexTerm are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and the project uses [Semantic Versioning](https://semver.org/).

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
