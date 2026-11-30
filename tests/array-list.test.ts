/** `ArrayList<T>` implements Collection, Clonable and Serializable. */
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".array-list-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".array-list-ts"), { recursive: true, force: true }),
]));

const code = `public class Main {
  public function Main() {}

  public static function run():Array<String> {
    var list = new ArrayList<String>(['one'])
    var collection:Collection<String> = list
    var duplicate = list.add('one')
    list.add('two')
    list.set(1, 'ONE')
    var copy:ArrayList<String> = list.clone()
    copy.remove('two')
    var values:Array<String> = []
    for (var value:String of collection) values.push(value)
    return [
      values.join(','),
      $'{duplicate} {collection.length} {collection.contains('one')} {collection.isEmpty()}',
      $'{list.indexOf('ONE')} {copy.length} {list.toArray().join(',')}',
      $'{list is Clonable} {list is Serializable}'
    ]
  }
}
`;

test("ArrayList implements collection mutation, iteration, cloning, and markers", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual([
    "one,ONE,two",
    "true 3 true false",
    "1 2 one,ONE,two",
    "true true",
  ]);
});

test("ArrayList and its capabilities emit valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".array-list-ts"))).toEqual([]);
});
