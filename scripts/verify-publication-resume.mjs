#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { verifyReleaseDescriptorSignature } from "./distribution-homebrew.render.bundle.mjs";

const sha256Pattern = /^[a-f0-9]{64}$/;
const positiveInteger = /^[1-9][0-9]*$/;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const unpackagedFiles = new Set(["SHA256SUMS", "jobctrl.rb", "jobctrl-release-audit.tar"]);
const releaseBase = "https://releases.jobctrl.dev/v1";

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function canonicalReleaseUrls(archiveName, buildId) {
  const descriptorUrl = `${releaseBase}/stable/darwin-arm64.json`;
  const immutableBase = `${releaseBase}/artifacts/${buildId}`;
  return { descriptorUrl, descriptorSignatureUrl: `${descriptorUrl}.sig`, immutableBase,
    immutableDescriptorUrl: `${immutableBase}/release-descriptor.json`,
    immutableDescriptorSignatureUrl: `${immutableBase}/release-descriptor.json.sig`,
    immutableChannelPointerUrl: `${immutableBase}/channel-pointer.json`, artifactUrl: `${immutableBase}/${archiveName}`,
    installerUrl: `${immutableBase}/jobctrl-installer`, installScriptUrl: `${immutableBase}/install.sh` };
}

function input(name, pattern) {
  const value = process.env[name];
  assert.ok(value && (!pattern || pattern.test(value)), `Missing or invalid ${name}`);
  return value;
}

async function fetchBytes(url, headers = {}) {
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(30_000) });
  assert.ok(response.ok, `GET ${url} returned HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function matching(items, name) {
  const matches = items.filter((item) => item.name === name);
  assert.equal(matches.length, 1, `Expected one original ${name}`);
  return matches[0];
}

async function originalCandidate({ runId, tag, commit }) {
  const repo = input("GITHUB_REPOSITORY", /^[a-zA-Z0-9][a-zA-Z0-9.-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
  const token = input("GH_TOKEN");
  const api = async (endpoint) => {
    const bytes = await fetchBytes(`https://api.github.com/repos/${repo}/${endpoint}`, {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    });
    try { return JSON.parse(bytes); }
    catch { throw new Error(`GitHub returned invalid JSON for ${endpoint}`); }
  };
  const runPath = `actions/runs/${runId}`;
  const [run, tagged, lineage, { jobs }, { artifacts }] = await Promise.all([
    api(runPath), api(`commits/${tag}`), api(`compare/${commit}...main?per_page=1`),
    api(`${runPath}/jobs?per_page=100&filter=latest`), api(`${runPath}/artifacts?per_page=100`),
  ]);
  assert.ok(run.path === ".github/workflows/release-distribution.yml" && run.event === "workflow_dispatch"
    && run.head_branch === tag && run.head_sha === commit && run.status === "completed" && run.conclusion === "failure",
  "Original run must be the failed release workflow at the exact release tag and commit");
  assert.ok(tagged.sha === commit && ["ahead", "identical"].includes(lineage.status), "Original release tag must still point to its audited main commit");
  const requiredJobs = [
    "Resolve the audited release identity and protected public trust",
    "Preflight checkout-free GitHub publication access",
    "Build unsigned candidate once",
    ...[1, 2, 3, 4].map((shard) => `Qualify the extracted unsigned candidate / Installed Chromium (${shard}/4)`),
    "Sign and notarize on a fresh protected runner",
    "Package signed audit evidence without credentials",
    "Qualify the latest stable transition",
    "Publish the signed immutable candidate from a fresh runner",
  ];
  for (const name of requiredJobs) assert.equal(matching(jobs, name).conclusion, "success", `Original release gate did not pass: ${name}`);
  const smoke = matching(jobs, "Smoke public assets and verify the native and Homebrew lifecycles");
  assert.equal(smoke.conclusion, "failure", "Original smoke job must have failed");
  assert.equal(matching(smoke.steps, "Smoke immutable descriptor, installer, artifact, and lifecycle").conclusion, "success",
    "Original immutable native smoke must have passed");
  assert.equal(matching(smoke.steps, "Verify formula promotion evidence").conclusion, "success", "Original formula identity must have been verified");
  assert.equal(matching(smoke.steps, "Audit, install, test, and run the rendered formula lifecycle").conclusion, "failure",
    "Original release must have stopped at Homebrew verification");
  const artifact = matching(artifacts, `jobctrl-release-candidate-${runId}`);
  assert.ok(artifact.expired === false && Number.isSafeInteger(artifact.id) && artifact.id > 0
    && /^sha256:[a-f0-9]{64}$/.test(artifact.digest), "Original candidate artifact has no live GitHub digest");
  return artifact;
}

async function signedChecksumClosure(root, archiveName) {
  const files = new Set();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const relative = path.relative(root, path.join(entry.parentPath, entry.name));
    if (entry.isDirectory()) continue;
    assert.ok(entry.isFile(), "Release candidate contains a non-regular asset");
    files.add(relative);
  }
  for (const name of [archiveName, "install.sh", "jobctrl-installer", "channel-pointer.json", "release-descriptor.json", "release-descriptor.json.sig",
    "manifest.json", "manifest.sig", "release-keys.json", "release-metadata.json", "audit/notarization.json", "audit/notary-log.json",
    "audit/publication-status.json", "audit/pre-sign-verification.json", "audit/size-report.json", ...unpackagedFiles]) {
    assert.ok(files.has(name), `Release candidate is missing ${name}`);
  }
  const index = await readFile(path.join(root, "SHA256SUMS"), "utf8");
  const hashed = new Set();
  for (const line of index.trimEnd().split("\n")) {
    const match = /^([a-f0-9]{64})  (\S+)$/.exec(line);
    assert.ok(match, "Release checksums contain a malformed entry");
    const [, digest, name] = match;
    assert.ok(files.has(name) && !hashed.has(name) && !unpackagedFiles.has(name), "Release checksums reference an unexpected or duplicate asset");
    assert.equal(await sha256File(path.join(root, name)), digest, `Release checksum mismatch: ${name}`);
    hashed.add(name);
  }
  assert.equal(hashed.size + unpackagedFiles.size, files.size, "Release checksums must cover every finalized asset");
}

function checkPointer({ pointerRaw, descriptorRaw, signatureRaw, descriptor }) {
  const urls = canonicalReleaseUrls(`jobctrl-${descriptor.appVersion}-darwin-arm64.zip`, descriptor.buildId);
  assert.equal(descriptor.artifact.url, urls.artifactUrl, "Descriptor must select its canonical versioned archive");
  assert.deepEqual(JSON.parse(pointerRaw), { schemaVersion: 1, channel: "stable", platform: descriptor.platform,
    sourceCommit: descriptor.sourceCommit, buildId: descriptor.buildId, sequence: descriptor.sequence,
    descriptor: { url: urls.immutableDescriptorUrl, sha256: sha256(descriptorRaw) },
    signature: { url: urls.immutableDescriptorSignatureUrl, sha256: sha256(signatureRaw) } },
  "Channel pointer does not bind the exact signed descriptor and signature");
  return urls;
}

async function verifyPublicationResume(artifactReleaseDir) {
  assert.ok(artifactReleaseDir, "Usage: verify-publication-resume.mjs <artifactReleaseDir>");
  const root = path.resolve(artifactReleaseDir);
  assert.ok((await lstat(root)).isDirectory(), "Release candidate path must be a directory");
  const runId = input("RESUME_PUBLICATION_RUN_ID", positiveInteger);
  const tag = input("RELEASE_TAG", /^v[0-9]+\.[0-9]+\.[0-9]+$/);
  const commit = input("RELEASE_REF", /^[a-f0-9]{40}$/);
  const buildId = input("RELEASE_BUILD_ID");
  const version = tag.slice(1);
  assert.equal(buildId, `${version}-${commit}-darwin-arm64`, "Expected build must bind the release version, source and architecture");
  const sequence = Number(input("RELEASE_SEQUENCE", positiveInteger));
  const minimumSafeSequence = Number(input("MINIMUM_SAFE_SEQUENCE", positiveInteger));
  const revokedBuildIds = JSON.parse(input("REVOKED_BUILD_IDS"));
  const priorSha = input("EXPECTED_CHANNEL_POINTER_SHA256", sha256Pattern);
  const keyId = input("JOBCTRL_RELEASE_KEY_ID", /^[A-Za-z0-9._-]+$/);
  const keyBase64 = input("JOBCTRL_RELEASE_PUBLIC_KEY");
  const keyBytes = Buffer.from(keyBase64, "base64");
  assert.ok(keyBytes.length === 32 && keyBytes.toString("base64") === keyBase64, "Protected Ed25519 key must be canonical raw base64");
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), keyBytes]), format: "der", type: "spki" });
  const trust = new Map([[keyId, publicKey]]);
  const archiveName = `jobctrl-${version}-darwin-arm64.zip`;
  const [artifact] = await Promise.all([originalCandidate({ runId, tag, commit }), signedChecksumClosure(root, archiveName)]);
  const read = (name) => readFile(path.join(root, name), "utf8");
  const [descriptorRaw, signatureRaw, pointerRaw, manifestRaw, manifestSignatureRaw, trustRaw, metadataRaw] = await Promise.all([
    "release-descriptor.json", "release-descriptor.json.sig", "channel-pointer.json", "manifest.json", "manifest.sig", "release-keys.json", "release-metadata.json",
  ].map(read));
  const descriptor = verifyReleaseDescriptorSignature({ descriptorRaw, signatureRaw, trust });
  assert.ok(descriptor.buildId === buildId && descriptor.sourceCommit === commit && descriptor.appVersion === version,
    "Signed descriptor does not match the original release identity");
  assert.ok(descriptor.sequence === sequence && descriptor.minimumSafeSequence === minimumSafeSequence, "Signed release policy counters differ from the requested continuation");
  assert.deepEqual(descriptor.revokedBuildIds, revokedBuildIds, "Signed revocations differ from the requested continuation");
  assert.ok(!descriptor.revokedBuildIds.includes(buildId), "Cannot promote a revoked candidate");
  const manifestSignature = JSON.parse(manifestSignatureRaw);
  assert.ok(manifestSignature.schemaVersion === 1 && manifestSignature.status === "signed" && manifestSignature.manifestKeyId === keyId
    && manifestSignature.manifestAlgorithm === "ed25519" && manifestSignature.promotable === true, "Manifest signature is not promotable");
  const signature = Buffer.from(manifestSignature.signature, "base64");
  assert.ok(signature.length === 64 && signature.toString("base64") === manifestSignature.signature
    && verify(null, Buffer.from(`jobctrl:manifest:v1\0${manifestRaw}`), publicKey, signature), "Manifest signature did not verify");
  assert.deepEqual(JSON.parse(trustRaw), { schemaVersion: 1, keys: { [keyId]: keyBase64 } }, "Release trust differs from protected verification key");
  const manifest = JSON.parse(manifestRaw);
  assert.ok(manifest.schemaVersion === 1 && manifest.buildId === buildId && manifest.appVersion === version
    && manifest.releaseChannel === "stable" && manifest.platform.id === "darwin-arm64"
    && manifest.signing.codeSigning === "developer-id" && manifest.signing.notarized === true, "Signed manifest does not describe the notarized stable candidate");
  const manifestSha256 = sha256(manifestRaw);
  assert.equal(manifestSha256, descriptor.artifact.manifestSha256, "Descriptor does not bind the exact signed manifest");
  const installers = manifest.files.filter((file) => file.path === "launcher/jobctrl-installer");
  const installerSha256 = await sha256File(path.join(root, "jobctrl-installer"));
  assert.ok(installers.length === 1 && installers[0].type === "file" && installers[0].sha256 === installerSha256,
    "Standalone installer differs from the signed manifest");
  const archive = path.join(root, archiveName);
  assert.equal((await lstat(archive)).size, descriptor.artifact.sizeBytes, "ZIP size differs from the signed descriptor");
  assert.equal(await sha256File(archive), descriptor.artifact.sha256, "ZIP digest differs from the signed descriptor");
  const urls = checkPointer({ pointerRaw, descriptorRaw, signatureRaw, descriptor });
  const metadata = JSON.parse(metadataRaw);
  const descriptorSha256 = sha256(descriptorRaw);
  const channelPointerSha256 = sha256(pointerRaw);
  assert.ok(metadata.status === "signed-notarized-release-candidate" && metadata.pypiPublicationAuthorized === false
    && metadata.channel === "stable" && metadata.buildId === buildId && metadata.appVersion === version && metadata.sourceCommit === commit
    && metadata.archive?.file === archiveName && metadata.archive.sha256 === descriptor.artifact.sha256
    && metadata.archive.sizeBytes === descriptor.artifact.sizeBytes && metadata.archive.url === urls.artifactUrl
    && metadata.installer?.file === "jobctrl-installer" && metadata.installer.sha256 === installerSha256 && metadata.installer.url === urls.installerUrl
    && metadata.manifest?.sha256 === manifestSha256 && metadata.descriptor?.sha256 === descriptorSha256
    && metadata.channelPointer?.sha256 === channelPointerSha256 && metadata.channelPointer.url === urls.immutableChannelPointerUrl,
  "Signed-candidate metadata differs from verified release authority");
  assert.deepEqual(metadata.publicationUrls, urls, "Candidate metadata must use the exact canonical publication URLs");

  const [publicDescriptor, publicSignature, publicPointer, priorRaw] = await Promise.all([
    urls.immutableDescriptorUrl, urls.immutableDescriptorSignatureUrl, urls.immutableChannelPointerUrl, urls.descriptorUrl,
  ].map((url) => fetchBytes(url, { "cache-control": "no-cache" })));
  assert.ok(publicDescriptor.equals(Buffer.from(descriptorRaw)) && publicSignature.equals(Buffer.from(signatureRaw))
    && publicPointer.equals(Buffer.from(pointerRaw)), "Public immutable descriptor, signature or pointer differs from the signed candidate");
  assert.equal(sha256(priorRaw), priorSha, "The live stable pointer no longer matches the expected predecessor");
  const prior = JSON.parse(priorRaw);
  assert.ok(prior.channel === "stable" && prior.sequence < sequence, "The candidate must advance the live stable sequence");
  assert.match(prior.buildId, /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/);
  const priorBase = `${releaseBase}/artifacts/${prior.buildId}`;
  const [priorDescriptorRaw, priorSignatureRaw] = await Promise.all([
    `${priorBase}/release-descriptor.json`, `${priorBase}/release-descriptor.json.sig`,
  ].map(async (url) => (await fetchBytes(url)).toString("utf8")));
  const predecessor = verifyReleaseDescriptorSignature({ descriptorRaw: priorDescriptorRaw, signatureRaw: priorSignatureRaw, trust });
  checkPointer({ pointerRaw: priorRaw, descriptorRaw: priorDescriptorRaw, signatureRaw: priorSignatureRaw, descriptor: predecessor });
  assert.ok(minimumSafeSequence >= predecessor.minimumSafeSequence && predecessor.revokedBuildIds.every((id) => revokedBuildIds.includes(id)),
    "The candidate must preserve the stable safety floor and every previous revocation");

  return { schemaVersion: 1, originalRunId: runId, originalCandidateArtifactId: artifact.id,
    originalCandidateArtifactDigest: artifact.digest, tag, sourceCommit: commit, buildId, sequence, minimumSafeSequence,
    revokedBuildIds, descriptorSha256, manifestSha256, installerSha256, artifactSha256: descriptor.artifact.sha256,
    channelPointerSha256, predecessorPointerSha256: priorSha, predecessorBuildId: prior.buildId, predecessorSequence: prior.sequence };
}

try {
  assert.ok(process.argv.length === 3, "Usage: verify-publication-resume.mjs <artifactReleaseDir>");
  process.stdout.write(`${JSON.stringify(await verifyPublicationResume(process.argv[2]))}\n`);
} catch (error) {
  // An HTTP response body or credentials must never be printed by this verifier.
  process.stderr.write(`Publication recovery verification failed: ${error.message}\n`);
  process.exitCode = 1;
}
