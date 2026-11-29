/** Range membership: `n in 0..10`, `n in 0..=10`, `n in 0..` → zero-allocation comparisons. */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
const warnings = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "warning").map((d) => `${d.code} ${d.message}`);

const program = `public class Main {
  public static var calls:Int = 0;
  public function Main() {}

  public static function next():Int {
    calls++;
    return 5
  }

  public static constexpr function inTen(n:Int):Bool => n in 0..10
  public static constexpr function inTenInc(n:Int):Bool => n in 0..=10
  public static constexpr function nonNeg(n:Int):Bool => n in 0..

  public static function run():String {
    var n = 5;
    var r1 = n in 0..10;
    var r2 = 10 in 0..10;
    var r3 = 10 in 0..=10;
    var r4 = -1 in 0..;
    var r5 = 0 in 0..;
    var r6 = 0.5 in 0.0..1.0;

    // Expression on the left is evaluated once.
    calls = 0;
    var r7 = next() in 0..10;
    var r8 = !(n in 10..20) && n in 1 + 1..3 + 3;
    var r9 = n in 0..10 ? 'yes' : 'no';

    // Constexpr folding.
    var c1 = inTen(5);
    var c2 = inTen(10);
    var c3 = inTenInc(10);
    var c4 = nonNeg(-1);

    // Plain JS in still works.
    var obj:Object = { a: 1 };
    var hasA = 'a' in obj;

    return $'{r1},{r2},{r3},{r4},{r5},{r6},{r7},{calls},{r8},{r9},{c1},{c2},{c3},{c4},{hasA}'
  }
}
`;

test("n in a..b compiles to zero-allocation comparisons, evaluates left once, folds constexpr, and runs", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main" });
  expect(errors(result)).toEqual([]);
  expect(warnings(result)).toEqual([]);

  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("n >= 0 && n < 10");
  expect(js).toContain("n >= 0 && n <= 10");
  expect(js).toContain("n >= 0;");
  expect(js).toContain("($t = Main.next()) >= 0 && $t < 10");
  expect(js).toContain("let c1 = true;");
  expect(js).toContain("let c2 = false;");
  expect(js).toContain("let c3 = true;");
  expect(js).toContain("let c4 = false;");
  expect(js).toContain("'a' in obj");

  const Main = new Function(`${js.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)();
  expect(Main.run()).toBe("true,false,true,false,true,true,true,1,true,yes,true,false,true,false,true");
});

test("reports non-numeric operands (X0315), nullable value (X0398), and empty constant range (X0331)", () => {
  const bad = `public class Main {
  public function Main() {}
  public static function check(s:String, maybe:Int?):Void {
    trace(s in 0..10);      // X0315
    trace(5 in 'a'..10);    // X0315
    trace(maybe in 0..10);  // X0398
    trace(5 in 10..0);      // X0331 warning
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: bad }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0315", "X0315", "X0398"]);
  expect(result.diagnostics.items.filter((d) => d.severity === "warning").map((d) => d.code)).toEqual(["X0331"]);
});

test("TypeScript output for range membership type-checks", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main", target: "ts" });
  expect(errors(result)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".in-range-ts"))).toEqual([]);
});

afterAll(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(join(import.meta.dir, ".in-range-ts"), { recursive: true, force: true });
});
