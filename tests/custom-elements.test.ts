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

test("CustomElement retains reactive classes in application bundles and registers library imports", async () => {
  const sources = [
    { path: "Main.xn", text: "public class Main { public function Main() {} }" },
    { path: "Counter.xn", text: `
      [CustomElement('x-auto-counter')]
      public class Counter extends HTMLElement {
        public final count:Signal<Int> = new Signal<Int>(0)
        public function connectedCallback():Void { replaceChildren(<span>{count.value}</span>) }
      }
    ` },
  ];
  for (const main of ["Main", null]) {
    const result = compileProject(sources, { main });
    expect(errors(result)).toEqual([]);
    if (main === null) {
      expect(result.outputs.some((o) => o.path === "xenon-main.js")).toBe(false);
      result.outputs.push({ path: "xenon-main.js", text: "import './Counter.js';" });
    }
    const bundled = await bundleOutputs(result.outputs, import.meta.dir, false);
    const window = new Window();
    try {
      new Function("HTMLElement", "Node", "document", "customElements", bundled[0]!.text)(
        window.HTMLElement, window.Node, window.document, window.customElements,
      );
      const element = window.document.createElement("x-auto-counter") as HTMLElement & { count: { value: number } };
      window.document.body.append(element);
      expect(element.textContent).toBe("0");
      element.count.value = 7;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(element.textContent).toBe("7");
    } finally {
      await window.happyDOM.close();
    }
  }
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

test("class attributes run in order after the module's classes are defined, including in bundles", async () => {
  const sources = [
    { path: "Main.xn", text: "public class Main { public function Main() {} }" },
    { path: "Base.xn", text: "public class Base {}" },
    { path: "Widget.xn", text: `
      [Mark('before')]
      class Early extends Base {}
      [Mark('first', suffix = '!'), Mark('second')]
      public class Widget extends Base {}

      class BaseMark implements ClassAttribute<Base> {
        protected final value:String
        public function BaseMark(value:String) { this.value = value }
        public function applyToClass(type:Class<Base>):Void {}
      }
      [Usage(AttributeTarget.Class, multiple = true)]
      class Mark extends BaseMark {
        public var suffix:String = ''
        public function Mark(value:String) { super(value) }
        public override function applyToClass(type:Class<Base>):Void {
          trace(value + suffix)
        }
      }
    ` },
  ];
  const result = compileProject(sources, { main: "Main" });
  expect(errors(result)).toEqual([]);
  expect(result.outputs.find((o) => o.path === "xenon-main.js")!.text).toContain("import './Widget.js';");
  const bundled = await bundleOutputs(result.outputs, import.meta.dir, false);
  const messages: string[] = [];
  new Function("console", bundled[0]!.text)({ log: (message: string) => messages.push(message) });
  expect(messages).toEqual(["before", "first!", "second"]);
  const ts = compileProject(sources, { main: "Main", target: "ts" });
  expect(errors(ts)).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".custom-elements-ts"))).toEqual([]);
});

test("class attributes enforce their inherited target type and only apply to concrete classes", () => {
  const attr = `
class Base {}
class Marker implements ClassAttribute<Base> {
  public function applyToClass(type:Class<Base>):Void {}
}
`;
  for (const target of [
    "[Marker] public class Main {}",
    "[Marker] public abstract class Main extends Base {}",
    "[Marker] public interface Main {}",
    "[Marker] public enum Main { One }",
    "public class Main { [Marker] public var value:String = '' }",
  ]) {
    expect(errors(compileProject([{ path: "Main.xn", text: attr + target }], { main: null }))
      .some((error) => error.startsWith("X0834"))).toBe(true);
  }
});

test("class attribute target checking preserves generic type arguments", () => {
  const marker = `
class Marker implements ClassAttribute<Box<String>> {
  public function applyToClass(type:Class<Box<String>>):Void {}
}
`;
  for (const [argument, valid] of [["String", true], ["Int", false]] as const) {
    const result = compileProject([
      { path: "Box.xn", text: "public class Box<T> {}" },
      { path: "Main.xn", text: `[Marker] public class Main extends Box<${argument}> {} ${marker}` },
    ], { main: null });
    expect(errors(result).some((error) => error.startsWith("X0834"))).toBe(!valid);
  }
});

test("class hooks have their own instance and metadata remains lazy", async () => {
  const text = `
[Marker]
public class Main {
  public function Main() {
    trace('main')
    var marker = Attributes.first(Main, Marker)
    if (marker != null) trace(marker.value)
  }
}
class Marker implements ClassAttribute<*> {
  public var value:String = 'metadata'
  public function Marker() { trace('create') }
  public function applyToClass(type:Class<*>):Void {
    value = 'hook'
    trace(value)
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(errors(result)).toEqual([]);
  const bundled = await bundleOutputs(result.outputs, import.meta.dir, false);
  const messages: string[] = [];
  new Function("console", bundled[0]!.text)({ log: (message: string) => messages.push(message) });
  expect(messages).toEqual(["create", "hook", "main", "create", "metadata"]);
});

afterAll(() => rm(join(import.meta.dir, ".custom-elements-ts"), { recursive: true, force: true }));
