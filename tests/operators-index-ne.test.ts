/** User-class `operator[]` and separate `operator!=` (runtime, const views, constexpr, TS emit). */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);

const program = `interface Indexable<T> {
  function operator[](index:int):const T const
}

class Item {
  public var label:String;
  public function Item(label:String) { this.label = label; }
}

class Bag<T> implements Indexable<T> {
  private final items:Array<T>;
  public function Bag(items:Array<T>) { this.items = items; }
  public function operator[](index:int):const T const => items[index]
}

class Vec2 {
  public final x:int;
  public final y:int;
  public constexpr function Vec2(x:int, y:int) { this.x = x; this.y = y; }
  public constexpr function operator[](i:int):int => i == 0 ? x : y
  public constexpr function operator==(other:Vec2):bool => x == other.x && y == other.y
  public constexpr function operator!=(other:Vec2):bool => x != other.x || y != other.y
}

class Counter {
  public final id:int;
  public static var eqCalls:int = 0;
  public static var neCalls:int = 0;
  public function Counter(id:int) { this.id = id; }
  public function operator==(other:Counter):bool const {
    Counter.eqCalls++;
    return id == other.id
  }
  public function operator!=(other:Counter):bool const {
    Counter.neCalls++;
    return id != other.id
  }
}

class OnlyNe {
  public final v:int;
  public function OnlyNe(v:int) { this.v = v; }
  public function operator!=(other:OnlyNe):bool const => v != other.v
}

public class Main {
  public function Main() {}

  public static function run():String {
    var bag = new Bag<Item>([new Item('a'), new Item('b')]);
    var iface:Indexable<Item> = bag;
    var ro:const Bag<Item> = bag;
    var maybe:Bag<Item>? = null;
    var some:Bag<Item>? = bag;

    // Constexpr operator[] and operator!= fold at compile time.
    var cy = new Vec2(3, 4)[1];
    var cne = new Vec2(3, 4) != new Vec2(3, 5);
    var ceq = new Vec2(3, 4) != new Vec2(3, 4);

    // Separate operator!= is called directly; identity and null skip the method.
    Counter.eqCalls = 0;
    Counter.neCalls = 0;
    var c1:Counter? = new Counter(1);
    var c2:Counter? = new Counter(2);
    var nil:Counter? = null;
    var r1 = c1 != c2;     // calls operator!= (true)
    var r2 = c1 != c1;     // same object: false, no call
    var r3 = c1 != nil;    // null: true, no call
    var r4 = nil != c1;    // null: true, no call
    var r5 = nil != nil;   // same null: false, no call
    var r6 = c1 == c2;     // calls operator== (false)

    var o1 = new OnlyNe(1);
    var o2 = new OnlyNe(1);
    var o3 = new OnlyNe(2);

    return $'{bag[0].label},{iface[1].label},{ro[0].label},{maybe?.[0] == null},{some?.[1]?.label},{cy},{cne},{ceq},{r1},{r2},{r3},{r4},{r5},{r6},{Counter.eqCalls},{Counter.neCalls},{o1 != o2},{o1 != o3}'
  }
}
`;

test("user operator[] and separate operator!= compile, fold constexpr, and run", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main" });
  expect(errors(result)).toEqual([]);

  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("['operator[]'](0)");
  expect(js).toContain("?.['operator[]'](0)");
  expect(js).toContain("['operator!=']");
  // Constexpr calls folded to literals.
  expect(js).toContain("let cy = 4;");
  expect(js).toContain("let cne = true;");
  expect(js).toContain("let ceq = false;");

  const prelude = result.outputs.find((o) => o.path === "xenon/Prelude.js")!.text;
  const cleaned = js
    .replace(/^import .*$/gm, "")
    .replace(/^export /gm, "")
    .replace(/\/\/# sourceMappingURL.*$/m, "");
  const preludeClean = prelude
    .replace(/^export /gm, "")
    .replace(/\/\/# sourceMappingURL.*$/m, "");
  const Main = new Function(`${preludeClean}\n${cleaned}\nreturn Main;`)();
  expect(Main.run()).toBe("a,b,a,true,b,4,true,false,true,false,true,true,false,false,1,1,false,true");
});

test("const view checks non-const operator[] and returns const element; index write is X0374", () => {
  const bad = `class Item { public var x:int = 1 }
class MutBag {
  private final items:Array<Item> = [new Item()];
  public function operator[](i:int):Item => items[i]
}
class ConstBag {
  private final items:Array<Item> = [new Item()];
  public function operator[](i:int):const Item const => items[i]
}
public class Main {
  public function Main() {}
  public static function check(m:const MutBag, c:const ConstBag, w:ConstBag):void {
    trace(m[0]);         // X0905: operator[] is not const
    var it:Item = c[0];  // X0308: const Item doesn't fit Item
    w[0] = it;           // X0374: read-only index
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: bad }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0905", "X0308", "X0374"]);
});

test("TypeScript output for user operator[] and separate operator!= type-checks", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main", target: "ts" });
  expect(errors(result)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".operators-index-ne-ts"))).toEqual([]);
});

afterAll(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(join(import.meta.dir, ".operators-index-ne-ts"), { recursive: true, force: true });
});
