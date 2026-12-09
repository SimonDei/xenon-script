/** `Optional<T>`: typed presence, defaults, callbacks and transformations. */
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".optional-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".optional-ts"), { recursive: true, force: true }),
]));

const code = `public class Main {
  public function Main() {}

  public static function run():Array<String> {
    var none:Optional<String> = Optional.empty()
    var present = Optional.of('xenon')
    var nullable:String? = null
    var fromNull:Optional<String> = Optional.ofNullable(nullable)
    var seen = ''
    present.ifPresent((value) => { seen = value })
    var mapped = present.map((value) => value.length)
    var flat = present.flatMap((value) => Optional.of(value + '!'))
    var filtered = present.filter((value) => value.length > 10)
    var supplied = none.orElseGet(() => 'generated')
    return [
      $'{none.isPresent()} {none.isEmpty()} {fromNull.isEmpty()}',
      $'{present.get()} {none.orElse('fallback')} {supplied} {seen}',
      $'{mapped.orElse(-1)} {flat.orElse('-')} {filtered.isEmpty()}',
      $'{none.toString()} {present.toString()}'
    ]
  }

  public static function badGet():String {
    var none:Optional<String> = Optional.empty()
    return none.get()
  }

  public static function badOf():void {
    var value:* = null
    Optional.of(value)
  }
}
`;

test("Optional handles presence, defaults, callbacks, filters and mappings", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual([
    "false true true",
    "xenon fallback generated xenon",
    "5 xenon! true",
    "Optional.empty Optional[xenon]",
  ]);
  expect(() => Main.badGet()).toThrow("No value present");
  expect(() => Main.badOf()).toThrow("Optional.of needs a non-null value");
});

test("Optional emits valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".optional-ts"))).toEqual([]);
});
