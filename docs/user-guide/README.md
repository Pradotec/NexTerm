# NexTerm user guide

## Appearance
* **Settings → Appearance → Layout** chooses where things sit; any layout works with any colour design:
  * **Studio** (default): sessions on the left, tabs on top, tools under the session tree.
  * **Classic**: a ribbon of large buttons under the title bar and *Sessions / Tools* side tabs, square corners.
  * **Focus**: only an icon rail; the *Sessions* button opens the session list over the terminal (Escape or a
    click elsewhere closes it). No status bar.
  * **Vertical tabs**: open tabs are listed at the top of the sidebar instead of a tab bar.
  * **Mirrored**: sidebar on the right, details panel on the left.
  * **Bottom tabs**: the tab bar runs along the bottom edge.
* Layouts can also be switched from the command palette (`Ctrl+Shift+P`, type "Layout").

## Panels
* The **Sessions**, **Files** (SSH file explorer) and **Details** panels can be placed anywhere: drag a panel's
  title (top of the panel) and drop it on a zone — *Dock left*, *Dock right*, *Dock bottom*, *Beside* the terminal,
  or onto another panel to **group them as tabs**.
* Without a mouse: the **⋯** button of a panel moves it left, right or to the bottom, or hides it.
* Panels side by side are resized by dragging the line between them; sizes are remembered per arrangement.
* Hidden panels come back with their shortcut (`Ctrl+Shift+O` Files, `Ctrl+Alt+B` Details), the ribbon, or the command
  palette. Hiding Sessions collapses it to the icon rail (`Ctrl+B` brings it back).
* Choosing a layout resets the panels to that layout's arrangement; *Reset panel positions* in the command palette does
  the same for the current layout. The arrangement is saved with the workspace.
* **Settings → Appearance** shows seven designs with a preview: **NexTerm** (default, blue-grey), **Midnight**
  (navy and cyan), **Graphite** (neutral grey), **Ember** (warm amber), **Forest** (green and mint),
  **Hive** (near-black with a honey-gold accent), all dark, and **Paper** (light). A design changes the whole
  interface, the terminal colours and the editor.
* Each design suggests six accent colours; the colour picker next to them accepts any other colour.
* *Follow Windows light / dark mode* switches to Paper while Windows is in light mode.

## Sessions
* **New session**: `Ctrl+Shift+N` or the **+** button in the sidebar. Choose SSH, SFTP, RDP, VNC, Telnet,
  Serial or Local Terminal.
* **Connect**: double-click a session, press Enter on it, or search with `Ctrl+K`.
* **Organize**: right-click for rename, duplicate, favorite, move, delete. Drag sessions and folders onto
  folders. `Ctrl`/`Shift`-click selects several sessions for bulk actions.
* **Search**: free text, or qualifiers `tag:web`, `env:prod`, `proto:ssh`, `is:fav`, `host:`, `user:`.
* **Import / export**: sidebar sort menu → Import/Export. Exports never contain passwords or keys.
* **OpenSSH config**: sidebar menu → *Import from ~/.ssh/config…* shows every host with what will be
  imported; hosts already in NexTerm are greyed out, and options NexTerm does not support (ProxyCommand,
  LocalForward…) are listed. *Export as SSH config…* writes the selected (or all) SSH sessions.
* **Bulk edit**: select several sessions, right-click → *Edit N sessions…* to change their environment,
  folder, favorite flag or tags.
* **Agent forwarding**: in an SSH session's settings, *Forward SSH agent* lets that server use your local
  agent's keys. Only enable it on servers you trust.

## Passwords and keys
* Leave the credential empty to be asked at connect time (the value is used once and not stored).
* Or create a credential in **Credential Vault** and pick it in the session. It is stored in Windows
  Credential Manager / macOS Keychain / Secret Service.
* On a Linux machine without a keyring, NexTerm keeps secrets in an encrypted vault file instead. It asks
  you to choose a master password the first time, then to unlock the vault at each start (**Later** lets
  you work without it: connections ask for passwords). There is no way to recover a forgotten master
  password.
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
* **Server status bar**: under a connected SSH terminal, a bar shows the server's CPU (with a short
  history curve), memory, upload/download, uptime, user and disk usage (orange from 80 %, red from 90 %).
  Hover an item for details. It refreshes every 3 s over the terminal's own connection; change the
  interval or turn it off in Settings → Terminal, or hide it with its ✕. Works with Linux, macOS, FreeBSD
  and Windows (OpenSSH) servers.
* **X11 forwarding** (session editor, SSH options): graphical programs started on the server (`xclock`, `gedit`…)
  open on your screen. Start a local X server first: VcXsrv, X410 or Xming on Windows (display
  `localhost:0.0`), XQuartz on macOS. The server needs `X11Forwarding yes` and `xauth`.
* **Mosh** (session editor → **Use Mosh**): keeps the session alive across network changes and sleep.
  The server needs `mosh-server` and UDP ports 60000–61000 open; this computer needs `mosh-client`
  (`apt install mosh`, `brew install mosh`; there is no official Windows build).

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
  (and at every start).
* **Drag to your computer (Windows):** drag files from the explorer beside the terminal to Explorer or the
  desktop. Keep the mouse button down while NexTerm fetches them (a notice says so); they are copied to a
  private folder first, then dropped where you release. Files only, up to 100 files and 512 MB; use Download
  for folders. On Linux and macOS, use Download.
* **Follow the terminal:** with the ⟳ folder button on, the explorer goes to the shell's folder after every
  `cd`. The shell must report its folder (OSC 7): many do already. If yours does not, click **Set up** in the
  explorer: NexTerm types one line in that terminal (visible, for that shell only; add it to `~/.bashrc` or
  `~/.zshrc` to keep it).

## SSH keys, tunnels, multi-exec, macros
* **SSH Keys**: generate or import keys, copy the public key, and pick a key in a session's settings.
* **Tunnels**: local (`localhost:3307 → db:3306`), remote, or dynamic (SOCKS5). Tunnels can start
  automatically when you open their session.
* **Multi-exec**: choose servers (or open terminals), type commands, review the preview, run. Results are
  shown per server; disconnected or failing servers are reported.
* **Macros**: a list of commands and delays. A macro shortcut always opens a preview before sending.
  A command step can run *Always*, *If previous OK* or *If previous failed* (e.g. `make test`, then
  `deploy` if OK, `rollback` if failed). Conditional macros run on servers only, since typing into a
  terminal gives no exit code.
* **Keyboard shortcuts**: Settings → Keyboard shortcuts. Click a shortcut and press the new combination
  (Ctrl, Alt or a function key is required); conflicts are refused; each one can be reset.

## Remote desktop
* **VNC** sessions open in a tab. Use the toolbar for scaling, full screen, Ctrl+Alt+Del and clipboard.
* **RDP** sessions open in a tab too. The desktop takes the size of the tab (or the resolution set in the
  session). The first connection shows the server's certificate fingerprint: compare it with the one your
  administrator gives you, then **Trust and connect**; your password is only sent after that. The toolbar
  has scaling, Ctrl+Alt+Del, the clipboard switch, **Type clipboard** (types the local clipboard text, for
  fields that refuse paste), full screen and **Open in external client**, which hands the session to FreeRDP
  or the Windows Remote Desktop client for multi-monitor, drives, printers or audio.
* **RDP clipboard:** text copied on the remote desktop can be pasted on your computer, and the other way
  round. To stop sharing, click the clipboard button in the RDP toolbar (or Settings → Security); NexTerm then
  only shows a notice with **Copy locally**, and **Send clipboard** sends yours once.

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
