import { mkdir, readdir, rm, rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type CompileOptions, compileProject, type CompileResult, type SourceInput } from "./compiler.ts";
import { bundleOutputs } from "./bundle.ts";
import { entryFile } from "./codegen.ts";
import { renderAll, renderSummary } from "./diagnostics.ts";
import type { SemicolonStyle, TypeSyntax } from "./parser.ts";
import type { Span } from "./source.ts";
import { DependencyError, dependencyList, mergedGlobals, resolveDependencies } from "./project.ts";
import { fileExists, readText, walkFiles, writeText } from "./io.ts";

export interface Config {
  src: string;
  /** A library (`"library": true`): no main class, the modules only; it can't be run or bundled. */
  library: boolean;
  /**
   * Further source folders compiled with the project (`"sources": ["../ui-lib/src"]`), relative to
   * the project folder: a library's sources, used by several programs. Also the source folders of
   * the project's `"dependencies"` (see project.ts).
   */
  sources: string[];
  out: string;
  main: string;
  color: boolean;
  format: "pretty" | "json";
  maxErrors: number;
  denyWarnings: boolean;
  quiet: boolean;
  /** Emit `.js.map` files next to the output (on unless `--no-source-maps` / `"sourceMaps": false`). */
  sourceMaps: boolean;
  /** `ts`: write typed TypeScript instead of JavaScript (`--target ts` / `"target": "ts"`); no source maps. */
  target: "js" | "ts";
  /**
   * Bundle the compiled modules into one `xenon-main.js` (`--bundle` / `"bundle": true`); npm
   * packages, `node:`/`bun:` modules and the source folder's JavaScript files stay outside.
   */
  bundle: boolean;
  /** Object types exclude `null` unless written `T?` (the default; off with `--no-null-safety` / `"nullSafety": false`). */
  nullSafety: boolean;
  /** Packages the page loads as globals (`"globals": { "pizzip": "PizZip" }`): no import, a read of the global. */
  globals: Record<string, string>;
  /** Statement endings: `"semicolons": "always" | "never" | "any"` / `--semicolons` (default `any`). */
  semicolons: SemicolonStyle;
  typeSyntax: TypeSyntax;
  sourceTypeSyntax: Record<string, TypeSyntax>;
}

/** A problem with the project file (`xenon.json`) or what it names. */
export class ProjectError extends Error {}

/** `xenon.json` as written (every field optional and unchecked; `resolveConfig` checks them). */
export type ProjectJson = Partial<Record<keyof Config, unknown>> & { dependencies?: unknown };

/** Settings given another way (command-line flags, a plugin's options); they win over `xenon.json`. */
export interface ConfigOverrides {
  src?: string;
  out?: string;
  main?: string;
  target?: string;
  bundle?: boolean;
  maxErrors?: number;
  denyWarnings?: boolean;
  sourceMaps?: boolean;
  nullSafety?: boolean;
  semicolons?: string;
  typeSyntax?: string;
  color?: boolean;
  format?: "pretty" | "json";
  quiet?: boolean;
}

/** Reads `xenon.json`; `undefined` when there is none. */
export async function readProjectJson(path: string): Promise<ProjectJson | undefined> {
  if (!(await fileExists(path))) return undefined;
  try {
    return JSON.parse(await readText(path)) as ProjectJson;
  } catch (e) {
    throw new ProjectError(`invalid ${relative(process.cwd(), path)}: ${(e as Error).message}`);
  }
}

async function isDirectory(path: string): Promise<boolean> {
  const { stat } = await import("node:fs/promises");
  return stat(path).then((s) => s.isDirectory(), () => false);
}

/**
 * A project's settings: `xenon.json` (at `projectPath`, in the folder `root`) with the overrides
 * applied and the defaults filled in, checked, with its `"dependencies"` resolved into `sources`
 * and `globals`. Throws a `ProjectError` saying what's wrong.
 */
export async function resolveConfig(project: ProjectJson, root: string, projectPath: string, o: ConfigOverrides = {}): Promise<Config> {
  const where = relative(process.cwd(), projectPath) || "xenon.json";
  const target = o.target ?? (project.target as string | undefined) ?? "js";
  if (target !== "js" && target !== "ts") throw new ProjectError("--target must be js or ts");
  const bundle = o.bundle ?? !!project.bundle;
  if (bundle && target === "ts") throw new ProjectError("--bundle writes JavaScript: it can't be combined with --target ts");
  if (project.library === true && bundle) throw new ProjectError('a library ("library": true in xenon.json) has no main class to bundle from: bundle the program that uses it');
  const config: Config = {
    src: o.src ?? (project.src as string | undefined) ?? "src",
    sources: (project.sources as string[] | undefined) ?? [],
    library: project.library === true,
    out: o.out ?? (project.out as string | undefined) ?? "out",
    main: o.main ?? (project.main as string | undefined) ?? "Main",
    color: o.color ?? false,
    format: o.format ?? "pretty",
    maxErrors: o.maxErrors ?? Number(project.maxErrors ?? 50),
    denyWarnings: o.denyWarnings ?? !!project.denyWarnings,
    quiet: o.quiet ?? false,
    sourceMaps: o.sourceMaps ?? project.sourceMaps !== false,
    target,
    bundle,
    nullSafety: o.nullSafety ?? project.nullSafety !== false,
    globals: (project.globals as Record<string, string> | undefined) ?? {},
    semicolons: (o.semicolons ?? project.semicolons ?? "any") as Config["semicolons"],
    typeSyntax: (o.typeSyntax ?? project.typeSyntax ?? "actionscript") as Config["typeSyntax"],
    sourceTypeSyntax: {},
  };
  if (!["always", "never", "any"].includes(config.semicolons)) {
    throw new ProjectError(`${o.semicolons !== undefined ? "--semicolons" : '"semicolons" in xenon.json'} must be always, never or any`);
  }
  if (!["actionscript", "c"].includes(config.typeSyntax)) {
    throw new ProjectError(`${o.typeSyntax !== undefined ? "--type-syntax" : '"typeSyntax" in xenon.json'} must be actionscript or c`);
  }
  const sources = config.sources as unknown;
  if (!Array.isArray(sources) || sources.some((s) => typeof s !== "string" || s === "")) {
    throw new ProjectError('"sources" in xenon.json lists further source folders, e.g. ["../ui-lib/src"]');
  }
  for (const s of config.sources) {
    if (!(await isDirectory(resolve(root, s)))) throw new ProjectError(`source folder not found: ${s} (in "sources" of ${where})`);
  }
  const globals = config.globals as unknown;
  if (typeof globals !== "object" || globals === null || Array.isArray(globals) || Object.values(globals).some((v) => typeof v !== "string" || v === "")) {
    throw new ProjectError('"globals" in xenon.json maps package names to global names, e.g. { "pizzip": "PizZip" }');
  }
  // `"dependencies"`: other projects (libraries) whose source folders are compiled with this one.
  try {
    const deps = resolveDependencies(root, dependencyList(project.dependencies, where), { nullSafety: config.nullSafety, globals: config.globals });
    for (const d of deps) {
      if (!(await isDirectory(d.src))) throw new ProjectError(`dependency ${d.name} has no source folder ${relative(process.cwd(), d.src)}`);
    }
    config.sources = [...config.sources, ...deps.map((d) => d.src)];
    config.sourceTypeSyntax = Object.fromEntries(deps.map((d) => [d.src, d.typeSyntax]));
    config.globals = mergedGlobals(config.globals, deps);
  } catch (e) {
    if (e instanceof DependencyError) throw new ProjectError(e.message);
    throw e;
  }
  return config;
}

/**
 * What a build writes: the compiled modules, or with `bundle` one bundle of them, plus the copied
 * JavaScript files. Throws if bundling fails.
 */
export async function finalOutputs(result: CompileResult, config: Config, outDir: string): Promise<CompileResult> {
  if (!config.bundle) return result;
  await mkdir(outDir, { recursive: true });
  return { ...result, outputs: await bundleOutputs(result.outputs, outDir, config.sourceMaps) };
}

/** The command that runs a built program: with source maps, stack traces are mapped back to the `.xn` files. */
export function runCommand(config: Config, outDir: string, args: string[]): string[] {
  const maps = config.sourceMaps && config.target === "js";
  const runtime = typeof process.versions.bun === "string" ? "bun" : process.execPath;
  const packagedPreload = join(import.meta.dirname, "runtime", "stacktrace.js");
  const preload = maps
    ? typeof process.versions.bun === "string"
      ? ["--preload", existsSync(packagedPreload) ? packagedPreload : join(import.meta.dirname, "runtime", "stacktrace.ts")]
      : ["--import", packagedPreload]
    : [];
  return [runtime, ...preload, join(outDir, entryFile(config.target)), ...args];
}

/** Compiler options for a project: maps point from the output directory back to the sources. */
export function compileOptions(config: Config, root: string): CompileOptions {
  const sourceRoot = relative(resolve(root, config.out), resolve(root, config.src)).split(sep).join("/");
  const sourceMaps = config.sourceMaps && config.target === "js" ? { sourceRoot } : undefined;
  return { main: config.library ? null : config.main, maxErrors: config.maxErrors, sourceMaps, target: config.target, typeRoot: resolve(root, config.src), nullSafety: config.nullSafety, globals: config.globals, semicolons: config.semicolons, typeSyntax: config.typeSyntax };
}

/**
 * JavaScript files in the source folder, copied to the output as they are; their `.d.ts` files too
 * (not needed at run time, but they type the `--target ts` output).
 */
const ASSETS = "**/*.{js,mjs,cjs,json,d.ts,d.mts,d.cts}";

/** Reads the JavaScript files below the source root (not inside `node_modules`). */
export async function readAssets(srcRoot: string): Promise<SourceInput[]> {
  const paths = (await walkFiles(srcRoot))
    .filter((p) => /\.(?:js|mjs|cjs|json|d\.ts|d\.mts|d\.cts)$/.test(p))
    .sort();
  return Promise.all(paths.map(async (p) => ({ path: p, text: await readText(join(srcRoot, p)) })));
}

/** Reads every `.xn` file below the source root (paths use `/`). */
export async function readSources(srcRoot: string): Promise<SourceInput[]> {
  const paths = (await walkFiles(srcRoot)).filter((p) => p.endsWith(".xn"));
  return Promise.all(
    paths.map(async (p) => ({ path: p, text: await readText(join(srcRoot, p)) })),
  );
}

/** The project's source folder and its further ones (`"sources"`), as absolute paths. */
export function sourceRoots(config: Config, root: string): string[] {
  return [resolve(root, config.src), ...config.sources.map((s) => resolve(root, s))];
}

/**
 * Every `.xn` file of the project's source folders (or, with `assets`, its JavaScript files),
 * paths relative to their folder. Files from a further folder carry it (`root`), for source maps
 * and messages. The same path in two folders is an error: they would be the same module.
 */
export async function readProjectFiles(config: Config, root: string, assets = false): Promise<SourceInput[]> {
  const [own, ...more] = sourceRoots(config, root);
  const outDir = resolve(root, config.out);
  const files = await (assets ? readAssets : readSources)(own!);
  const seen = new Map(files.map((f) => [f.path, own!]));
  for (const dir of more) {
    const mapRoot = relative(outDir, dir).split(sep).join("/");
    for (const f of await (assets ? readAssets : readSources)(dir)) {
      const other = seen.get(f.path);
      if (other) throw new Error(`\`${f.path}\` is in two source folders: ${relative(process.cwd(), other) || "."} and ${relative(process.cwd(), dir) || "."}`);
      seen.set(f.path, dir);
      files.push({ ...f, root: { dir, mapRoot }, typeSyntax: config.sourceTypeSyntax[dir] });
    }
  }
  return files;
}

export function report(result: CompileResult, config: Config, srcRoot: string): boolean {
  const diags = result.diagnostics;
  // A library's warnings are its own project's to report (they'd fail `--deny-warnings` here).
  for (let i = diags.items.length - 1; i >= 0; i--) {
    const d = diags.items[i]!;
    if (d.severity !== "error" && d.labels.find((l) => l.primary)?.span.file.root) diags.items.splice(i, 1);
  }
  if (config.denyWarnings) for (const d of diags.items) if (d.severity === "warning") d.severity = "error";
  if (config.format === "json") {
    const json = diags.sorted().map((d) => ({
      ...d,
      labels: d.labels.map((l) => ({ ...l, span: spanJson(l.span) })),
      help: d.help.map((h) => ({ ...h, edits: h.edits?.map((e) => ({ ...e, span: spanJson(e.span) })) })),
    }));
    console.log(JSON.stringify(json, null, 2));
  } else if (diags.items.length > 0) {
    const displayPath = (f: { path: string; prelude: boolean; root?: { dir: string } }) =>
      f.prelude ? `<xenon prelude>/${f.path}` : relative(process.cwd(), join(f.root?.dir ?? srcRoot, f.path)) || f.path;
    process.stderr.write(renderAll(diags.sorted(), { color: config.color, displayPath }) + "\n\n");
    const summary = renderSummary(diags, config.color);
    if (summary) process.stderr.write(summary + "\n");
    const codes = [...new Set(diags.sorted().filter((d) => d.severity === "error" && d.code).map((d) => d.code!))];
    if (codes.length > 0) {
      const which = codes.length === 1 ? `this error, try \`xenon explain ${codes[0]}\`` : `an error, try \`xenon explain ${codes[0]}\``;
      process.stderr.write(`For more information about ${which}.\n`);
    }
  }
  return !diags.hasErrors;
}

function spanJson(s: Span) {
  return { file: s.file.path, start: s.start, end: s.end, ...s.file.position(s.start) };
}

export async function build(config: Config, root: string, emit: boolean): Promise<boolean> {
  const srcRoot = resolve(root, config.src);
  const started = performance.now();
  let sources: SourceInput[];
  let assets: SourceInput[] = [];
  try {
    sources = await readProjectFiles(config, root);
    if (emit) assets = await readProjectFiles(config, root, true);
  } catch (e) {
    process.stderr.write(`error: ${(e as Error).message}\n`);
    return false;
  }
  const result = compileProject(sources, { ...compileOptions(config, root), assets });
  const ok = report(result, config, srcRoot);
  if (!ok) return false;
  if (emit) {
    const outDir = resolve(root, config.out);
    try {
      await syncOutputs(await finalOutputs(result, config, outDir), outDir);
    } catch (e) {
      process.stderr.write(`error: ${(e as Error).message}\n${((e as AggregateError).errors ?? []).map((x) => `  ${x}`).join("\n")}\n`);
      return false;
    }
  }
  if (!config.quiet && config.format === "pretty") {
    const ms = Math.round(performance.now() - started);
    const what = emit ? `built ${sources.length} file${sources.length === 1 ? "" : "s"}` : `checked ${sources.length} file${sources.length === 1 ? "" : "s"}`;
    process.stderr.write(`${config.color ? "\x1b[32m✓\x1b[0m" : "✓"} ${what} in ${ms} ms\n`);
  }
  return true;
}


/** Source maps ride along with their module: they aren't counted as outputs of their own. */
export const isMap = (path: string) => path.endsWith(".map");

/** Writes outputs whose content changed; returns how many modules were written (maps not counted). */
export async function writeOutputs(result: CompileResult, outDir: string): Promise<number> {
  let written = 0;
  for (const o of result.outputs) {
    const target = join(outDir, o.path);
    await mkdir(resolve(target, ".."), { recursive: true });
    if (!(await fileExists(target)) || (await readText(target)) !== o.text) {
      await writeText(target, o.text);
      if (!isMap(o.path)) written++;
    }
  }
  return written;
}

/** Name of the file in the output directory listing what the last build wrote. */
export const MANIFEST = ".xenon-outputs";

/**
 * Writes the outputs and removes files the previous build produced but this one doesn't (outputs of
 * deleted/renamed sources, or files the compiler no longer emits). Only files listed in the manifest
 * are ever deleted, so hand-written files in the output directory are left alone.
 */
export async function syncOutputs(result: CompileResult, outDir: string): Promise<{ written: number; removed: number }> {
  const written = await writeOutputs(result, outDir);
  const now = new Set(result.outputs.map((o) => o.path));
  const removed = await removeStale(outDir, await readManifest(outDir), now);
  await writeText(join(outDir, MANIFEST), [...now].sort().join("\n") + "\n");
  return { written, removed };
}

async function readManifest(outDir: string): Promise<Set<string>> {
  const file = join(outDir, MANIFEST);
  if (!(await fileExists(file))) return new Set();
  return new Set((await readText(file)).split("\n").filter((l) => l && !l.includes("..")));
}

/** Removes output files that are no longer produced, and directories left empty by that. */
export async function removeStale(outDir: string, before: Set<string>, now: Set<string>): Promise<number> {
  let removed = 0;
  for (const path of before) {
    if (now.has(path)) continue;
    const target = join(outDir, path);
    await rm(target, { force: true });
    if (!isMap(path)) removed++;
    for (let dir = dirname(target); dir.startsWith(outDir + sep); dir = dirname(dir)) {
      if ((await readdir(dir).catch(() => ["?"])).length > 0) break;
      await rmdir(dir).catch(() => {});
    }
  }
  return removed;
}
