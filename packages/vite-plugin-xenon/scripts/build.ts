import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

const packageRoot = join(import.meta.dir, "..");
const repositoryRoot = join(packageRoot, "..", "..");
const out = join(packageRoot, "dist");

await rm(out, { recursive: true, force: true });
await mkdir(join(out, "runtime"), { recursive: true });

const result = await Bun.build({
  entrypoints: [
    join(packageRoot, "src", "index.ts"),
    join(repositoryRoot, "src", "cli.ts"),
  ],
  outdir: out,
  target: "bun",
  format: "esm",
  external: ["vite"],
  naming: "[name].[ext]",
});
if (!result.success) throw new AggregateError(result.logs, "bundling the Xenon Vite plugin failed");

const runtime = await Bun.build({
  entrypoints: [join(repositoryRoot, "src", "runtime", "stacktrace.ts")],
  outdir: join(out, "runtime"),
  target: "bun",
  format: "esm",
  naming: "stacktrace.ts",
});
if (!runtime.success) throw new AggregateError(runtime.logs, "bundling the stacktrace preload failed");

const typescriptLib = dirname(Bun.resolveSync("typescript", repositoryRoot));
for (const file of await readdir(typescriptLib)) {
  if (/^lib\..*\.d\.ts$/.test(file)) await cp(join(typescriptLib, file), join(out, file));
}

await cp(join(packageRoot, "src", "index.d.ts"), join(out, "index.d.ts"));

console.log(`built portable Xenon Vite plugin and compiler at ${out}`);
