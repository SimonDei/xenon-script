/** `Int`/`UInt` arithmetic wraps to 32 bits (as in C, Java and C#) instead of turning into an inexact `Float`. */
import { afterAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ENTRY_FILE } from "../src/codegen.ts";
import { compileProject } from "../src/compiler.ts";

const out = join(import.meta.dir, ".integers-out");
afterAll(() => rm(out, { recursive: true, force: true }));

test("+, -, * and negation wrap; compound assignments and ++ too; float, / and % don't", async () => {
  const text = await Bun.file(join(import.meta.dir, "fixtures", "integers.xn")).text();
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("Math.imul(big, big)");
  expect(js).toContain("n = (n + 1) | 0;");
  expect(js).toContain("5 - 8"); // literals whose result fits: as written
  for (const o of result.outputs) {
    await mkdir(dirname(join(out, o.path)), { recursive: true });
    await Bun.write(join(out, o.path), o.text);
  }
  const proc = Bun.spawn(["bun", join(out, ENTRY_FILE)], { stdout: "pipe", stderr: "pipe" });
  const printed = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
  expect(printed.trim().split("\n")).toEqual([
    "-2147483648 -2 2147483647 -2147483648",
    "-1757895751 370370367 -2147483648 -3",
    "-2147483648 2147483647 -2147483648 -2147483647",
    "-2147483648 2147483645",
    "4294967295 0",
    "2147483647.5 2.5 1",
  ]);
});

const small = `public class Main {
  public function Main() {}

  public static function run():Array<String> {
    var b:byte = 127
    b++                                  // wraps: -128
    var s:short = short.MAX_VALUE
    s += 1                               // wraps: -32768
    var r:byte = 100
    r *= 3                               // 300 wraps to 44
    var m:byte = -128
    m--                                  // 127
    var sum:int = b + byte(200)          // arithmetic is int: -128 + -56
    var wide:int = b                     // widening: byte → short → int → float
    var sh:short = b
    var f:float = s
    var x:* = 5
    var y:* = 300
    return [$'{b} {s} {r} {m} {sum}', $'{wide} {sh} {f} {-m}', $'{byte(200)} {short(40000)} {byte(-129)} {short(1.9)}',
      $'{x is byte} {y is byte} {y is short} {1.5 is short}', $'{byte.MIN_VALUE} {short.MIN_VALUE}']
  }
}
`;

test("byte and short: 8- and 16-bit two's complement, wrapping conversions, compound assignments and ++", async () => {
  const result = compileProject([{ path: "Main.xn", text: small }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("<< 24 >> 24");
  expect(js).toContain("<< 16 >> 16");
  for (const o of result.outputs) {
    await mkdir(dirname(join(out, "small", o.path)), { recursive: true });
    await Bun.write(join(out, "small", o.path), o.text);
  }
  const { Main } = await import(join(out, "small", "Main.js"));
  expect(Main.run()).toEqual(["-128 -32768 44 127 -184", "-128 -128 -32768 -127", "-56 -25536 127 1", "true false true false", "-128 -32768"]);
});

test("byte and short: arithmetic gives int (byte() converts back), no implicit narrowing, ranges of literals", () => {
  const bad = `public class Main {
  public function Main() {}
  public static function f(b:byte, s:short, i:int, u:uint):void {
    var x:byte = 200
    var y:byte = b + 1
    var z:byte = s
    var w:short = i
    var v:byte = u
    b /= 2
    b &= 3
    trace(x, y, z, w, v)
  }
}
`;
  const errors = compileProject([{ path: "Main.xn", text: bad }], { main: "Main" }).diagnostics.items.filter((d) => d.severity === "error");
  expect(errors.map((d) => d.labels.find((l) => l.primary)!.message)).toEqual([
    "expected `byte`, found `int`",
    "expected `byte`, found `int`",
    "expected `byte`, found `short`",
    "expected `short`, found `int`",
    "expected `byte`, found `uint`",
    "`/=` produces `float`, but the target is `byte`",
    "`&=` produces `int`, but the target is `byte`",
  ]);
  // Only arithmetic explains itself: `b + 1` is an `Int`.
  expect(errors.filter((d) => d.notes.some((n) => n.includes("arithmetic on `byte`"))).length).toBe(1);
  expect(errors.every((d) => d.help.length > 0 || d.labels[0]?.message?.includes("produces"))).toBe(true);
});

test("byte and short in the TypeScript output are numbers", async () => {
  const { typeCheck } = await import("./tsemit.ts");
  const result = compileProject([{ path: "Main.xn", text: small }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(out, "small-ts"))).toEqual([]);
});
