/** `Collection<T>`: the mutable iterable capability. */
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".collection-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".collection-ts"), { recursive: true, force: true }),
]));

const code = `class Bag<T> implements Collection<T> {
  private final values:Array<T> = []

  public function Bag() {}
  public function get length():Int => values.length
  public function isEmpty():Bool => length == 0
  public function contains(value:T):Bool => values.includes(value)
  public function add(value:T):Bool {
    if (contains(value)) return false
    values.push(value)
    return true
  }
  public function remove(value:T):Bool {
    var index = values.indexOf(value)
    if (index < 0) return false
    values.splice(index, 1)
    return true
  }
  public function clear():Void { values.splice(0) }
  public function [Symbol.iterator]():Iterator<T> => values.values()
}

public class Main {
  public function Main() {}

  public static function run():Array<String> {
    var bag = new Bag<String>()
    var before = bag.add('one')
    var duplicate = bag.add('one')
    var removed = bag.remove('missing')
    bag.add('two')
    var all:Array<String> = []
    Main.append(bag, all)
    return [$'{before} {duplicate} {removed}', all.join(','), $'{bag is Collection} {bag.length}']
  }

  public static function append<T>(source:Collection<T>, target:Array<T>):Void {
    for (var value:T of source) target.push(value)
  }
}
`;

test("Collection extends Iterable and provides mutable collection operations", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual(["true false false", "one,two", "true 2"]);
});

test("a Collection implementation must provide every mutable and iterable member", () => {
  const result = compileProject([
    { path: "Main.xn", text: `class Broken<T> implements Collection<T> {
  public function Broken() {}
}
public class Main { public function Main() {} }` },
  ], { main: "Main" });
  const errors = result.diagnostics.items.filter((d) => d.severity === "error");
  expect(errors.map((d) => d.code)).toEqual(expect.arrayContaining(["X0787"]));
});

test("Collection emits valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".collection-ts"))).toEqual([]);
});
