import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { bundleOutputs } from "../src/bundle.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".option-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".option-ts"), { recursive: true, force: true }),
]));

const code = `public class Main {
  public function Main() {}
  public static function run():Array<String> {
    var empty:Option<String> = None
    var value = Some('xenon')
    var nullValue:String? = null
    var presentNull:Option<String?> = Some(nullValue)
    var literalNull = Some(null)
    var stillNull = literalNull.map((s) => s)
    var calls:int = 0
    var mapped = value.map((s) => s.length)
    var missing = empty.map((s) => { calls++; return s.length })
    var mappedNull = presentNull.map((s) => s == null ? 'null' : s)
    var flat = value.flatMap((s) => Some(s + '!'))
    var missingFlat = empty.flatMap((s) => { calls++; return Some(s) })
    var fallback = empty.unwrapOrElse(() => { calls++; return 'fallback' })
    var unused = value.unwrapOrElse(() => { calls++; return 'unused' })
    return [
      $'{empty.isNone()} {value.isSome()} {presentNull.isSome()} {presentNull.unwrap() == null} {stillNull.isSome()}',
      $'{mapped.unwrap()} {missing.isNone()} {mappedNull.unwrap()} {flat.unwrap()} {missingFlat.isNone()}',
      $'{fallback} {unused} {calls} {value.filter((s) => s.length > 10).isNone()}',
      $'{empty} {value} {presentNull}'
    ]
  }
  public static function bad():String {
    var empty:Option<String> = None
    return empty.unwrap()
  }
}
`;

test("Some and None preserve null and support option operations", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual([
    "true true true true true",
    "5 true null xenon! true",
    "fallback xenon 1 true",
    "None Some(xenon) Some(null)",
  ]);
  expect(() => Main.bad()).toThrow("Cannot unwrap None");
});

test("option constructors respect shadowing and reject incompatible payloads", () => {
  const shadow = `public class Main {
    public function Main() {}
    public static function run():int {
      var Some = (n:int):int => n + 1
      var None:int = 3
      return Some(None)
    }
  }`;
  const result = compileProject([{ path: "Main.xn", text: shadow }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(result.outputs.find((o) => o.path === "Main.js")!.text).not.toContain("Option");
  const invalid = `public class Main {
    public function Main() {
      var wrong:Option<String> = Some(42)
      var notNullable:Option<String> = Some(null)
      None = Some(1)
    }
  }`;
  const checked = compileProject([{ path: "Main.xn", text: invalid }], { main: "Main" });
  expect(checked.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0308", "X0308", "X0502"]);
});

test("generic inference uses null only when no stronger type is available", () => {
  const text = `public class Main {
    public function Main() {
      var value = identity(null)
      var typed:String? = identity(null)
      var invalid:String = identity(null)
    }
    public static function identity<T>(value:T):T => value
  }`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0308"]);
});

test("bare constructors work in bundles and as values", async () => {
  const text = `public class Main {
    public function Main() {
      var make = Some
      var pair = { None }
      globalThis.optionResult = [make(7).unwrap(), pair.None.isNone(), Some(null).isSome()]
    }
  }`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const bundled = await bundleOutputs(result.outputs, out, false);
  const globals: { optionResult?: unknown[] } = {};
  new Function("globalThis", bundled[0]!.text)(globals);
  expect(globals.optionResult).toEqual([7, true, true]);
});

test("options emit valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".option-ts"))).toEqual([]);
});
