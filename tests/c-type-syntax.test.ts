import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { locateProject } from "../src/lsp.ts";
import { XenonProject } from "../src/service.ts";
import { typeCheck } from "./tsemit.ts";

test("C-style declarations keep Xenon typing and runtime behavior", async () => {
  const source = `
public class Main {
  private final Int base;
  public Main() {
    base = 2;
    final Int value = add(3, 4);
    trace(value);
  }
  private Int add(Int x, Int y) {
    Int sum = base + x + y;
    return sum;
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const main = result.outputs.find((o) => o.path === "Main.js");
  expect(main).toBeDefined();
  const proc = Bun.spawn(["bun", "-e", `${main!.text.replace("export class Main", "class Main")}\nnew Main();`], { stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toBe("9\n");
});

test("C-style syntax is opt-in and still checks mismatched types", () => {
  const source = "public class Main { public Int add(Int x) { return x; } public Main() { Int a = 'wrong'; trace(a); } }";
  const compile = (typeSyntax?: "c") => compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax });
  expect(compile().diagnostics.items.some((d) => d.severity === "error")).toBe(true);
  expect(compile("c").diagnostics.items.some((d) => d.code === "X0308")).toBe(true);
});

test("lowercase float and bool behave like Float and Bool", async () => {
  const source = `
public class Main {
  public float number;
  public bool flag;
  public static constexpr final float VALUE = float('2.5');
  public static constexpr final bool ENABLED = bool(1);
  public static consteval bool defaultFlag() {
    bool value;
    return value;
  }
  public static consteval bool defaultNumberIsNaN() {
    float value;
    return Float.isNaN(value);
  }
  public Main() {
    float n = VALUE;
    bool b = ENABLED;
    Float upper = n;
    Bool upperBool = b;
    String input = '3.5';
    trace(number, flag, float(input), bool(input), upper, upperBool, float.MAX_VALUE > 0, defaultFlag(), defaultNumberIsNaN());
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const main = result.outputs.find((o) => o.path === "Main.js")!;
  const proc = Bun.spawn(["bun", "-e", `${main.text.replace("export class Main", "class Main")}\nnew Main();`], { stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toBe("NaN false 3.5 true 2.5 true true false true\n");
  const ts = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c", target: "ts" });
  expect(ts.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".aliases-ts"))).toEqual([]);
});

test("lowercase float and bool work in ActionScript syntax and reject incompatible values", () => {
  const source = `public class Main {
  public function Main() {
    var n:float = 1.5;
    var b:bool = true;
    var wrongNumber:float = b;
    var wrongBoolean:bool = n;
    trace(n, b);
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0308", "X0308"]);
});

test("lowercase byte, short and string support conversions, defaults and members", async () => {
  const source = `
public class Main {
  public byte small;
  public short medium;
  public static constexpr final byte B = byte(200);
  public static constexpr final short S = short(40000);
  public static constexpr final string TEXT = string(42);
  public static consteval int defaults() {
    byte a;
    short b;
    return a + b;
  }
  public Main() {
    int number = 200;
    Byte a = byte(number);
    Short b = short(number);
    string text = string(number);
    String upper = text;
    trace(small, medium, a, b, upper, B, S, TEXT, defaults(), byte.MAX_VALUE, short.MAX_VALUE, string.fromCharCode(65));
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const main = result.outputs.find((o) => o.path === "Main.js")!;
  const proc = Bun.spawn(["bun", "-e", `${main.text.replace("export class Main", "class Main")}\nnew Main();`], { stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toBe("0 0 -56 200 200 -56 -25536 42 0 127 32767 A\n");
  const ts = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c", target: "ts" });
  expect(ts.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".aliases-ts"))).toEqual([]);
});

test("lowercase byte, short and string work in ActionScript syntax and reject incompatible values", () => {
  const source = `public class Main {
  public function Main() {
    var a:byte = 1;
    var b:short = a;
    var text:string = 'x';
    var badByte:byte = text;
    var badShort:short = text;
    var badString:string = b;
    trace(a, b, text);
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0308", "X0308", "X0308"]);
});

test("C-style nullable, generic and union types and loop declarations", () => {
  const source = `
public class Main {
  public Main() {
    String? value = null;
    Array<String> names = ['a', 'b'];
    Array<Array<String>> groups = [names];
    'a' | 'b' choice = 'a';
    for (Int i = 0; i < names.length; i++) trace(names[i]);
    for (String item of names) trace(item);
    for (var item of names) trace(item);
    for (final item of names) trace(item);
    if (String found = value) trace(found);
    trace(choice, groups);
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
});

test("C mode preserves existing syntax and supports typed local functions and shapes", () => {
  const source = `
public class Main {
  public Main() {
    { count:Int } record = { count: 2 };
    Int twice(Int n) { return n * 2; }
    var old:Int = 1;
    var numbers:Array<Int> = [1, 2];
    var mapped = numbers.map((Int n) => twice(n));
    if (old < record.count) trace(mapped, old);
  }
  public final Int identity(Int n) => n;
  public get total():Int => 2;
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
});

test("C mode distinguishes discarded expressions from void local functions", async () => {
  const source = `
public class Main {
  public Main() {
    void log(Int value) { trace(value); }
    void logGeneric<T>(T value) { trace('generic'); }
    Int number() { trace(3); return 3; }
    log(2);
    logGeneric<String>('value');
    void number();
    Int value = 4;
    void value;
    void fetch($'/items?count={2}')
      .then(resp => resp.text())
      .then(text => trace(text));
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const main = result.outputs.find((o) => o.path === "Main.js")!.text.replace("export class Main", "class Main");
  const calls: string[] = [];
  const run = new Function("fetch", "console", `${main}\nnew Main();`);
  run((url: string) => {
    calls.push(url);
    return Promise.resolve({ text: () => Promise.resolve("done") });
  }, { log: (value: string | number) => calls.push(String(value)) });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(calls).toEqual(["2", "generic", "3", "/items?count=2", "done"]);
  const ts = compileProject([{ path: "Main.xn", text: source }], { main: "Main", typeSyntax: "c", target: "ts" });
  expect(ts.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".c-void-ts"))).toEqual([]);
});

test("project and CLI settings are used by the compiler and editor, including dependencies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xenon-c-types-"));
  try {
    const app = join(dir, "app");
    const lib = join(dir, "lib");
    await mkdir(join(app, "src"), { recursive: true });
    await mkdir(join(lib, "src"), { recursive: true });
    await Bun.write(join(app, "xenon.json"), JSON.stringify({ dependencies: ["../lib"] }));
    await Bun.write(join(lib, "xenon.json"), JSON.stringify({ library: true, typeSyntax: "c" }));
    await Bun.write(join(app, "src", "Main.xn"), "public class Main { public function Main() { trace(new Value().number()); } }");
    await Bun.write(join(lib, "src", "Value.xn"), "public class Value { public Int number() => 5; }");
    const cli = join(import.meta.dir, "../src/cli.ts");
    const run = async (...args: string[]) => {
      const proc = Bun.spawn(["bun", cli, "check", "--project", app, ...args], { stdout: "pipe", stderr: "pipe" });
      return { status: await proc.exited, stderr: await new Response(proc.stderr).text() };
    };
    expect((await run()).status).toBe(0);
    const found = locateProject(join(app, "src", "Main.xn"))!;
    const project = new XenonProject(found.srcRoot, found.main, undefined, found);
    await project.load();
    expect([...project.diagnostics().values()].flat().filter((d) => d.severity === "error")).toEqual([]);

    await Bun.write(join(app, "src", "Main.xn"), "public class Main { public Main() { Int n = 1; trace(n); } }");
    expect((await run()).status).toBe(1);
    expect((await run("--type-syntax", "c")).status).toBe(0);
    await Bun.write(join(app, "xenon.json"), JSON.stringify({ dependencies: ["../lib"], typeSyntax: "c" }));
    expect((await run()).status).toBe(0);
    const cFound = locateProject(join(app, "src", "Main.xn"))!;
    const cProject = new XenonProject(cFound.srcRoot, cFound.main, undefined, cFound);
    await cProject.load();
    expect([...cProject.diagnostics().values()].flat().filter((d) => d.severity === "error")).toEqual([]);
    expect((await run("--type-syntax", "actionscript")).status).toBe(1);
    const bad = await run("--type-syntax", "invalid");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--type-syntax must be actionscript or c");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
