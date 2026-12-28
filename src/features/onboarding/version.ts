// Tiny dotted-numeric version comparison for the "what's new" gate. Not a full
// semver implementation: it compares the numeric `major.minor.patch` core and
// ignores any pre-release/build suffix (everything after the first `-` or `+`),
// which is all the what's-new "has the version advanced?" check needs.

function core(v: string): number[] {
  return v
    .split(/[-+]/, 1)[0]
    .split(".")
    .map((p) => Number.parseInt(p, 10) || 0);
}

/** `true` when version `a` is strictly older than version `b`. */
export function versionLt(a: string, b: string): boolean {
  const pa = core(a);
  const pb = core(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db;
  }
  return false;
}
