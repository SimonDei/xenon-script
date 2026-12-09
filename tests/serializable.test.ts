/** `Serializable`: runtime marker and the matching `NotSerializableException`. */
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const out = join(import.meta.dir, ".serializable-out");
afterAll(() => Promise.all([
  rm(out, { recursive: true, force: true }),
  rm(join(import.meta.dir, ".serializable-ts"), { recursive: true, force: true }),
]));

const code = `class Packet implements Serializable {
  public final body:String
  public function Packet(body:String) { this.body = body }
}

class Plain {
  public function Plain() {}
}

public class Main {
  public function Main() {}

  public static function mark(value:*):bool => value is Serializable

  public static function reject(value:*):String {
    if (value is Serializable) return 'ok'
    throw new NotSerializableException('value is not serializable', value)
  }

  public static function run():Array<String> {
    var packet = new Packet('x')
    var plain = new Plain()
    try {
      Main.reject(plain)
    } catch (e:NotSerializableException) {
      return [$'{Main.mark(packet)}', $'{Main.mark(plain)}', e.name, e.message, $'{e.cause is Plain}']
    }
    return []
  }
}
`;

test("Serializable marks values at runtime and NotSerializableException keeps its cause", async () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  for (const output of result.outputs) await Bun.write(join(out, output.path), output.text);
  const { Main } = await import(join(out, "Main.js"));
  expect(Main.run()).toEqual(["true", "false", "NotSerializableException", "value is not serializable", "true"]);
});

test("Serializable and NotSerializableException emit valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".serializable-ts"))).toEqual([]);
});
