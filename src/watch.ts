import { type FSWatcher, watch } from "node:fs";
import { type ChildProcess, spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { compileOptions, type Config, finalOutputs, isMap, readProjectFiles, report, runCommand, sourceRoots, syncOutputs } from "./build.ts";
import { compileProject, type SourceInput } from "./compiler.ts";
import { fileExists, readText } from "./io.ts";

export interface WatchOptions {
  /** Restart the program after every successful build (`--run`). */
  run: boolean;
  /** Clear the terminal before each build's output (default; `--no-clear` turns it off). */
  clear: boolean;
  /** Arguments passed to the program with `--run`. */
  args: string[];
  /** Re-reads xenon.json/flags when the project file changes. */
  reloadConfig: () => Promise<Config>;
  projectFile?: string;
}

/**
 * `xenon watch`: rebuilds on every change. Files are read once and then only when they change;
 * the project is re-checked as a whole (fast), only changed outputs are written, and outputs of
 * deleted files are removed. Resolves with the exit code when interrupted (Ctrl+C).
 */
export async function watchProject(initial: Config, root: string, opts: WatchOptions): Promise<number> {
  let config = initial;
  let srcRoot = resolve(root, config.src);
  let outDir = resolve(root, config.out);
  const cache = new Map<string, SourceInput>(); // source path → file
  const changed = new Set<string>(); // paths to re-read
  let rescan = true; // list the source directory again (files added/removed)
  let child: ChildProcess | undefined;
  let building = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const paint = (code: string, text: string) => (config.color ? `\x1b[${code}m${text}\x1b[0m` : text);

  const stopChild = async () => {
    if (!child) return;
    const c = child;
    child = undefined;
    c.kill();
    await new Promise<void>((done) => {
      if (c.exitCode !== null) return done();
      c.once("exit", () => done());
    });
  };

  const startChild = () => {
    const [command, ...args] = runCommand(config, outDir, opts.args);
    child = spawn(command!, args, { stdio: "inherit" });
  };

  const rebuild = async () => {
    if (building) {
      again = true;
      return;
    }
    building = true;
    try {
      const started = performance.now();
      let assets: SourceInput[];
      try {
        if (rescan) {
          const now = await readProjectFiles(config, root);
          cache.clear();
          for (const s of now) cache.set(s.path, s);
          rescan = false;
        } else {
          for (const path of changed) {
            const file = join(srcRoot, path);
            if (await fileExists(file)) cache.set(path, { path, text: await readText(file) });
            else cache.delete(path);
          }
        }
        // JavaScript files next to the sources are copied along (re-read every time: few and small).
        assets = await readProjectFiles(config, root, true);
      } catch (e) {
        rescan = true;
        await stopChild();
        process.stderr.write(`${paint("31", "✗")} ${(e as Error).message} — watching for changes\n`);
        return;
      } finally {
        changed.clear();
      }
      const sources: SourceInput[] = [...cache.values()].sort((a, b) => a.path.localeCompare(b.path));
      const result = compileProject(sources, { ...compileOptions(config, root), assets });

      if (opts.clear) process.stderr.write("\x1b[2J\x1b[3J\x1b[H");
      const ok = report(result, config, srcRoot);
      const ms = Math.round(performance.now() - started);
      if (!ok) {
        await stopChild(); // don't keep running a stale build
        const n = result.diagnostics.errorCount;
        process.stderr.write(`${paint("31", "✗")} ${n} error${n === 1 ? "" : "s"} — watching for changes\n`);
        return;
      }
      let final: typeof result;
      try {
        final = await finalOutputs(result, config, outDir);
      } catch (e) {
        await stopChild();
        process.stderr.write(`${paint("31", "✗")} ${(e as Error).message}: ${((e as AggregateError).errors ?? []).join("; ")} — watching for changes\n`);
        return;
      }
      const { written, removed } = await syncOutputs(final, outDir);
      const outputs = new Set(final.outputs.map((o) => o.path).filter((p) => !isMap(p)));
      const removedNote = removed > 0 ? `, removed ${removed} stale` : "";
      process.stderr.write(`${paint("32", "✓")} built ${written} of ${outputs.size} output${outputs.size === 1 ? "" : "s"} from ${sources.length} file${sources.length === 1 ? "" : "s"}${removedNote} in ${ms} ms — watching for changes\n`);
      if (opts.run && (written > 0 || removed > 0 || !child)) {
        await stopChild();
        startChild();
      }
    } finally {
      building = false;
      if (again) {
        again = false;
        void rebuild();
      }
    }
  };

  /** Editors save in bursts (write, rename, chmod): wait a moment and build once. */
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void rebuild(), 50);
  };

  const watchers: FSWatcher[] = []; // the project file's
  const sourceWatchers: FSWatcher[] = [];
  const watchSources = () => {
    for (const w of sourceWatchers.splice(0)) w.close();
    sourceWatchers.push(watch(srcRoot, { recursive: true }, (_event, file) => {
      const path = file ? String(file).split("\\").join("/") : "";
      if (path.endsWith(".xn")) changed.add(path);
      else rescan = true; // a directory was added/removed/renamed
      schedule();
    }));
    // Further source folders (`"sources"`): any change reads them again.
    for (const dir of sourceRoots(config, root).slice(1)) {
      sourceWatchers.push(watch(dir, { recursive: true }, () => {
        rescan = true;
        schedule();
      }));
    }
  };
  watchSources();
  if (opts.projectFile && (await fileExists(opts.projectFile))) {
    watchers.push(watch(opts.projectFile, async () => {
      try {
        config = await opts.reloadConfig();
      } catch (e) {
        process.stderr.write(`${paint("31", "✗")} ${(e as Error).message}\n`);
        return;
      }
      srcRoot = resolve(root, config.src);
      outDir = resolve(root, config.out);
      watchSources(); // the source folders may have changed
      rescan = true;
      schedule();
    }));
  }

  await rebuild();

  return new Promise<number>((done) => {
    process.once("SIGINT", async () => {
      clearTimeout(timer);
      for (const w of [...watchers, ...sourceWatchers]) w.close();
      await stopChild();
      process.stderr.write("\n");
      done(0);
    });
  });
}
