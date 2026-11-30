/** `Clonable<T>`: typed cloning, usable as a generic constraint and runtime marker. */
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".clonable-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".clonable-ts"), { recursive: true, force: true }),
]));

const code = `class Animal {
  public final name:String
  public function Animal(name:String) { this.name = name }
}

class Dog extends Animal implements Clonable<Dog> {
  public final breed:String
  public function Dog(name:String, breed:String) {
    super(name)
    this.breed = breed
  }
  public function clone():Dog => new Dog(name, breed)
}

public class Main {
  public function Main() {}

  public static function run():Array<String> {
    var original = new Dog('Rex', 'labrador')
    var copy:Dog = Main.copy(original)
    var source:Clonable<Animal> = original
    var marker:* = original
    return [$'{copy == original} {copy.name} {copy.breed}', $'{source.clone().name}', $'{marker is Clonable}']
  }

  public static function copy<T extends Clonable<T>>(value:T):T => value.clone()
}
`;

test("clone() is typed, covariant, constrained, and exposes a runtime marker", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual(["false Rex labrador", "Rex", "true"]);
});

test("implementations need clone() and constrained arguments must be Clonable", () => {
  const bad = `class Bad implements Clonable<Bad> {
  public function Bad() {}
}
class Plain {
  public function Plain() {}
}
public class Main {
  public function Main() { trace(Main.copy(new Plain())) }
  public static function copy<T extends Clonable<T>>(value:T):T => value.clone()
}
`;
  const errors = compileProject([{ path: "Main.xn", text: bad }], { main: "Main" })
    .diagnostics.items.filter((d) => d.severity === "error");
  expect(errors.map((d) => d.code)).toEqual(expect.arrayContaining(["X0787", "X0880"]));
});

test("Clonable and clone() emit valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".clonable-ts"))).toEqual([]);
});
