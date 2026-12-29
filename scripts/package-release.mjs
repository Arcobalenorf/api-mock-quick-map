import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { listFiles } from "./list-files.mjs";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const env = { ...process.env };
if (process.platform === "darwin" && env.MOCK_LOOPBACK_TEST === undefined) env.MOCK_LOOPBACK_TEST = "panel";

function run(file, args, cwd = root) {
  execFileSync(file, args, { cwd, env, stdio: "inherit" });
}

if (process.platform === "win32") {
  run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts/package-release.ps1"]);
} else {
  run("npm", ["run", "verify:release"]);
  if (env.PREVIOUS_DIST) run("npm", ["run", "verify:upgrade"]);
  run(process.execPath, ["scripts/verify-build.mjs"]);
  const manifest = JSON.parse(await readFile(join(dist, "manifest.json"), "utf8"));
  const stage = await mkdtemp(join(root, ".release-"));
  try {
    const archive = join(stage, "dist.zip");
    const extracted = join(stage, "unpacked");
    const files = await listFiles(dist);
    run("zip", ["-q", "-X", archive, ...files], dist);
    run("unzip", ["-q", archive, "-d", extracted]);
    assert.deepEqual(await listFiles(extracted), files);
    for (const file of files) {
      const expected = await readFile(join(dist, file));
      assert.ok(expected.equals(await readFile(join(extracted, file))), "Archive entry differs " + file);
    }
    const sha = createHash("sha256")
      .update(await readFile(archive))
      .digest("hex");
    const digestPath = join(stage, "dist.zip.sha256");
    await writeFile(digestPath, sha + "  dist.zip\n");
    await rename(archive, join(root, "dist.zip"));
    await rename(digestPath, join(root, "dist.zip.sha256"));
    console.log("Verified " + files.length + " entries and built API Mock v" + manifest.version, sha);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
