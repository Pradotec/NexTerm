// "Open in new window" (pop-out) support.
//
// A pop-out window loads the app with `?popout=<sessionId>` and renders that one
// session as its sole content — a FRESH instance (a terminal makes a new
// connection; SFTP / remote-desktop / monitor open fresh), never a move of the
// live session. `parsePopout` is the pure helper that reads the parameter; it is
// deliberately side-effect-free so it can be unit-tested and so the normal app
// path is untouched when the parameter is absent.

/**
 * Extracts the `popout` session id from a URL query string.
 *
 * Returns the trimmed id when `?popout=<id>` is present and non-empty, otherwise
 * `null`. Accepts a leading "?" or not. Only the first `popout` value is used.
 *
 * @param search a location search string, e.g. `"?popout=abc"` or `"popout=abc"`.
 */
export function parsePopout(search: string | null | undefined): string | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const id = params.get("popout");
  if (id === null) return null;
  const trimmed = id.trim();
  return trimmed === "" ? null : trimmed;
}
