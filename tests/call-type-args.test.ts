/** Explicit type arguments on calls: `Promise.reject<Int>('boom')`, `box.map<String>(…)`, `id<Array<Int>>([1])`. */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { renderAll } from "../src/diagnostics.ts";
import { XenonProject } from "../src/service.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
const warnings = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "warning").map((d) => `${d.code} ${d.message}`);

const program = `class Animal {
  public final name:String;
  public function Animal(name:String) { this.name = name; }
}
class Dog extends Animal {
  public function Dog(name:String) { super(name); }
}
class Box<T> {
  public final value:T;
  public function Box(value:T) { this.value = value; }
  public function map<U>(f:(x:T) -> U):Box<U> => new Box<U>(f(value))
}

public class Main {
  public function Main() {}

  public static function id<T>(x:T):T => x
  public static function empty<T>():Array<T> => []
  public static function pair<A, B>(a:A, b:B):Tuple<A, B> => [a, b]
  public static function nameOf<T extends Animal>(a:T):String => a.name
  public static function extract<T, K>(item:T, key:(x:T) -> K):K => key(item)

  public static function run():String {
    var n = id<Int>(42);
    var s = id<String>('hi');
    var list = empty<String>();
    list.push(s);
    var p = pair<String, Int>('age', n);

    // Nested generics (>> and >>>), nullable, union, shape, function type, const, wildcard.
    var nested = id<Array<Array<Int>>>([[1, 2]]);
    var deep = id<Map<String, Array<Int>>>(new Map([['a', [3]]]));
    var maybe = id<Int?>(null);
    var either = id<Int | String>('ok');
    var shape = id<{ x:Int }>({ x: 7 });
    var fn = id<(Int) -> String>((k) => $'v={k}');
    var ro = id<const Array<Int>>([9]);
    var anyVal = id<*>(123);

    // Contextual typing of arrows & literals from explicit type arguments.
    var dog = new Dog('Rex');
    var dogName = extract<Dog, String>(dog, d => d.name);
    var boxed = new Box<Int>(5).map<String>(x => $'#{x}');
    var optBox:Box<Int>? = new Box<Int>(8);
    var optMapped = optBox?.map<String>(x => $'!{x}');

    // Local generic function.
    function wrap<T>(v:T):Array<T> { return [v] }
    var wrapped = wrap<Int>(n);

    // Standard library: calls that couldn't be inferred without a target type.
    var rejected = Promise.reject<Int>('boom');
    void rejected.catch(_ => 0);
    var resolved = Promise.resolve<Int>(10);
    var chained = resolved.then<String>(v => $'{v}');
    var flattened = resolved.then<String>(v => Promise.resolve($'{v}'));
    var tried = Promise.try<Int>(() => 99);
    void chained; void flattened; void tried;
    var r = Promise.withResolvers<Int>();
    r.resolve(1);
    var rv = Promise.withResolvers<Void>();
    rv.resolve();

    return $'{n},{p[0]}={p[1]},{nested[0][1]},{deep.get('a')?.[0]},{maybe ?? 0},{either},{shape.x},{fn(4)},{ro[0]},{anyVal},{nameOf<Dog>(dog)},{dogName},{boxed.value},{optMapped?.value},{wrapped[0]}'
  }
}
`;

test("explicit type arguments compile, erase from JS, and run", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main" });
  expect(errors(result)).toEqual([]);
  expect(warnings(result)).toEqual([]);

  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).not.toContain("<Int>");
  expect(js).not.toContain("<String>");
  expect(js).toContain("Main.id(42)");
  expect(js).toContain("Promise.reject('boom')");
  expect(js).toContain("Promise.withResolvers()");
});

test("comparisons with `<`, `>`, `>>`, `>=` are never misparsed as call type arguments", () => {
  const code = `public class Main {
  public function Main() {}
  public static function f(a:Bool, b:Bool):Bool => a && b
  public static function test(a:Int, b:Int, c:Int, d:Int):Bool {
    var r1 = a < b;
    var r2 = a < b && c > d;
    var r3 = a < (b);
    var r4 = a < b >> 1;
    var r5 = a < b && c >= 0;
    var r6 = f(a < b, c > d);
    var r7 = a < b ? 1 : 2;
    return r1 && r2 && r3 && r4 && r5 && r6 && r7 > 0
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(errors(result)).toEqual([]);
  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("a < b >> 1");
  expect(js).toContain("c >= 0");
  expect(js).toContain("Main.f(a < b, c > d)");
});

test("reports X0422, X0423, X0880, X0308 and X0421 for invalid call type arguments", () => {
  const bad = `class Animal {}
public class Main {
  public function Main() {}
  public static function id<T>(x:T):T => x
  public static function pair<A, B>(a:A, b:B):Tuple<A, B> => [a, b]
  public static function keep<T extends Animal>(x:T):T => x
  public static function plain(x:Int):Int => x

  public static function checks():Void {
    var a = pair<Int>(1, 2);              // X0422: too few
    var b = id<Int, String>(1);           // X0422: too many
    var c = plain<Int>(1);                // X0423: not generic
    var d = keep<String>('x');            // X0880: misses bound
    var e = id<Int>('wrong');             // X0308: arg doesn't match explicit T
    var f = id<Void>(1);                  // X0421: Void not allowed
    var g = Promise.resolve<Int, String>(1); // X0422: overloaded generic wrong count
    trace<Int>(a, b, c, d, e, f, g);      // X0423: builtin
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: bad }], { main: "Main" });
  const diags = result.diagnostics.items.filter((d) => d.severity === "error");
  const codes = diags.map((d) => d.code);
  expect(codes).toContain("X0422");
  expect(codes).toContain("X0423");
  expect(codes).toContain("X0880");
  expect(codes).toContain("X0308");
  expect(codes).toContain("X0421");
  const rendered = renderAll(diags, { color: false });
  expect(rendered).toContain("`pair` needs 2 type arguments");
  expect(rendered).toContain("`plain` doesn't take type arguments");
  expect(rendered).toContain("`trace` doesn't take type arguments");
  expect(rendered).toContain("`resolve` needs 1 type argument");
});

test("TypeScript output preserves explicit type arguments and type-checks", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main", target: "ts" });
  expect(errors(result)).toEqual([]);
  const ts = result.outputs.find((o) => o.path === "Main.ts")!.text;
  expect(ts).toContain("Main.id<number>(42)");
  expect(ts).toContain("Promise.reject<number>('boom')");
  expect(ts).toContain("Promise.withResolvers<number>()");
  expect(ts).toContain("Promise.withResolvers<void>()");
  expect(typeCheck(result.outputs, join(import.meta.dir, ".call-type-args-ts"))).toEqual([]);
});

test("LSP hover, definition and signature help work with explicit call type arguments", () => {
  const src = `class Item { public final id:Int = 1 }
public class Main {
  public function Main() {}
  public static function id<T>(x:T):T => x
  public static function run():Void {
    var a = id<Item>(new Item());
    var b = id<(Int) -> String>((n) => $'{n}');
    trace(a, b);
  }
}
`;
  const project = new XenonProject(join(import.meta.dir, ".call-type-args-lsp", "src"));
  project.set("Main.xn", src);
  const itemPos = src.indexOf("id<Item>") + 3;
  const hover = project.hover("Main.xn", itemPos);
  expect(hover?.contents).toContain("class Item");

  const def = project.definition("Main.xn", itemPos);
  expect(def[0]?.range.start).toEqual({ line: 0, character: 6 });

  // Signature help inside `id<(Int) -> String>(...)`: skips the `(` inside `(Int) -> String`.
  const argPos = src.indexOf("((n)") + 1;
  const sig = project.signatureHelp("Main.xn", argPos);
  expect(sig?.signatures[0]?.label).toContain("id(x:T):T");
});

afterAll(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(join(import.meta.dir, ".call-type-args-ts"), { recursive: true, force: true });
});
