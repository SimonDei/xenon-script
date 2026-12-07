/** `?.` stops the whole chain, as in JavaScript: `a?.b.c` is `null` when `a` is, without `?.` on every link. */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.labels.find((l) => l.primary)!.message}`);

const code = `typedef Inner = { list:Array<Int>, name:String, ?note:String }
typedef Outer = { inner:Inner }

public class Main {
  public function Main() {}

  public static function run(o:Outer?):String {
    var a:Int? = o?.inner.list[0]
    var b:Int? = o?.inner.name.length
    var c:String? = o?.inner.name.toUpperCase()
    var d:Int? = o?.inner.list.at(1)
    var e:Int? = o?.inner.note?.length
    return $'{a},{b},{c},{d},{e}'
  }
}
`;

test("a chain after `?.` is skipped when the value is null, and typed as if it went on", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(errors(result)).toEqual([]);
  const out = join(import.meta.dir, ".optional-chain-out");
  await rm(out, { recursive: true, force: true });
  try {
    for (const o of result.outputs) await Bun.write(join(out, o.path), o.text);
    const { Main } = await import(join(out, "Main.js"));
    expect(new Main().initial).toBeUndefined();
    // A null object stops before the checked index `[0]` (it would throw on `undefined`).
    expect(Main.run(null)).toBe("undefined,undefined,undefined,undefined,undefined"); // JavaScript's `undefined`, which Xenon treats as `null`
    expect(Main.run({ inner: { list: [7, 8], name: "ann" } })).toBe("7,3,ANN,8,undefined");
    expect(Main.run({ inner: { list: [1], name: "", note: "hi" } }).split(",")[4]).toBe("2");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("only the null that `?.` adds is skipped: a member that may be null itself still needs a check", () => {
  const bad = `typedef Inner = { name:String, ?note:String }
typedef Outer = { inner:Inner }
public class Main {
  public function Main() {}
  public static function f(o:Outer?, xs:Array<Int>?):Void {
    var a = o?.inner.note.length
    var b = xs[0]
    var c:Int = o?.inner.name.length
    trace(a, b, c)
  }
}
`;
  expect(errors(compileProject([{ path: "Main.xn", text: bad }], { main: "Main" }))).toEqual([
    "X0398 `String?`",
    "X0398 `Array<Int>?`",
    "X0308 expected `Int`, found `Int?`",
  ]);
});

test("optional assignment still checks the target; updates remain invalid", () => {
  const bad = `class Box { public var n:Int = 0; public var inner:Box? = null }
public class Main {
  public function Main() {}
  public static function f(b:Box?, list:Array<Int>?):Void {
    b?.n = 1
    b?.inner.n = 2
    b?.n++
    list?.[0] = 3
    if (var box:Box = b) box.n = 4
  }
}
`;
  expect(errors(compileProject([{ path: "Main.xn", text: bad }], { main: "Main" }))).toEqual([
    "X0398 `Box?`", // `inner` may be null itself
    "X0105 contains `?.`",
  ]);
});

test("optional assignments short-circuit and preserve side effects and results", async () => {
  const source = `
class Box {
  public var n:Int = 0
  public var flag:Bool = false
  public var inner:Box? = null
  public function get():Box => this
}
typedef Factory = { make:(() -> Box)? }
public class Main {
  public var initial:Int? = (Main.absent()?.n = 2)
  public function Main() {}
  public static function absent():Box? => null
  public static function defaulted(value:Int? = (Main.absent()?.n = 3)):Int? => value
  public static function set(get:() -> Box?, rhs:() -> Int):Int? => get()?.n = rhs()
  public static function nested(box:Box?, rhs:() -> Int):Int? => box?.inner?.n = rhs()
  public static function index(xs:Array<Int>?, key:() -> Int, rhs:() -> Int):Int? => xs?.[key()] += rhs()
  public static function call(box:Box?, rhs:() -> Int):Int? => box?.get().n = rhs()
  public static function optionalCall(factory:Factory?, rhs:() -> Int, Reflect:*, $apply:Int):Int? => factory?.make?.().n = rhs()
  public static function dynamic(value:*, rhs:() -> Int):* => value?.inner.n = rhs()
  public static function increment(box:Box):Int? => box?.n += 1
  public static function collision(get:() -> Box?, $t:Int, $optional:Int):Int? => get()?.n += $t + $optional
  public static function logical(box:Box?, rhs:() -> Bool):Bool? => box?.flag ||= rhs()
  public static async function awaited(box:Box?, rhs:() -> Promise<Int>):Promise<Int?> => box?.n = await rhs()
}
`;
  const input = [{ path: "Main.xn", text: source }];
  const result = compileProject(input, { main: "Main" });
  expect(errors(result)).toEqual([]);
  const ts = compileProject(input, { main: "Main", target: "ts" });
  expect(errors(ts)).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".optional-chain-ts"))).toEqual([]);
  const out = await mkdtemp(join(tmpdir(), "xenon-optional-assignment-"));
  try {
    for (const o of result.outputs) await Bun.write(join(out, o.path), o.text);
    const { Main } = await import(join(out, "Main.js"));
    let reads = 0, writes = 0, keys = 0;
    const rhs = () => { writes++; return 7; };
    const absent = () => { reads++; return null; };
    expect(Main.set(absent, rhs)).toBeUndefined();
    expect([reads, writes]).toEqual([1, 0]);
    const box: { n: number; flag: boolean; inner: { n: number } | null; get(): unknown } = { n: 1, flag: true, inner: null, get() { return this; } };
    expect(Main.set(() => { reads++; return box; }, rhs)).toBe(7);
    expect([reads, writes, box.n]).toEqual([2, 1, 7]);
    expect(Main.defaulted()).toBeUndefined();
    expect(Main.nested(box, rhs)).toBeUndefined();
    expect(writes).toBe(1);
    const inner = { n: 0 };
    box.inner = inner;
    expect(Main.nested(box, rhs)).toBe(7);
    expect(inner.n).toBe(7);
    const key = () => { keys++; return 0; };
    expect(Main.index(null, key, rhs)).toBeUndefined();
    expect(keys).toBe(0);
    const list = [2147483647];
    expect(Main.index(list, key, rhs)).toBe(-2147483642);
    expect([keys, list[0]]).toEqual([1, -2147483642]);
    expect(Main.call(box, rhs)).toBe(7);
    let getters = 0;
    const factory = { value: box, get make() { getters++; return function (this: { value: typeof box }) { return this.value; }; } };
    expect(Main.optionalCall(factory, rhs, null, 0)).toBe(7);
    expect(getters).toBe(1);
    expect(Main.optionalCall({ make: null }, rhs, null, 0)).toBeUndefined();
    expect(Main.dynamic(null, rhs)).toBeUndefined();
    expect(() => Main.dynamic({ inner: null }, rhs)).toThrow();
    box.n = 2147483647;
    expect(Main.increment(box)).toBe(-2147483648);
    box.n = 0;
    expect(Main.collision(() => box, 2, 3)).toBe(5);
    const beforeLogical = writes;
    const boolRhs = () => { writes++; return true; };
    expect(Main.logical(box, boolRhs)).toBe(true);
    expect(Main.logical(null, boolRhs)).toBeUndefined();
    expect(writes).toBe(beforeLogical);
    box.flag = false;
    expect(Main.logical(box, boolRhs)).toBe(true);
    expect(await Main.awaited(null, async () => { writes++; return 9; })).toBeUndefined();
    expect(await Main.awaited(box, async () => 9)).toBe(9);
    expect(box.n).toBe(9);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("optional assignment does not establish definite assignment or narrow conditional writes", () => {
  const source = `
class Box { public var n:Int = 0 }
public class Main {
  public function Main() {}
  public static function find(n:Int):Box? => null
  public static function set(box:Box?, value:Int?):Void {
    final definite:Int
    find(definite = 1)?.n = 2
    trace(definite)
    final result:Int
    box?.n = (result = 1)
    trace(result)
    box?.n = (value = 1) ?? 0
    var required:Int = value
  }
}`;
  const codes = compileProject([{ path: "Main.xn", text: source }], { main: "Main" }).diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code);
  expect(codes).toEqual(["X0511", "X0308"]);
});

test("optional assignment rejects incompatible values and readonly targets", () => {
  const source = `
class Box {
  public final n:Int = 1
  public var count:Int = 0
  public get readOnly():Int => count
}
class Indexed {
  public function operator[](index:Int):Int => 1
}
public class Main {
  public function Main() {}
  public static function set(box:Box?, view:const Box?, indexed:Indexed?):Void {
    box?.n = 2
    box?.readOnly = 2
    view?.count = 2
    box?.count = 'wrong'
    var required:Int = (box?.count = 1)
    indexed?.[0] += 1
  }
}`;
  const codes = compileProject([{ path: "Main.xn", text: source }], { main: "Main" }).diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code);
  expect(codes).toEqual(["X0502", "X0504", "X0904", "X0308", "X0308", "X0374"]);
});

test("the TypeScript output of chains type-checks", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(errors(result)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".optional-chain-ts"))).toEqual([]);
});

afterAll(() => rm(join(import.meta.dir, ".optional-chain-ts"), { recursive: true, force: true }));
