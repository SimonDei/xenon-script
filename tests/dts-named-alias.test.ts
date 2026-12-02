import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";

test("named imports reuse an empty interface's base without collapsing interfaces with extra members", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xenon-named-alias-"));
  try {
    await writeFile(join(dir, "library.d.ts"), `
declare class Base {
  on(event: string, callback: () => void): Base;
  on(event: 'error', callback: (error: Error) => void): Base;
}
export interface Prepared extends Base {}
export interface Extended extends Base { extra: string }
export declare class Connection { prepare(sql: string): Base }
export declare function connect(): Connection;
`);
    const text = `import { connect, Connection, Prepared as Statement, Extended } from './library.js'
public class Main {
  public function Main() {
    var connection:Connection = connect()
    var statement:Statement = connection.prepare('select 1')
    var extended:Extended = connection.prepare('select 1')
    trace(statement, extended)
  }
}`;
    const result = compileProject([{ path: "Main.xn", text }], { main: "Main", typeRoot: dir });
    const errors = result.diagnostics.sorted().filter((d) => d.severity === "error");
    expect(errors.map((d) => [d.code, d.labels.find((l) => l.primary)?.span.file.lineOf(d.labels.find((l) => l.primary)!.span.start)])).toEqual([
      ["X0308", 6],
    ]);
    expect(result.declarationErrors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
