# NexTerm user guide

## Sessions
* **New session**: `Ctrl+Shift+N` or the **+** button in the sidebar. Choose SSH, SFTP, RDP, VNC, Telnet,
  Serial or Local Terminal.
* **Connect**: double-click a session, press Enter on it, or search with `Ctrl+K`.
* **Organize**: right-click for rename, duplicate, favorite, move, delete. Drag sessions and folders onto
  folders. `Ctrl`/`Shift`-click selects several sessions for bulk actions.
* **Search**: free text, or qualifiers `tag:web`, `env:prod`, `proto:ssh`, `is:fav`, `host:`, `user:`.
* **Import / export**: sidebar sort menu → Import/Export. Exports never contain passwords or keys.

## Passwords and keys
* Leave the credential empty to be asked at connect time (the value is used once and not stored).
* Or create a credential in **Credential Vault** and pick it in the session. It is stored in Windows
  Credential Manager / macOS Keychain / Secret Service.
* The first connection to a server shows its host-key fingerprint. Verify it before clicking **Trust**.
  If a server's key changes, NexTerm refuses to connect; remove the old key in the vault view only if
  the change is legitimate.

## Terminals
* `Ctrl+T` new local terminal (the ▾ next to + lists all detected shells).
* Split: `Ctrl+Shift+D` (right) / `Ctrl+Shift+E` (down); right-click a pane for more actions.
* Copy/paste: `Ctrl+Shift+C` / `Ctrl+Shift+V`; find: `Ctrl+Shift+F`.
* Synchronized input: `Ctrl+Shift+S` sends keystrokes to every pane of the current tab (an orange banner
  shows while it is active).
* Inside a terminal, `Ctrl+K`, `Ctrl+T` and `Ctrl+W` go to the shell; use `Ctrl+Shift+W` to close the tab
  and `Ctrl+Shift+P` for the command palette.
* When a connection ends, press Enter in the pane to reconnect.

## Files (SFTP)
* Right-click an SSH session → **Open SFTP browser**. Local files are on the left, remote on the right.
* Drag files between panes or use Upload/Download. When a file exists you choose Replace, Skip, Rename or
  Cancel — nothing is overwritten silently. Transfers can be paused, resumed, cancelled and retried.
* Double-click a text file to edit it. Saving uploads it; if the remote file changed meanwhile, NexTerm asks.
* **Beside an SSH terminal:** when an SSH terminal is connected, a file explorer for that server opens next to
  it. It reuses the terminal's connection (no second login) and closing it leaves the shell running. Move it
  left or right with the ⇄ button, hide it with ✕ or **Ctrl+Shift+O**, and reopen it from the thin **Files**
  bar. Its width is remembered.
* **Drag from your computer:** drop files or whole folders from Explorer (or Finder, or your file manager) onto
  the remote file list, or onto a folder in it, to upload them there. The same conflict choices apply. Dropped
  files are first copied to a private temporary folder of NexTerm, which is deleted when the upload finishes
  (and at every start). Dragging files *out* of NexTerm to your desktop is not supported yet: use Download.

## SSH keys, tunnels, multi-exec, macros
* **SSH Keys**: generate or import keys, copy the public key, and pick a key in a session's settings.
* **Tunnels**: local (`localhost:3307 → db:3306`), remote, or dynamic (SOCKS5). Tunnels can start
  automatically when you open their session.
* **Multi-exec**: choose servers (or open terminals), type commands, review the preview, run. Results are
  shown per server; disconnected or failing servers are reported.
* **Macros**: a list of commands and delays. A macro shortcut always opens a preview before sending.

## Remote desktop
* **VNC** sessions open in a tab. Use the toolbar for scaling, full screen, Ctrl+Alt+Del and clipboard.
* **RDP** sessions start FreeRDP (Linux/macOS — install it first) or the Windows Remote Desktop client in
  their own window. Closing the NexTerm tab ends the session.

## Network tools and monitoring
* **Network Tools** (sidebar): ping, traceroute, DNS, WHOIS, port check, HTTP, TLS, bandwidth and more.
  Only the targets you type are contacted. The public IP lookup asks for permission first.
* **Monitoring**: right-click an SSH session → **Monitor server**, then **Start monitoring**. It stays off
  until you start it and stops when you click Stop or close NexTerm.

## Backup and restore
* **Settings → Storage → Back up now…** saves everything except passwords (they stay in the system vault).
* **Restore from file…** checks the backup, restarts NexTerm and replaces the current data; the previous
  database is kept next to it. A daily automatic backup is kept for 7 days.
* If NexTerm crashes, a report is saved locally and shown at the next start. Nothing is sent anywhere.
