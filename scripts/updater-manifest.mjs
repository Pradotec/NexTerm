// Writes the Tauri updater manifest (latest.json) from the signed artifacts
// the release workflow collected.
//
//   node scripts/updater-manifest.mjs <dir> <tag> <download-base-url>
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, tag, base] = process.argv.slice(2);
if (!dir || !tag || !base) {
  console.error("usage: node scripts/updater-manifest.mjs <dir> <tag> <download-base-url>");
  process.exit(2);
}
const version = tag.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version)) {
  console.error(`'${tag}' is not a version tag (expected v1.2.3)`);
  process.exit(1);
}

// Updater platform → file the app downloads (its .sig sits next to it). The
// names carry the version, matching what the release workflow uploads.
const targets = {
  "windows-x86_64": `NexTerm_${version}_x64-setup.exe`,
  "linux-x86_64": `NexTerm_${version}_amd64.AppImage`,
  "darwin-aarch64": `NexTerm_${version}_aarch64.app.tar.gz`,
};

const platforms = {};
for (const [platform, file] of Object.entries(targets)) {
  const sig = join(dir, `${file}.sig`);
  if (!existsSync(join(dir, file)) || !existsSync(sig)) continue;
  platforms[platform] = { signature: readFileSync(sig, "utf8").trim(), url: `${base}/${file}` };
}
if (Object.keys(platforms).length === 0) {
  console.error("no signed updater artifacts found");
  process.exit(1);
}

process.stdout.write(
  JSON.stringify(
    {
      version,
      notes: `NexTerm ${version}. See CHANGELOG.md for what changed.`,
      pub_date: new Date().toISOString(),
      platforms,
    },
    null,
    2,
  ) + "\n",
);
