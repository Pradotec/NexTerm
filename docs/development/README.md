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

The release workflow uploads them (version in every name) as `NexTerm_<version>_x64.exe`,
`NexTerm_<version>_x64-setup.exe` and `NexTerm_<version>_x64.msi`.

Runtime dependencies on the end-user machine: **WebView2 runtime only** (bundled bootstrapper installs it
when missing). No Node.js, Rust or dev tools are needed.

### Branches and releases

* **`dev`** is where work happens. Every push runs CI (frontend, Rust on Windows/Linux/macOS, Windows installers).
* **`main`** only receives `dev` once CI is green on it and the build has been tried; it is always releasable.
* To release: bump the version in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json` and
  `src-tauri/Cargo.toml`, move the CHANGELOG "Unreleased" entries under the new version, push to `dev`, wait for
  green CI, then fast-forward `main` to `dev`. The release workflow sees a version with no release yet, builds
  Windows / Linux / macOS packages, checks the Windows installers are attached and publishes release `vX.Y.Z`
  (which creates the tag) with the CHANGELOG section as notes. A push to `main` that keeps the version does
  nothing; a manually pushed `vX.Y.Z` tag must be on `main` and match the app version.

### Releases, updates and code signing

A new version on `main` (or a `vX.Y.Z` tag) runs `.github/workflows/release.yml`, which builds Windows,
Linux and macOS packages into a draft release and publishes it once the installers are attached. Each optional feature turns on when its secrets exist
(`scripts/release-config.mjs` builds the config override and says what is on in the log):

**In-app updates** (once, by the maintainer, on their own machine):
1. `npx tauri signer generate -w ~/.tauri/nexterm.key` (choose a password). Keep the private key safe:
   losing it means existing installs can no longer be updated.
2. Paste the printed **public** key into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` and commit.
3. Add the repository secrets `TAURI_SIGNING_PRIVATE_KEY` (the content of `~/.tauri/nexterm.key`) and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Release a new version (see above). The workflow signs the NSIS installer, AppImage and macOS app archive, and attaches
   `latest.json`. Once published, it is visible to "Check for updates" (the app reads
   `releases/latest/download/latest.json`, so drafts and pre-releases are never offered).

**Windows code signing**, either:
* a certificate: secrets `WINDOWS_CERTIFICATE` (the `.pfx`, base64-encoded:
  `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))`) and `WINDOWS_CERTIFICATE_PASSWORD`.
  It is imported on the runner and used through `certificateThumbprint`, timestamped by DigiCert
  (`WINDOWS_TIMESTAMP_URL` overrides); or
* Azure Trusted Signing: secrets `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID` and repository
  variables `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE`.

Without these, the installers are built unsigned and Windows SmartScreen warns on first install.

## UI previews without the native shell

`npm run dev` and Vitest run the React UI against `src/lib/mock-backend.ts`, an in-memory implementation
of the commands. This is a development aid only; the packaged application always talks to Rust via IPC.
