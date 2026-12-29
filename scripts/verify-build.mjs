import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { listFiles } from "./list-files.mjs";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const read = (path) => readFile(join(root, path), "utf8");
const pkg = JSON.parse(await read("package.json"));
const manifest = JSON.parse(await read("dist/manifest.json"));
assert.equal(manifest.version, pkg.version.replace(/^(\d+\.\d+)\.0$/, "$1"));
assert.deepEqual(manifest.permissions.toSorted(), ["activeTab", "debugger", "sidePanel", "storage"]);
for (const entry of [
  "host_permissions",
  "optional_host_permissions",
  "optional_permissions",
  "content_scripts",
]) {
  assert.equal(manifest[entry], undefined, "Review new extension access in " + entry);
}

// Vite copies public/ verbatim. Reject unreviewed files, including local test
// launchers, capture exports and source maps, before creating the archive.
const required = new Set([
  "manifest.json",
  manifest.background.service_worker,
  manifest.side_panel.default_path,
  "appearance.js",
  "sidepanel.js",
  "icons/mark.svg",
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  "LICENSE",
  "licenses/dependencies.txt",
  "licenses/geist.txt",
  "licenses/jetbrains-mono.txt",
]);
const allowedAsset = /^assets\/[\w-]+-[\w-]+\.(?:js|css|woff2)$/;
const locale = /^_locales\/[a-z]{2}(?:_[A-Z]{2})?\/messages\.json$/;
const files = await listFiles(dist);
for (const path of files) {
  if (!required.delete(path) && !allowedAsset.test(path) && !locale.test(path)) {
    throw new Error("Unexpected extension file " + path);
  }
}
assert.deepEqual([...required], [], "Missing required extension files");
assert.deepEqual(
  files.filter((file) => locale.test(file)),
  (await listFiles(join(root, "public/_locales"))).map((file) => "_locales/" + file),
  "Packaged Chrome locales differ from public/_locales",
);
assert.equal(await read("dist/LICENSE"), await read("LICENSE"));
assert.ok((await read("dist/licenses/dependencies.txt")).trim());
for (const font of ["geist", "jetbrains-mono"]) {
  assert.equal(
    await read(`dist/licenses/${font}.txt`),
    await read(`node_modules/@fontsource-variable/${font}/LICENSE`),
  );
}
console.log(`Verified ${files.length} files, permissions, license notices and version ${manifest.version}.`);
