import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// Include the license texts of runtime packages, even when the bundler
// removes comments. The font subsets have their own files in public/licenses.
const root = resolve(import.meta.dirname, "..");
await copyFile(join(root, "LICENSE"), join(root, "dist/LICENSE"));
const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
const groups = new Map();
for (const [directory, metadata] of Object.entries(lock.packages)) {
  if (!directory || metadata.dev) continue;
  const name = directory.split("node_modules/").at(-1);
  if (name === "@fontsource-variable/geist" || name === "@fontsource-variable/jetbrains-mono") continue;
  const license = (await readFile(join(root, directory, "LICENSE"), "utf8")).trim();
  if (!license) throw new Error("Missing license for " + name);
  if (!groups.has(license)) groups.set(license, []);
  groups.get(license).push(name + " " + metadata.version);
}
const notices = [...groups].map(([license, names]) => names.sort().join("\n") + "\n\n" + license);
await writeFile(
  join(root, "dist/licenses/dependencies.txt"),
  notices.join("\n\n----------------------------------------\n\n") + "\n",
);
