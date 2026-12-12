// Builds the Tauri config override used by the release workflow, from what
// the repository has configured. Nothing here is secret: it only reads
// whether secrets exist and the (public) certificate thumbprint.
//
//   node scripts/release-config.mjs <output.json>
//
// Environment:
//   HAS_UPDATER_KEY=1        TAURI_SIGNING_PRIVATE_KEY is set → signed updater artifacts
//   WINDOWS_CERT_THUMBPRINT  thumbprint of the imported code-signing certificate
//   WINDOWS_TIMESTAMP_URL    RFC 3161 timestamp server (default: DigiCert)
//   AZURE_SIGNING=1          sign with Azure Trusted Signing (trusted-signing-cli), with
//   AZURE_SIGNING_ENDPOINT / AZURE_SIGNING_ACCOUNT / AZURE_SIGNING_PROFILE
import { readFileSync, writeFileSync } from "node:fs";

const out = process.argv[2];
if (!out) {
  console.error("usage: node scripts/release-config.mjs <output.json>");
  process.exit(2);
}

const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const override = { bundle: { windows: {} } };
const notes = [];

if (process.env.HAS_UPDATER_KEY === "1") {
  if (!conf.plugins?.updater?.pubkey) {
    console.error(
      "TAURI_SIGNING_PRIVATE_KEY is set but plugins.updater.pubkey is empty in src-tauri/tauri.conf.json.\n" +
        "Put the public key printed by `npx tauri signer generate` there, or the app could not verify updates.",
    );
    process.exit(1);
  }
  override.bundle.createUpdaterArtifacts = true;
  notes.push("signed updater artifacts: on");
} else {
  notes.push("signed updater artifacts: off (no TAURI_SIGNING_PRIVATE_KEY secret)");
}

const thumb = (process.env.WINDOWS_CERT_THUMBPRINT ?? "").trim();
if (thumb) {
  if (!/^[0-9A-Fa-f]{40}$/.test(thumb)) {
    console.error(`invalid certificate thumbprint '${thumb}'`);
    process.exit(1);
  }
  override.bundle.windows.certificateThumbprint = thumb;
  override.bundle.windows.timestampUrl = process.env.WINDOWS_TIMESTAMP_URL || "http://timestamp.digicert.com";
  notes.push("Windows code signing: certificate");
} else if (process.env.AZURE_SIGNING === "1") {
  // Azure Trusted Signing. Endpoint, account and profile names are not secret;
  // the credentials (AZURE_CLIENT_ID/SECRET/TENANT_ID) stay in the environment.
  const { AZURE_SIGNING_ENDPOINT: e, AZURE_SIGNING_ACCOUNT: a, AZURE_SIGNING_PROFILE: c } = process.env;
  if (!e || !a || !c) {
    console.error("AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT and AZURE_SIGNING_PROFILE are required for Azure signing");
    process.exit(1);
  }
  const safe = /^[\w.:/-]+$/;
  if (![e, a, c].every((v) => safe.test(v))) {
    console.error("unexpected characters in the Azure signing settings");
    process.exit(1);
  }
  override.bundle.windows.signCommand = `trusted-signing-cli -e ${e} -a ${a} -c ${c} -d NexTerm %1`;
  notes.push("Windows code signing: Azure Trusted Signing");
} else {
  notes.push("Windows code signing: off (unsigned installers show a SmartScreen warning)");
}

writeFileSync(out, JSON.stringify(override, null, 2));
console.log(notes.join("\n"));
