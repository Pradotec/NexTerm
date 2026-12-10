# Development guide

## Prerequisites

| | Windows 10/11 | Linux (Debian/Ubuntu) | macOS |
|---|---|---|---|
| Rust | stable via rustup (MSVC toolchain) | stable via rustup | stable via rustup |
| Node.js | 22 LTS | 22 LTS | 22 LTS |
| System | Visual Studio Build Tools (C++ workload), WebView2 (preinstalled on Win 11) | `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libsecret-1-dev` | Xcode Command Line Tools |

WiX (MSI) and NSIS are downloaded automatically by the Tauri CLI on the first Windows build.

## Commands

```bash
npm ci                 # install frontend + Tauri CLI
npm run tauri:dev      # desktop app with hot reload (uses the Vite dev server internally)
npm run typecheck      # TypeScript
npm test               # Vitest UI tests
npm run build          # production frontend bundle (dist/)
npm run tauri:build    # native release build + installers for the current OS

cd src-tauri
cargo fmt --all
cargo clippy --all-targets -- -D warnings
cargo test             # unit + integration tests (SSH test is skipped if sshd is not installed)
```

`NEXTERM_LOG=debug` enables verbose native logging (secrets are never logged).

## Windows deliverables

`npm run tauri:build` on Windows produces:

- `src-tauri/target/release/NexTerm.exe`
- `src-tauri/target/release/bundle/nsis/NexTerm_<version>_x64-setup.exe`
- `src-tauri/target/release/bundle/msi/NexTerm_<version>_x64_en-US.msi`

CI copies them to `NexTerm.exe`, `NexTerm_x64-setup.exe` and `NexTerm_x64.msi`.

Runtime dependencies on the end-user machine: **WebView2 runtime only** (bundled bootstrapper installs it
when missing). No Node.js, Rust or dev tools are needed.

### Code signing

Set `bundle.windows.certificateThumbprint` (or use a signing command) and `timestampUrl` in
`src-tauri/tauri.conf.json`. CI signing secrets can be added to the release workflow.

### Updater

The updater plugin is wired. To enable update artifacts:
1. `npx tauri signer generate -w ~/.tauri/nexterm.key`
2. Put the public key in `plugins.updater.pubkey`, set `bundle.createUpdaterArtifacts: true`.
3. Add `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets.

## UI previews without the native shell

`npm run dev` and Vitest run the React UI against `src/lib/mock-backend.ts`, an in-memory implementation
of the commands. This is a development aid only; the packaged application always talks to Rust via IPC.
