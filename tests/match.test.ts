import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { XenonProject } from "../src/service.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".match-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".match-ts"), { recursive: true, force: true }),
]));

const code = `enum Light { Red, Yellow, Green }

public class Main {
  public function Main() {}

  public static function describeOption(opt:Option<String?>):String {
    return match (opt) {
      Some(v) => v ?? 'null',
      None => 'none',
    }
  }

  public static function describeResult(res:Result<int, String>):String {
    return match (res) {
      Ok(v) => $'ok:{v}',
      Err(e) => $'err:{e}',
    }
  }

  public static function convert(opt:Option<int>):Result<int, String> {
    return match (opt) {
      Option.Some(v) => Ok(v * 2)
      Option.None => Err('missing')
    }
  }

  public static function describeLight(light:Light):String {
    return match (light) {
      Light.Red => 'stop'
      Light.Yellow => 'slow'
      Light.Green => 'go'
    }
  }

  public static function describeFlag(flag:bool):String {
    return match (flag) {
      true => 'yes'
      false => 'no'
    }
  }

  public static function describeNum(n:int):String {
    return match (n) {
      -1 => 'minus one'
      0 => 'zero'
      _ => $'other:{n}'
    }
  }

  public static function describeNullable(s:String?):String {
    return match (s) {
      null => 'null'
      'hi' => 'hello'
      _ => s ?? ''
    }
  }

  public static function blockArms(res:Result<int, String>, log:Array<String>):int {
    return match (res) {
      Result.Ok(v) => {
        defer log.push('done-ok')
        var doubled = v * 2
        if (doubled > 100) return 100
        return doubled + 1
      }
      Result.Err(e) => {
        log.push($'err:{e}')
        throw new Exception(e)
      }
    }
  }

  public static function voidArms(opt:Option<int>, log:Array<String>):void {
    match (opt) {
      Some(v) => {
        log.push($'saw:{v}')
      }
      None => {
        log.push('saw:none')
      }
    }
  }

  public static function wildcardBindings(opt:Option<int>, res:Result<int, String>):Array<int> {
    var a = match (opt) {
      Some(_) => 1
      None => 0
    }
    var b = match (res) {
      Ok(v) => v
      Err(_) => -1
    }
    return [a, b]
  }

  public static async function asyncMatch(opt:Option<int>):Promise<int> {
    var direct = await Promise.resolve(opt)
    return match (direct) {
      Some(v) => await Promise.resolve(v + 10)
      None => 0
    }
  }

  public static function match(x:int):int => x + 100

  public static function contextualMatch():Array<String> {
    var m = 'order 42'.match(~/\\d+/)
    var first = m != null ? m[0] : 'none'
    var local = match(5)
    return [first, $'{local}']
  }

  public static function run():Array<String> {
    var log:Array<String> = []
    voidArms(Some(7), log)
    voidArms(None, log)
    var okVal = blockArms(Ok(5), log)
    var errMsg = ''
    try {
      blockArms(Err('boom'), log)
    } catch (e) {
      errMsg = e.message
    }
    var conv1 = convert(Some(4))
    var conv2 = convert(None)
    var s:String? = 'xenon'
    var o1 = Some(s)
    return [
      describeOption(o1),
      describeOption(Some(null)),
      describeOption(None),
      describeResult(Ok(9)),
      describeResult(Err('bad')),
      describeResult(conv1),
      describeResult(conv2),
      describeLight(Light.Yellow),
      describeFlag(true),
      describeFlag(false),
      describeNum(-1),
      describeNum(0),
      describeNum(42),
      describeNullable(null),
      describeNullable('hi'),
      describeNullable('world'),
      $'{okVal}:{errMsg}',
      log.join(','),
      wildcardBindings(Some(3), Err('x')).join(','),
      contextualMatch().join(','),
    ]
  }
}
`;

test("match expressions work for Option, Result, enums, literals, blocks, async, and contextual match", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual([
    "xenon",
    "null",
    "none",
    "ok:9",
    "err:bad",
    "ok:8",
    "err:missing",
    "slow",
    "yes",
    "no",
    "minus one",
    "zero",
    "other:42",
    "null",
    "hello",
    "world",
    "11:boom",
    "saw:7,saw:none,done-ok,err:boom",
    "1,-1",
    "42,105",
  ]);
});

test("async match evaluates awaited discriminant and arms", async () => {
  const asyncCode = `public class Main {
    public function Main() {}
    public static async function run():Promise<Array<int>> {
      var a = await check(Some(5))
      var b = await check(None)
      return [a, b]
    }
    private static async function check(opt:Option<int>):Promise<int> {
      var resolved = await Promise.resolve(opt)
      return match (resolved) {
        Some(v) => await Promise.resolve(v * 2)
        None => 0
      }
    }
  }`;
  const result = compileProject([{ path: "Main.xn", text: asyncCode }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const asyncOut = join(out, "async");
  for (const output of result.outputs) await Bun.write(join(asyncOut, output.path), output.text);
  const { Main } = await import(join(asyncOut, "Main.js"));
  expect(await Main.run()).toEqual([10, 0]);
});

test("match expressions emit valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".match-ts"))).toEqual([]);
});

test("match reports exhaustiveness, invalid pattern, duplicate/unreachable, jump, and branch errors", () => {
  const invalid = `enum Light { Red, Yellow, Green }
public class Main {
  public function Main() {}
  public static function test(opt:Option<int>, res:Result<int, String>, light:Light, flag:bool, n:int):int {
    var a = match (opt) { Some(v) => v }
    var b = match (res) { Ok(v) => v }
    var c = match (light) { Light.Red => 1, Light.Green => 2 }
    var d = match (flag) { true => 1 }
    var e = match (n) { 1 => 1 }
    var f = match (n) { Some(v) => v, _ => 0 }
    var g = match (opt) { Ok(v) => v, _ => 0 }
    var h = match (opt) { Some => 1, None() => 0 }
    var i = match (opt) { Foo.Some(v) => v, None => 0 }
    var j = match (opt) { Some(v) => v, Some(w) => w, None => 0 }
    var k = match (n) { 1 => 1, _ => 0, 2 => 2 }
    var l = match (n) { 1 => 1, 'bad' => 2, _ => 0 }
    var m = match (opt) { Some(v) => v, None => 'wrong' }
    for (var x of 0..3) {
      var p = match (opt) {
        Some(v) => { break }
        None => 0
      }
      var q = match (opt) {
        Some(v) => { continue }
        None => 0
      }
    }
    return a + b + c + d + e + f + g + h + i + j + k + l + (m as int ?? 0)
  }
}`;
  const result = compileProject([{ path: "Main.xn", text: invalid }], { main: "Main" });
  const errors = result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code);
  expect(errors).toContain("X0346"); // non-exhaustive
  expect(errors).toContain("X0347"); // invalid variant pattern
  expect(errors).toContain("X0348"); // duplicate / unreachable arm
  expect(errors).toContain("X0349"); // jump out of match arm
  expect(errors).toContain("X0319"); // pattern can never match
  expect(errors).toContain("X0318"); // incompatible branch types
});

test("match block arms require explicit return when yielding a value", () => {
  const missingReturn = `public class Main {
    public function Main() {}
    public static function missingTyped(opt:Option<int>):int {
      return match (opt) {
        Some(v) => {
          var x = v + 1
          x
        }
        None => 0
      }
    }
    public static function partialReturn(opt:Option<int>):int {
      return match (opt) {
        Some(v) => {
          if (v > 0) return v
        }
        None => 0
      }
    }
    public static function inferredVoidMismatch(opt:Option<int>):int {
      var x = match (opt) {
        Some(v) => {
          var y = v + 1
          y
        }
        None => 0
      }
      return x
    }
  }`;
  const result = compileProject([{ path: "Main.xn", text: missingReturn }], { main: "Main" });
  const errors = result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code);
  expect(errors).toEqual(["X0314", "X0314", "X0318"]);
});

test("match allows loops and nested functions inside arm blocks to use break, continue, and return", () => {
  const valid = `public class Main {
    public function Main() {}
    public static function run(opt:Option<int>):int {
      return match (opt) {
        Some(limit) => {
          var helper = (x:int):int => { return x + 1 }
          var sum = 0
          for (var i of 0..limit) {
            if (i == 1) continue
            if (i == 4) break
            sum += helper(i)
          }
          return sum
        }
        None => 0
      }
    }
  }`;
  const result = compileProject([{ path: "Main.xn", text: valid }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
});

test("completions inside match arm include pattern binding", () => {
  const src = `public class Main {
  public function Main() {
    var opt:Option<String> = Some('hi')
    var len = match (opt) {
      Some(word) => wo
      None => 0
    }
  }
}`;
  const analysis = new XenonProject(join(import.meta.dir, ".match-service", "src"));
  analysis.set("Main.xn", src);
  const offset = src.indexOf("=> wo") + "=> wo".length;
  const items = analysis.completions("Main.xn", offset);
  expect(items.some((i) => i.label === "word" && i.detail === "word:String")).toBe(true);
});
