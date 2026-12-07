import { expect, test } from "bun:test";
import { compileProject } from "../src/compiler.ts";

const compile = (text: string) => compileProject([{ path: "Main.xn", text }], { main: "Main" });
const errors = (text: string) => compile(text).diagnostics.items.filter((d) => d.severity === "error");

test("const is not a variable, destructuring, or field declaration modifier", () => {
  for (const source of [
    `public class Main { public function Main() { const value:Int = 1 } }`,
    `public class Main { public const value:Int = 1 }`,
    `public class Main { public function Main() { const [value] = [1] } }`,
  ]) {
    expect(errors(source).length).toBeGreaterThan(0);
  }
});

test("final declarations work and const methods and read-only views remain", () => {
  const result = compile(`public class Main {
  public final value:Int = 1
  public function Main() {
    final local:Int = 2
    var view:const Main = this
    trace(local, view.read())
  }
  public function read():Int const => value
}`);
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
});
