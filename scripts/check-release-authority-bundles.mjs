import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundles = [
  ["distribution-release-finalizer-entry.mjs", "distribution-release.finalizer.bundle.mjs"],
  ["distribution-homebrew-render-entry.mjs", "distribution-homebrew.render.bundle.mjs"],
];

for (const [entry, bundle] of bundles) {
  const bundlePath = path.join(root, "scripts", bundle);
  const { outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: [`scripts/${entry}`],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: bundlePath,
    write: false,
  });
  const tracked = await readFile(bundlePath);
  if (!tracked.equals(outputFiles[0].contents)) {
    throw new Error(`scripts/${bundle} differs from a fresh build of scripts/${entry}`);
  }
  const digest = createHash("sha256").update(tracked).digest("hex");
  const checksum = await readFile(`${bundlePath}.sha256`, "utf8");
  if (checksum !== `${digest}  ${bundle}\n`) {
    throw new Error(`scripts/${bundle}.sha256 does not match the tracked bundle`);
  }
  console.log(`Verified scripts/${bundle} and its SHA-256 digest`);
}
