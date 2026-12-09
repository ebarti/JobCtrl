#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
scratch="$(mktemp -d "${1:?pass an existing scratch directory}/jobctrl-formula-audit.XXXXXXXX")"
tap="jobctrl/formula-audit-$(basename "$scratch" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')"
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1 HOMEBREW_DEVELOPER=1
export XDG_CONFIG_HOME="$scratch/config"
tap_created=false
cleanup() {
  status=$?
  if [[ "$tap_created" = true ]]; then
    brew untap "$tap" >/dev/null || status=1
  fi
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT

# Exercise the exact release renderer and Homebrew's offline strict audit with
# ephemeral trust. These metadata and keys never enter release artifacts.
node --input-type=module - "$scratch/jobctrl.rb" <<'NODE'
import { generateKeyPairSync, sign } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { renderHomebrewFormula } from "./scripts/distribution-homebrew.render.bundle.mjs";

const { version: appVersion } = JSON.parse(await readFile("package.json", "utf8"));
const buildId = `${appVersion}-formula-audit-darwin-arm64`;
const base = `https://releases.jobctrl.dev/v1/artifacts/${buildId}`;
const descriptorRaw = JSON.stringify({
  schemaVersion: 1,
  channel: "stable",
  sequence: 1,
  minimumSafeSequence: 1,
  revokedBuildIds: [],
  buildId,
  appVersion,
  sourceCommit: "a".repeat(40),
  platform: { id: "darwin-arm64", os: "darwin", arch: "arm64" },
  artifact: {
    url: `${base}/jobctrl-${appVersion}-darwin-arm64.zip`,
    sha256: "b".repeat(64),
    manifestSha256: "c".repeat(64),
    sizeBytes: 1,
    archiveType: "zip",
  },
});
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keyId = "formula-audit";
const signatureRaw = JSON.stringify({
  schemaVersion: 1,
  status: "signed",
  algorithm: "ed25519",
  keyId,
  signature: sign(null, Buffer.from(`jobctrl:release-descriptor:v1\0${descriptorRaw}`), privateKey).toString("base64"),
});
const { formula } = await renderHomebrewFormula({
  descriptorRaw, signatureRaw, descriptorUrl: `${base}/release-descriptor.json`,
  trust: new Map([[keyId, publicKey]]),
});
await writeFile(process.argv[2], formula);
NODE

ruby -c "$scratch/jobctrl.rb"
tap_path="$(brew --repository "$tap")"
test ! -e "$tap_path" && test ! -L "$tap_path" || exit 1
brew tap-new --no-git "$tap"
tap_created=true
install -m 0644 "$scratch/jobctrl.rb" "$tap_path/Formula/jobctrl.rb"
brew trust --formula "$tap/jobctrl"
brew audit --strict --formula "$tap/jobctrl"
