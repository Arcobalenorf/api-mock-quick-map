import { readdir } from "node:fs/promises";
import { join } from "node:path";

export async function listFiles(dir, prefix = "") {
  const files = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.isDirectory()) files.push(...(await listFiles(join(dir, item.name), prefix + item.name + "/")));
    else if (item.isFile()) files.push(prefix + item.name);
    else throw new Error("Unsupported build output " + item.name);
  }
  return files.sort();
}
