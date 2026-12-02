import { constants } from "node:fs";
import { access, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function fileExists(path: string): Promise<boolean> {
  return access(path, constants.F_OK).then(() => true, () => false);
}

export const readText = (path: string) => readFile(path, "utf8");

export async function writeText(path: string, text: string): Promise<void> {
  await writeFile(path, text, "utf8");
}

export async function walkFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const visit = async (dir: string, prefix: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") await visit(join(dir, entry.name), relative);
      } else if (entry.isFile()) files.push(relative);
    }
  };
  await visit(root, "");
  return files.sort();
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp === 0x200d || (cp >= 0x300 && cp <= 0x36f) || (cp >= 0xfe00 && cp <= 0xfe0f)) continue;
    width += cp < 0x1100 || (cp >= 0x1f1e6 && cp <= 0x1f1ff)
      ? 1
      : cp >= 0x1f300 || cp <= 0x115f || cp >= 0x2329 && cp <= 0x232a
        || cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f
        || cp >= 0xac00 && cp <= 0xd7a3
        || cp >= 0xf900 && cp <= 0xfaff
        || cp >= 0xfe10 && cp <= 0xfe19
        || cp >= 0xfe30 && cp <= 0xfe6f
        || cp >= 0xff00 && cp <= 0xff60
        || cp >= 0xffe0 && cp <= 0xffe6
        ? 2
        : 1;
  }
  return width;
}
