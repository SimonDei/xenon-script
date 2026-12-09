import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { bundleOutputs } from "../src/bundle.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".result-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".result-ts"), { recursive: true, force: true }),
]));

const code = `public class Main {
  public function Main() {}
  public static function run():Array<String> {
    var good:Result<Int, String> = Ok(7)
    var bad:Result<Int, String> = Err('oops')
    var nullOk = Ok(null)
    var nullErr = Err(null)
    var falseOk = Ok(false)
    var emptyErr = Err('')
    var calls:Int = 0
    var mapped = good.map((value) => value * 2)
    var unchanged = bad.map((value) => { calls++; return value * 2 })
    var error = bad.mapErr((message) => message + '!')
    var same = good.mapErr((message) => { calls++; return message + '!' })
    var flat = good.flatMap((value) => Ok(value + 1))
    var failed = bad.flatMap((value) => { calls++; return Ok(value + 1) })
    var fallback = bad.unwrapOrElse((message) => { calls++; return message.length })
    var unused = good.unwrapOrElse((message) => { calls++; return message.length })
    var mappedNullOk = nullOk.map((value) => value)
    var mappedNullErr = nullErr.mapErr((error) => error)
    return [
      $'{good.isOk()} {good.isErr()} {bad.isOk()} {bad.isErr()}',
      $'{mapped.unwrap()} {unchanged.unwrapErr()} {error.unwrapErr()} {same.unwrap()}',
      $'{flat.unwrap()} {failed.unwrapErr()} {fallback} {unused} {calls} {bad.unwrapOr(99)}',
      $'{nullOk.isOk()} {nullErr.isErr()} {mappedNullOk.unwrap() == null} {mappedNullErr.unwrapErr() == null}',
      $'{falseOk.isOk()} {falseOk.unwrap()} {emptyErr.isErr()} {emptyErr.unwrapErr().length}',
      $'{good} {bad} {nullOk} {nullErr}'
    ]
  }
  public static function badUnwrap():Int {
    var value:Result<Int, String> = Err('oops')
    return value.unwrap()
  }
  public static function badUnwrapErr():String {
    var value:Result<Int, String> = Ok(1)
    return value.unwrapErr()
  }
}`;

test("results preserve both variants and apply only the appropriate callbacks", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual([
    "true false false true",
    "14 oops oops! 7",
    "8 oops 4 7 1 99",
    "true true true true",
    "true false true 0",
    "Ok(7) Err(oops) Ok(null) Err(null)",
  ]);
  expect(() => Main.badUnwrap()).toThrow("Cannot unwrap Err");
  expect(() => Main.badUnwrapErr()).toThrow("Cannot unwrapErr Ok");
});

test("result constructors respect shadowing and reject incompatible payloads", () => {
  const shadow = `public class Main {
    public function Main() {}
    public static function run():Int {
      var Ok = (value:Int):Int => value + 1
      var Err:Int = 3
      return Ok(Err)
    }
  }`;
  const result = compileProject([{ path: "Main.xn", text: shadow }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(result.outputs.find((o) => o.path === "Main.js")!.text).not.toContain("Result");
  const invalid = `public class Main {
    public function Main() {
      var wrongOk:Result<String, String> = Ok(42)
      var wrongErr:Result<Int, String> = Err(42)
      var nonNullableOk:Result<String, String> = Ok(null)
      var nonNullableErr:Result<Int, String> = Err(null)
      var value:Result<Int, String> = Err('bad')
      var wrongFlatMap = value.flatMap((n) => Err(42))
      var transformed = value.mapErr((message) => message.length)
      var wrongMappedError:String = transformed.unwrapErr()
    }
  }`;
  const checked = compileProject([{ path: "Main.xn", text: invalid }], { main: "Main" });
  expect(checked.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0308", "X0308", "X0308", "X0308", "X0308", "X0308"]);
});

test("bare result constructors work in bundles and as values", async () => {
  const text = `public class Main {
    public function Main() {
      var make = Ok
      globalThis.resultValues = [make(7).unwrap(), Err('no').unwrapErr(), Ok(null).isOk(), Err(null).isErr()]
    }
  }`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const bundled = await bundleOutputs(result.outputs, out, false);
  const globals: { resultValues?: unknown[] } = {};
  new Function("globalThis", bundled[0]!.text)(globals);
  expect(globals.resultValues).toEqual([7, "no", true, true]);
});

test("results emit valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".result-ts"))).toEqual([]);
});
