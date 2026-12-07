import { posix } from "node:path";
import type * as A from "./ast.ts";
import { check, type CheckResult, type ClassInfo, type TypedefInfo } from "./checker.ts";
import { generate, type OutputFile } from "./codegen.ts";
import { type Diagnostic, DiagnosticBag } from "./diagnostics.ts";
import { type JsDeclarations, jsDeclarations } from "./dts.ts";
import { BUILTIN_TYPES, withNullSafety } from "./types.ts";
import { parseFile, type SemicolonStyle, type TypeSyntax } from "./parser.ts";
import { preludeFiles as inlinedPrelude } from "./prelude/files.ts" with { type: "macro" };
import { preludeFiles } from "./prelude/files.ts";
import { SourceFile, type SourceRoot, type Span } from "./source.ts";

/** Package of the built-in prelude; reserved for the compiler. */
export const PRELUDE_PACKAGE = "xenon";
/**
 * The prelude: runtime classes (`Prelude.xn`) and the standard library's native declarations
 * (`std/`), inlined at build time (`preludeFiles` runs as a Bun macro). Bun runs no macros in
 * code from `node_modules` (the compiler inside an installed package, such as the Vite plugin):
 * there the call isn't replaced, and the files are read when the compiler loads.
 */
export const PRELUDE: SourceInput[] = (() => {
  try {
    return inlinedPrelude();
  } catch {
    return preludeFiles();
  }
})();

export interface SourceInput {
  /** Path relative to the source root, using `/` (determines the expected package). */
  path: string;
  text: string;
  /** Set for a file from another source folder (`"sources"` in xenon.json). */
  root?: SourceRoot;
  typeSyntax?: TypeSyntax;
}

export interface CompileOptions {
  /**
   * Qualified name of the main (document) class, e.g. `Main` or `com.app.Main`; `null` for a library
   * (`"library": true`), which has none: its modules are written without an entry module.
   */
  main: string | null;
  maxErrors?: number;
  /** Emit `.js.map` files; `sourceRoot` is the source root as seen from the output directory. */
  sourceMaps?: { sourceRoot: string };
  /** `ts`: typed TypeScript modules with token mappings instead of JavaScript (see `generate`). */
  target?: "js" | "ts";
  /**
   * The source root on disk: JavaScript imports are typed from their `.d.ts` files, packages
   * resolved from its `node_modules` (and those above it), relative imports from the importing
   * file's folder. Without it, JavaScript imports are `*`.
   */
  typeRoot?: string;
  /**
   * JavaScript files of the source folder (`.js`, `.mjs`, `.cjs`, `.json`, and `.d.ts` files; paths
   * relative to the source root): copied to the outputs as they are, so relative imports of them
   * work at run time.
   */
  assets?: SourceInput[];
  /**
   * Editor mode (with `target: "ts"`): generate even when there are errors, file by file (a file
   * the generator can't handle is left out), so the language server always has virtual files.
   */
  tolerant?: boolean;
  /** Null safety: object types exclude `null` unless written `T?` (see `types.nullSafety`). On unless `false`. */
  nullSafety?: boolean;
  /** Statement endings the project wants (`"semicolons"` in xenon.json): warnings for the other kind. */
  semicolons?: SemicolonStyle;
  typeSyntax?: TypeSyntax;
  /** Packages the page loads as globals, `{ "pizzip": "PizZip" }` (see `GenerateOptions.globals`). */
  globals?: Record<string, string>;
}

export interface CompileResult {
  outputs: OutputFile[];
  diagnostics: DiagnosticBag;
  files: SourceFile[];
  /** Every parsed file (the prelude's first) and what the checker found, for queries by position. */
  asts: A.XenonFile[];
  check: CheckResult;
  /** Diagnostics inside generated declarations (dropped: the user can't fix them; for tests). */
  declarationErrors: Diagnostic[];
}

/** Compiles a whole project held in memory. Never throws for user errors; check `diagnostics`. */
export function compileProject(sources: SourceInput[], options: CompileOptions): CompileResult {
  return withNullSafety(options.nullSafety !== false, () => compileWith(sources, options));
}

function compileWith(sources: SourceInput[], options: CompileOptions): CompileResult {
  const diags = new DiagnosticBag(options.maxErrors);
  const files = [
    ...PRELUDE.map((s) => new SourceFile(s.path, s.text, true)),
    ...sources.map((s) => {
      const f = new SourceFile(s.path, s.text);
      if (s.root) f.root = s.root;
      return f;
    }),
  ];
  // Another folder's files (a library's) follow their own project's style, not this one's.
  const asts = files.map((f, i) => parseFile(f, diags, f.root ? "any" : options.semicolons, sources[i - PRELUDE.length]?.typeSyntax ?? options.typeSyntax));
  const userFiles = files.filter((f) => !f.prelude);

  // JavaScript imports: declarations generated from their `.d.ts` files.
  let jsBindings: JsDeclarations["bindings"] | undefined;
  if (options.typeRoot) {
    const reserved = new Set([...Object.keys(BUILTIN_TYPES), "Vector", ...asts.filter((a) => a.file.prelude).flatMap((a) => [...a.decls, ...a.privateDecls].map((d) => d.name.name))]);
    const generated = jsDeclarations(asts.filter((a) => !a.file.prelude), options.typeRoot, reserved);
    for (const g of generated.sources) {
      const file = new SourceFile(g.path, g.text, false, true);
      files.push(file);
      asts.push(parseFile(file, diags));
    }
    jsBindings = generated.bindings;
  }

  const typedefs = new Map<string, TypedefInfo>();
  const classes = collectClasses(asts, diags, typedefs);
  const mainInfo = options.main === null ? undefined : checkMain(classes, options.main, userFiles, diags);
  const result = check(asts, classes, typedefs, diags, jsBindings);

  diags.applySuppressions();
  // Problems inside generated declarations are the generator's, not the user's: drop them.
  const declarationErrors: Diagnostic[] = [];
  for (let i = diags.items.length - 1; i >= 0; i--) {
    const d = diags.items[i]!;
    const primary = d.labels.find((l) => l.primary) ?? d.labels[0];
    if (primary?.span.file.generated) declarationErrors.unshift(...diags.items.splice(i, 1));
    // A user's error pointing into a declaration ("expected because of this parameter"): the user's part stays.
    else d.labels = d.labels.filter((l) => !l.span.file.generated);
  }
  const done = { diagnostics: diags, files: userFiles, asts, check: result, declarationErrors };
  if (options.tolerant) return { ...done, outputs: generate(asts, result, mainInfo, { target: options.target, tolerant: true }) };
  if (diags.hasErrors || (!mainInfo && options.main !== null)) return { ...done, outputs: [] };
  const outputs = generate(asts, result, mainInfo, { sourceMaps: options.sourceMaps, target: options.target, globals: options.globals });
  // JavaScript files of the source folder are copied, unless a compiled module has their path.
  const taken = new Map(outputs.map((o) => [o.path.toLowerCase(), o]));
  for (const asset of options.assets ?? []) {
    const module = taken.get(asset.path.toLowerCase());
    if (!module) {
      outputs.push({ path: asset.path, text: asset.text, asset: true });
      continue;
    }
    const decl = module.source && asts.find((a) => a.file === module.source)?.decls[0];
    diags.error("X0030", `\`${asset.path}\` in the source folder has the path of this file's output`, decl?.name.span, "compiles to the same path")
      .help(`rename or move \`${asset.path}\` (it would be copied to the output folder as it is)`);
  }
  return { ...done, outputs: diags.hasErrors ? [] : outputs };
}

function collectClasses(asts: A.XenonFile[], diags: DiagnosticBag, typedefs: Map<string, TypedefInfo>): Map<string, ClassInfo> {
  const classes = new Map<string, ClassInfo>();
  const preludeNames = new Map<string, A.TypeDecl>();
  for (const ast of asts) {
    const pkg = ast.packageName.map((n) => n.name).join(".");
    const pathParts = ast.file.path.replace(/\.xn$/, "").split("/");
    const fileName = pathParts.pop()!;
    const expectedPkg = pathParts.join(".");

    // The prelude's files are all `package xenon`, also those in `std/dom/`.
    if (ast.packageSpan && pkg !== expectedPkg && !ast.file.prelude) {
      const expected = expectedPkg === "" ? "the top-level package (`package { … }`)" : `\`package ${expectedPkg}\``;
      diags.error("X0020", `package \`${pkg || "(top level)"}\` doesn't match the file's directory`, ast.packageSpan, `expected ${expected}`)
        .note("a file's package must match its directory below the source root");
    }

    const prelude = ast.file.prelude;
    if (!prelude && pkg.split(".")[0] === PRELUDE_PACKAGE && ast.packageSpan) {
      diags.error("X0027", `the package name \`${PRELUDE_PACKAGE}\` is reserved for the built-in prelude`, ast.packageSpan);
    }
    if (ast.decls.length > 1 && !prelude) {
      for (const extra of ast.decls.slice(1)) {
        diags.error("X0021", "only one definition is allowed inside a package block", extra.name.span)
          .help("move helper classes after the package block, where they are file-private");
      }
    }
    for (const decl of ast.decls) {
      if (decl.name.name !== fileName && !prelude) {
        diags.error("X0022", `${decl.kind === "Typedef" ? "typedef" : decl.isInterface ? "interface" : decl.isEnum ? "enum" : "class"} \`${decl.name.name}\` must be declared in a file named \`${decl.name.name}.xn\``, decl.name.span, `this file is \`${fileName}.xn\``);
      }
      const vis = decl.modifiers.visibility;
      if (vis && vis.value !== "public" && vis.value !== "internal") {
        diags.error("X0023", "classes can only be `public` or `internal`", vis.span);
      }
    }

    const module = posix.join(...(pkg === "" ? [] : pkg.split(".")), `${fileName}.js`);
    // The DOM's names (`Node`, `Element`, …) aren't reserved: a program's own `Node` shadows the DOM's.
    const reserve = (decl: A.TypeDecl) => {
      if (!ast.file.path.startsWith(`${PRELUDE_PACKAGE}/dom/`)) preludeNames.set(decl.name.name, decl);
    };
    const add = (decl: A.TypeDecl, filePrivate: boolean) => {
      if (decl.kind === "Typedef") {
        if (prelude) reserve(decl);
        else if (preludeNames.has(decl.name.name)) {
          diags.error("X0028", `\`${decl.name.name}\` is the name of a built-in type`, decl.name.span)
            .note(`the prelude declares \`${decl.name.name}\` for every file; pick another name`);
          return;
        }
        const qname = filePrivate ? `${ast.file.path}#${decl.name.name}` : pkg ? `${pkg}.${decl.name.name}` : decl.name.name;
        const prev = typedefs.get(qname) ?? classes.get(qname);
        if (prev) {
          diags.error("X0024", `\`${qname}\` is defined more than once`, decl.name.span).secondary(prev.decl.name.span, "first defined here");
          return;
        }
        typedefs.set(qname, { decl, file: ast, pkg, qname, filePrivate, params: uniqueParams(decl.typeParams, diags) });
        return;
      }
      if (prelude) reserve(decl);
      else if (preludeNames.has(decl.name.name)) {
        const builtin = preludeNames.get(decl.name.name)!;
        diags.error("X0028", `\`${decl.name.name}\` is the name of a built-in ${builtin.kind === "Typedef" ? "type" : "class"}`, decl.name.span)
          .note(builtin.kind === "Typedef"
            ? `the prelude declares \`${decl.name.name}\` for every file; pick another name`
            : builtin.modifiers.native
            ? `the standard library declares \`${decl.name.name}\` for every file; pick another name`
            : `built-in classes like \`Exception\` are available in every file; pick another name`);
        return;
      }
      const qname = filePrivate ? `${ast.file.path}#${decl.name.name}` : pkg ? `${pkg}.${decl.name.name}` : decl.name.name;
      const prev = classes.get(qname) ?? typedefs.get(qname);
      if (prev) {
        diags.error("X0024", `class \`${qname}\` is defined more than once`, decl.name.span).secondary(prev.decl.name.span, "first defined here");
        return;
      }
      const info: ClassInfo = { decl, file: ast, pkg, qname, filePrivate, module, members: new Map(), interfaces: [], typeParams: uniqueParams(decl.typeParams, diags), parentArgs: [], interfaceArgs: [] };
      classes.set(qname, info);
      // Nested typedefs: `Owner.Name` (registered under `<owner's qname>.Name`).
      for (const td of decl.typedefs ?? []) {
        const tdName = `${qname}.${td.name.name}`;
        const prev = typedefs.get(tdName);
        if (prev) {
          diags.error("X0024", `typedef \`${decl.name.name}.${td.name.name}\` is defined more than once`, td.name.span).secondary(prev.decl.name.span, "first defined here");
          continue;
        }
        typedefs.set(tdName, {
          decl: td, file: ast, pkg, qname: tdName, filePrivate: false, owner: info,
          displayName: `${decl.name.name}.${td.name.name}`, params: uniqueParams(td.typeParams, diags),
        });
      }
    };
    for (const decl of ast.decls) add(decl, false);
    for (const fn of ast.functions) {
      if (!prelude) {
        diags.error("X0029", "functions can't be declared outside a class", fn.name.span, "package-level function")
          .help("make it a `static` method of a class");
      } else if (!fn.modifiers.native || fn.body || fn.accessor) {
        diags.error("X0029", "a package-level function must be a bodiless `native` declaration", fn.name.span);
      }
    }
    const clash = [...classes.values()].find((c) => !c.filePrivate && c.file !== ast && c.module.toLowerCase() === module.toLowerCase());
    if (clash && ast.decls[0]) {
      diags.error("X0026", `\`${ast.decls[0].name.name}\` and \`${clash.qname}\` differ only in letter case`, ast.decls[0].name.span)
        .secondary(clash.decl.name.span, "other class here")
        .note("their output modules would collide on case-insensitive file systems and in Bun's module cache");
    }
    for (const decl of ast.privateDecls) {
      if (decl.modifiers.visibility) {
        const d = diags.error("X0025", "file-private classes can't have a visibility modifier", decl.modifiers.visibility.span);
        if (!ast.packageSpan && ast.decls[0]) {
          // A root file without a package block: only the declaration named after the file is shared.
          d.note(`in \`${fileName}.xn\`, only \`${ast.decls[0].name.name}\` is visible to other files; the others are file-private`)
            .help(`to share \`${decl.name.name}\`, move it to its own file \`${decl.name.name}.xn\``);
        }
      }
      add(decl, true);
    }
  }
  return classes;
}

function checkMain(classes: Map<string, ClassInfo>, main: string, files: SourceFile[], diags: DiagnosticBag): ClassInfo | undefined {
  const info = classes.get(main);
  if (!info || info.filePrivate) {
    // The main class's file exists but is broken: that error already explains the missing class.
    const mainPath = `${main.split(".").join("/")}.xn`;
    const brokenMain = files.some((f) => f.path === mainPath) && diags.items.some((d) => d.severity === "error" && d.labels.some((l) => l.span.file.path === mainPath));
    if (brokenMain) {
      // reported already
    } else if (files.length > 0) {
      const d = diags.error("X0001", `main class \`${main}\` not found`);
      const candidates = [...classes.values()].filter((c) => !c.filePrivate && !c.file.file.prelude && !c.file.file.generated).map((c) => c.qname);
      if (candidates.length > 0) d.note(`classes in this project: ${candidates.map((c) => `\`${c}\``).join(", ")}`);
      d.help("set the main class with `--main <qualified.Name>` or `\"main\"` in xenon.json");
    } else {
      diags.error("X0003", "no `.xn` source files found");
    }
    return undefined;
  }
  if (info.decl.modifiers.visibility?.value !== "public") {
    diags.error("X0004", `main class \`${main}\` must be \`public\``, info.decl.name.span);
  }
  const ctor = info.decl.members.find((m): m is A.Method => m.kind === "Method" && m.isConstructor);
  const required = ctor?.params.filter((p) => !p.init && !p.rest) ?? [];
  if (ctor && required.length > 0) {
    diags.error("X0005", `the main class constructor can't have required parameters`, required[0]!.span)
      .note("the program starts with `new Main()`, so there is nothing to pass");
  }
  return info;
}

/** Type parameters of a class/typedef; a repeated name is reported and dropped. */
function uniqueParams(params: A.TypeParam[] | undefined, diags: DiagnosticBag): { name: string; variance: "invariant" | "in" | "out"; span: Span }[] {
  const seen = new Set<string>();
  let defaulted: A.TypeParam | undefined;
  return (params ?? []).flatMap((p) => {
    if (p.default) defaulted ??= p;
    else if (defaulted) {
      diags.error("X0878", `type parameter \`${p.name}\` needs a default: \`${defaulted.name}\` before it has one`, p.span)
        .secondary(defaulted.span, "this one has a default");
    }
    if (seen.has(p.name)) {
      diags.error("X0796", `type parameter \`${p.name}\` is declared twice`, p.span);
      return [];
    }
    seen.add(p.name);
    return [{ name: p.name, variance: p.variance ?? "invariant", span: p.span }];
  });
}
