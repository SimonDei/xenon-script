/** Custom elements: extending `HTMLElement`, shadow roots, constructed style sheets and `customElements`, run against happy-dom. */
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Window } from "happy-dom";
import { compileProject } from "../src/compiler.ts";
import { bundleOutputs } from "../src/bundle.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);

const main = `public class Main {
  public function Main() {}
  public static function define():Void {
    customElements.define('x-greeting', Greeting)
  }
  /** A \`Class<T>\` may be abstract; TypeScript's \`define\` wants a concrete constructor. */
  public static function defineAs(tag:String, cls:Class<HTMLElement>):Void {
    customElements.define(tag, cls)
  }
}

class Greeting extends HTMLElement {
  public var name:String = 'world'
  private final root:ShadowRoot

  public function Greeting() {
    super()
    root = attachShadow({ mode: 'open' })
    var sheet = new CSSStyleSheet()
    sheet.replaceSync(':host { color: red }')
    root.adoptedStyleSheets = [sheet]
  }

  public static get observedAttributes():Array<String> => ['name']

  public function attributeChangedCallback(attr:String, old:String?, value:String?):Void {
    name = value ?? 'world'
    render()
  }

  public function connectedCallback():Void => render()

  private function render():Void {
    root.textContent = $'Hello, {name}!'
  }
}
`;

test("a class extending HTMLElement is a custom element", async () => {
  const result = compileProject([{ path: "Main.xn", text: main }], { main: "Main" });
  expect(errors(result)).toEqual([]);
  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  const window = new Window();
  try {
    const run = new Function("HTMLElement", "CSSStyleSheet", "customElements",
      `${js.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`);
    run(window.HTMLElement, window.CSSStyleSheet, window.customElements).define();
    expect(window.customElements.get("x-greeting")).toBeDefined();
    window.document.body.innerHTML = `<x-greeting name="Ada"></x-greeting>`;
    const el = window.document.body.firstElementChild!;
    expect(el.shadowRoot!.textContent).toBe("Hello, Ada!");
    el.setAttribute("name", "Grace");
    expect(el.shadowRoot!.textContent).toBe("Hello, Grace!");
    expect(el.shadowRoot!.adoptedStyleSheets.length).toBe(1);
  } finally {
    await window.happyDOM.close();
  }
});

test("HTMLElement can be extended but not created directly", () => {
  const text = `public class Main {
  public function Main() {
    var el = new HTMLElement()
    trace(el)
  }
}
`;
  expect(errors(compileProject([{ path: "Main.xn", text }], { main: "Main" }))).toEqual([
    "X0603 the constructor of `HTMLElement` is protected in `HTMLElement`",
  ]);
});

test("the TypeScript output of a custom element type-checks, also when its class is a `Class<T>` value", () => {
  const result = compileProject([{ path: "Main.xn", text: main }], { main: "Main", target: "ts" });
  expect(errors(result)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".custom-elements-ts"))).toEqual([]);
});

test("CustomElement registers a class from an otherwise unused module, including in bundles", async () => {
  const sources = [
    { path: "Main.xn", text: "public class Main { public function Main() {} }" },
    { path: "Greeting.xn", text: `
      [CustomElement('x-auto-greeting')]
      public class Greeting extends HTMLElement {
        public function connectedCallback():Void { textContent = 'ready' }
      }
    ` },
  ];
  const result = compileProject(sources, { main: "Main" });
  expect(errors(result)).toEqual([]);
  expect(result.outputs.find((o) => o.path === "xenon-main.js")!.text).toContain("import './Greeting.js';");
  const bundled = await bundleOutputs(result.outputs, import.meta.dir, false);
  const window = new Window();
  try {
    new Function("HTMLElement", "customElements", bundled[0]!.text)(window.HTMLElement, window.customElements);
    const element = window.document.createElement("x-auto-greeting");
    window.document.body.appendChild(element);
    expect(element.textContent).toBe("ready");
    const constructor = window.customElements.get("x-auto-greeting");
    expect(constructor).toBeDefined();
    expect(element instanceof constructor!).toBe(true);
    expect(() => new Function("HTMLElement", "customElements", bundled[0]!.text)(window.HTMLElement, window.customElements)).toThrow();
  } finally {
    await window.happyDOM.close();
  }
  const ts = compileProject(sources, { main: "Main", target: "ts" });
  expect(errors(ts)).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".custom-elements-ts"))).toEqual([]);
});

test("CustomElement requires a concrete HTMLElement subclass and a string name", () => {
  for (const [text, expected] of [
    ["[CustomElement('x-not-element')] public class Main {}", "X0834"],
    ["[CustomElement('x-abstract')] public abstract class Main extends HTMLElement {}", "X0834"],
    ["[CustomElement(42)] public class Main extends HTMLElement {}", "X0308"],
    ["[CustomElement()] public class Main extends HTMLElement {}", "X0601"],
    ["[CustomElement(...['x-spread'])] public class Main extends HTMLElement {}", "X0100"],
  ]) {
    expect(errors(compileProject([{ path: "Main.xn", text: text! }], { main: null })).some((error) => error.startsWith(expected!))).toBe(true);
  }
});

test("a user-defined CustomElement attribute remains metadata only", () => {
  const text = `
class CustomElement implements Attribute {
  public function CustomElement(name:String) {}
}
[CustomElement('x-local')]
public class Main { public function Main() {} }
`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(errors(result)).toEqual([]);
  expect(result.outputs.find((o) => o.path === "Main.js")!.text).not.toContain("customElements.define");
});

afterAll(() => rm(join(import.meta.dir, ".custom-elements-ts"), { recursive: true, force: true }));
