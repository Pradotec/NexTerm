# NexTerm user guide

## Sessions
* **New session**: `Ctrl+Shift+N` or the **+** button in the sidebar. Choose SSH or Local Terminal (other
  types can be saved already and will work when their engine ships).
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
