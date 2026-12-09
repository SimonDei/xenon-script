/** Bare XML-style HTML literals that evaluate to real DOM nodes (`HTMLElement`, `HTMLInputElement`, `DocumentFragment`, …). */
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Window } from "happy-dom";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (r: ReturnType<typeof compileProject>) =>
  r.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);

const stripModule = (code: string) =>
  code.replace(/^import \{ HtmlRuntime as (\$\w+) \} from .*$/gm, "const $1 = HtmlRuntime;")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "").replace(/\/\/# sourceMappingURL.*$/gm, "");

const source = `public class Main {
  public function Main() {}

  public static function build(title:String, items:Array<String>, onSave:(Event) -> void):HTMLElement {
    var input:HTMLInputElement = <input type='text' value={title} disabled={false} data-role='title' />
    var extra = { 'aria-label': 'main card', 'data-count': items.length }
    var frag:DocumentFragment = <>
      <span>first</span>
      <span>second</span>
    </>
    var xss = '<script>alert(1)</script>'
    var card:HTMLElement = <div class="card" {...extra} style={{ color: 'red' }}>
      <!-- comment is ignored -->
      <h2>{title}: don't &amp; won't</h2>
      {input}
      <ul>
        {[for (item of items) if (item != '') <li>{item}</li>]}
      </ul>
      <p>{xss}</p>
      <div class='frag'>{frag}</div>
      <button type='button' disabled onclick={onSave}>Save</button>
      <br />
    </div>
    return card
  }

  public static function comparisons(a:int, b:int):bool {
    var list:Array<int> = [a, b]
    return a < b && (a + 1) < (b + 2) && list.length < 10
  }
}
`;

test("HTML literals compile to real DOM nodes and run against happy-dom", async () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main" });
  expect(errors(result)).toEqual([]);

  const preludeJs = result.outputs.find((o) => o.path === "xenon/Prelude.js")!.text;
  const runtimeJs = result.outputs.find((o) => o.path === "xenon/HtmlRuntime.js")!.text;
  const mainJs = result.outputs.find((o) => o.path === "Main.js")!.text;

  const window = new Window();
  try {
    const run = new Function(
      "document",
      "Node",
      `${stripModule(preludeJs)}\n${stripModule(runtimeJs)}\n${stripModule(mainJs)}\nreturn Main;`,
    );
    const Main = run(window.document, window.Node);

    let clicked = "";
    const card = Main.build("Hello", ["one", "", "two"], (e: Event) => {
      clicked = e.type;
    });

    expect(card.tagName).toBe("DIV");
    expect(card.getAttribute("class")).toBe("card");
    expect(card.getAttribute("aria-label")).toBe("main card");
    expect(card.getAttribute("data-count")).toBe("3");
    expect(card.style.color).toBe("red");

    expect(card.querySelector("h2")?.textContent).toBe("Hello: don't & won't");

    const input = card.querySelector("input");
    expect(input?.getAttribute("type")).toBe("text");
    expect(input?.getAttribute("value")).toBe("Hello");
    expect(input?.hasAttribute("disabled")).toBe(false);
    expect(input?.getAttribute("data-role")).toBe("title");

    const lis = Array.from(card.querySelectorAll("li"), (li: { textContent: string | null }) => li.textContent);
    expect(lis).toEqual(["one", "two"]);

    // Interpolated HTML string is a safe text node, not parsed as markup.
    expect(card.querySelector("script")).toBeNull();
    expect(card.querySelector("p")?.textContent).toBe("<script>alert(1)</script>");

    // Fragment children were moved into `.frag`.
    const spans = Array.from(card.querySelectorAll(".frag span"), (s: { textContent: string | null }) => s.textContent);
    expect(spans).toEqual(["first", "second"]);

    // Boolean attribute and event listener work.
    const btn = card.querySelector("button");
    expect(btn?.hasAttribute("disabled")).toBe(true);
    btn?.dispatchEvent(new window.Event("click"));
    expect(clicked).toBe("click");

    expect(card.querySelector("br")).not.toBeNull();
    expect(Main.comparisons(1, 2)).toBe(true);
  } finally {
    await window.happyDOM.close();
  }
});

test("specific DOM element types and event handler parameter types are inferred and checked", () => {
  const ok = compileProject([{
    path: "Main.xn",
    text: `public class Main {
  public function Main() {
    var inp:HTMLInputElement = <input type='checkbox' />
    var sel:HTMLSelectElement = <select><option value='a'>A</option></select>
    var tpl:HTMLTemplateElement = <template><p>hi</p></template>
    var btn = <button onclick={e => trace(e.type)}>Go</button>
    trace(inp.value, sel.selectedIndex, tpl.content, btn.tagName)
  }
}`,
  }], { main: "Main" });
  expect(errors(ok)).toEqual([]);

  const bad = compileProject([{
    path: "Main.xn",
    text: `public class Main {
  public function Main() {
    var inp:HTMLInputElement = <div>not an input</div>
    var btn = <button onclick={123}>Bad</button>
    trace(inp, btn)
  }
}`,
  }], { main: "Main" });
  expect(errors(bad)).toEqual([
    "X0308 mismatched types",
    "X0308 mismatched types",
  ]);
});

test("XML-style syntax errors are reported clearly", () => {
  const mismatched = compileProject([{
    path: "Main.xn",
    text: `public class Main { public function Main() { var x = <div>hi</span>; trace(x) } }`,
  }], { main: "Main" });
  expect(errors(mismatched)).toEqual(["X0100 mismatched closing tag `</span>` (expected `</div>`)"]);

  const unclosed = compileProject([{
    path: "Main.xn",
    text: `public class Main { public function Main() { var x = <div>hi; trace(x) } }`,
  }], { main: "Main" });
  expect(errors(unclosed)).toContain("X0100 unclosed `<div>` tag");
});

test("the TypeScript output of HTML literals type-checks", () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", target: "ts" });
  expect(errors(result)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".html-literals-ts"))).toEqual([]);
});

afterAll(() => rm(join(import.meta.dir, ".html-literals-ts"), { recursive: true, force: true }));
