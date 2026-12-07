import { afterAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Window, type HTMLElement, type ShadowRoot } from "happy-dom";
import { compileProject } from "../src/compiler.ts";
import { bundleOutputs } from "../src/bundle.ts";
import { typeCheck } from "./tsemit.ts";

const source = `public class Main {
  public function Main() {}
  public static function define():Void {
    customElements.define('x-signal-counter', Counter)
  }
}

class Counter extends HTMLElement {
  private final count:Signal<Int> = new Signal<Int>(0)
  private var initialized:Bool = false

  public function connectedCallback():Void {
    if (initialized) return
    initialized = true
    replaceChildren(<div><span>{count.value}</span><input /><button onclick={increment}>Add</button></div>)
  }

  private function increment():Void { count.value++ }
}
`;

const stripModule = (code: string) =>
  code.replace(/^import \{ Signal as (\$\w+) \} from .*$/gm, "const $1 = Signal;")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "").replace(/\/\/# sourceMappingURL.*$/gm, "");

test("signals batch changes and support independent, disposable subscriptions", () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const signalJs = result.outputs.find((o) => o.path === "xenon/Signal.js")!.text;
  const jobs: (() => void)[] = [];
  const Signal = new Function("queueMicrotask", `${stripModule(signalJs)}; return Signal;`)((job: () => void) => jobs.push(job));
  const signal = new Signal(0);
  const seen: number[] = [];
  const listener = (value: number) => seen.push(value);
  const stop = signal.subscribe(listener);
  const stopDuplicate = signal.subscribe(listener);

  signal.value = 1;
  signal.value = 2;
  expect(signal.value).toBe(2);
  expect(jobs).toHaveLength(1);
  stop();
  stop();
  jobs.shift()!();
  expect(seen).toEqual([2]);
  signal.value = 2;
  expect(jobs).toHaveLength(0);
  signal.value = 3;
  stopDuplicate();
  jobs.shift()!();
  expect(seen).toEqual([2]);
});

test("signal listeners can unsubscribe and schedule another update during notification", () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const signalJs = result.outputs.find((o) => o.path === "xenon/Signal.js")!.text;
  const jobs: (() => void)[] = [];
  const Signal = new Function("queueMicrotask", `${stripModule(signalJs)}; return Signal;`)((job: () => void) => jobs.push(job));
  const signal = new Signal(0);
  const seen: string[] = [];
  signal.subscribe((value: number) => {
    seen.push(`first:${value}`);
    if (value === 1) {
      stop();
      signal.value = 2;
    }
  });
  const stop = signal.subscribe((value: number) => seen.push(`second:${value}`));
  signal.value = 1;
  jobs.shift()!();
  expect(seen).toEqual(["first:1"]);
  expect(jobs).toHaveLength(1);
  jobs.shift()!();
  expect(seen).toEqual(["first:1", "first:2"]);
});

test("nested signal tracking restores the previous observer, including on failure", () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const signalJs = result.outputs.find((o) => o.path === "xenon/Signal.js")!.text;
  const Signal = new Function(`${stripModule(signalJs)}; return Signal;`)();
  const first = new Signal(1);
  const second = new Signal(2);
  const outer: unknown[] = [];
  const inner: unknown[] = [];
  Signal.track(() => {
    first.value;
    expect(() => Signal.track(() => {
      second.value;
      throw new Error("failed read");
    }, (signal: unknown) => inner.push(signal))).toThrow("failed read");
    first.value;
  }, (signal: unknown) => outer.push(signal));
  second.value;
  expect(outer).toEqual([first, first]);
  expect(inner).toEqual([second]);
});

test("targeted signal binding preserves DOM and cleans up on disconnect", async () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const output = (path: string) => stripModule(result.outputs.find((o) => o.path === path)!.text);
  const window = new Window();
  try {
    const Main = new Function("HTMLElement", "Node", "document", "customElements",
      `${output("xenon/Prelude.js")}\n${output("xenon/Signal.js")}\n${output("Main.js")}\nreturn Main;`,
    )(window.HTMLElement, window.Node, window.document, window.customElements);
    Main.define();
    const element = window.document.createElement("x-signal-counter");
    expect(element.childNodes.length).toBe(0);
    window.document.body.append(element);
    const span = element.querySelector("span")!;
    const input = element.querySelector("input")!;
    const button = element.querySelector("button")!;
    input.value = "preserved";
    input.focus();
    button.click();
    button.click();
    expect(span.textContent).toBe("0");
    await Promise.resolve();
    await Promise.resolve();
    expect(span.textContent).toBe("2");
    expect(element.querySelector("input")).toBe(input);
    expect(input.value).toBe("preserved");
    expect(window.document.activeElement).toBe(input);
    button.click();
    element.remove();
    await Promise.resolve();
    await Promise.resolve();
    expect(span.textContent).toBe("2");
    window.document.body.append(element);
    expect(span.textContent).toBe("3");
    expect(element.querySelector("span")).toBe(span);
    button.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(span.textContent).toBe("4");
  } finally {
    await window.happyDOM.close();
  }
});

test("bindings track changing dependencies and follow removed and reinserted nodes", async () => {
  const text = `public class Main {
  public function Main() {}
  public static function define():Void { customElements.define('x-tracked', Tracked) }
}
class Tracked extends HTMLElement {
  public final a:Signal<Int> = new Signal<Int>(1)
  public final b:Signal<Int> = new Signal<Int>(2)
  public final selectA:Signal<Bool> = new Signal<Bool>(true)
  public var reads:Int = 0
  private var initialized:Bool = false
  public function selected():Int {
    reads++
    return selectA.value ? a.value : b.value
  }
  public get current():Int => selected()
  public function makeNode():HTMLElement {
    var value = a.value
    return <b>{value}</b>
  }
  public function connectedCallback():Void {
    if (initialized) return
    initialized = true
    replaceChildren(<div><span>{current}</span><p>{a.value + b.value}</p><input value={a.value} />{makeNode()}</div>)
  }
}`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const output = (path: string) => stripModule(result.outputs.find((o) => o.path === path)!.text);
  const window = new Window();
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  try {
    const Main = new Function("HTMLElement", "Node", "document", "customElements",
      `${output("xenon/Prelude.js")}\n${output("xenon/Signal.js")}\n${output("Main.js")}\nreturn Main;`,
    )(window.HTMLElement, window.Node, window.document, window.customElements);
    Main.define();
    const el = window.document.createElement("x-tracked") as HTMLElement & {
      a: { value: number }; b: { value: number }; selectA: { value: boolean }; reads: number;
    };
    window.document.body.append(el);
    const span = el.querySelector("span")!;
    const input = el.querySelector("input")!;
    expect(span.textContent).toBe("1");
    expect(el.reads).toBe(1);
    el.a.value = 4;
    el.b.value = 9;
    await tick();
    expect(span.textContent).toBe("4");
    expect(el.querySelector("p")!.textContent).toBe("13");
    expect(el.reads).toBe(2);
    expect(input.getAttribute("value")).toBe("1");
    expect(el.querySelector("b")!.textContent).toBe("1");
    el.selectA.value = false;
    await tick();
    expect(span.textContent).toBe("9");
    const reads = el.reads;
    el.a.value = 5;
    await tick();
    expect(el.reads).toBe(reads);
    span.remove();
    await tick();
    el.b.value = 10;
    await tick();
    expect(span.textContent).toBe("9");
    el.querySelector("div")!.append(span);
    await tick();
    expect(span.textContent).toBe("10");
    el.b.value = 11;
    await tick();
    expect(span.textContent).toBe("11");
  } finally {
    await window.happyDOM.close();
  }
});

test("inherited bindings work in closed shadow roots across connection changes", async () => {
  const text = `public class Main {
  public function Main() {}
  public static function define():Void { customElements.define('x-inherited-signal', Child) }
}
class Parent extends HTMLElement {
  public final n:Signal<Int> = new Signal<Int>(1)
  private final root:ShadowRoot
  public function Parent() {
    super()
    root = attachShadow({ mode: 'closed' })
  }
  public function render():Void { root.replaceChildren(<span>{n.value}</span>) }
  public function getRoot():ShadowRoot => root
}
class Child extends Parent {
  public function connectedCallback():Void {}
}`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const output = (path: string) => stripModule(result.outputs.find((o) => o.path === path)!.text);
  const window = new Window();
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  try {
    const Main = new Function("HTMLElement", "Node", "document", "customElements",
      `${output("xenon/Prelude.js")}\n${output("xenon/Signal.js")}\n${output("Main.js")}\nreturn Main;`,
    )(window.HTMLElement, window.Node, window.document, window.customElements);
    Main.define();
    const el = window.document.createElement("x-inherited-signal") as HTMLElement & {
      n: { value: number }; render(): void; getRoot(): ShadowRoot;
    };
    el.render();
    const root = el.getRoot();
    const span = root.querySelector("span")!;
    el.n.value = 4;
    await tick();
    expect(span.textContent).toBe("1");
    window.document.body.append(el);
    expect(span.textContent).toBe("4");
    span.remove();
    await tick();
    el.n.value = 5;
    await tick();
    expect(span.textContent).toBe("4");
    root.append(span);
    await tick();
    expect(span.textContent).toBe("5");
    el.remove();
    el.n.value = 6;
    await tick();
    expect(span.textContent).toBe("5");
    window.document.body.append(el);
    expect(span.textContent).toBe("6");
  } finally {
    await window.happyDOM.close();
  }
});

test("signal bindings produce valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".signal-ts"))).toEqual([]);
});

test("binding imports do not shadow user-defined names", () => {
  const text = `public class Main { public function Main() {} }
class Custom extends HTMLElement {
  public function render():HTMLElement {
    var $Signal = 1
    var $bind = 2
    var $component = 3
    return <span>{$Signal + $bind + $component}</span>
  }
}`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".signal-alias-ts"))).toEqual([]);
});

test("bundles omit unused or unnecessary signal bindings and preserve reactive components", async () => {
  const out = join(import.meta.dir, ".signal-bundle");
  await mkdir(out, { recursive: true });
  const bundled = async (text: string) => {
    const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
    expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
    return (await bundleOutputs(result.outputs, out, false))[0]!.text;
  };
  const unused = await bundled(`public class Main { public function Main() {} }
class Counter extends HTMLElement {
  private var count:Signal<Int> = new Signal<Int>(0)
  public function render():HTMLElement => <span>{count.value}</span>
}`);
  const constant = await bundled(`public class Main {
  public function Main() { customElements.define('x-constant', Constant) }
}
class Constant extends HTMLElement {
  public function connectedCallback():Void {
    var title = 'hello'
    replaceChildren(<div><span>{1 + 2}</span><span>{title}</span></div>)
  }
}`);
  const plainFields = await bundled(`public class Main {
  public function Main() { customElements.define('x-plain', Plain) }
}
class Plain extends HTMLElement {
  private var count:Int = 0
  public function connectedCallback():Void { replaceChildren(<div><span>{count}</span><b>{this.count}</b></div>) }
}`);
  for (const code of [unused, constant, plainFields]) {
    for (const name of ["class Signal", "$bind", "$component", "$bindingOwners", "$bindingNodes"]) {
      expect(code).not.toContain(name);
    }
  }

  const signalOnly = await bundled(`public class Main {
  public function Main() {
    var value = new Signal<Int>(0)
    trace(value.value)
  }
}`);
  expect(signalOnly).toContain("class Signal");
  expect(signalOnly).not.toContain("$bind");
  expect(signalOnly).not.toContain("$component");

  const reactive = await bundled(`public class Main {
  public function Main() { customElements.define('x-bundled-counter', Counter) }
}
class Counter extends HTMLElement {
  public final count:Signal<Int> = new Signal<Int>(0)
  public function current():Int => count.value
  public function connectedCallback():Void { replaceChildren(<span>{current()}</span>) }
}`);
  expect(reactive).toContain("class Signal");
  expect(reactive).toContain("function $bind");
  const window = new Window();
  try {
    new Function("HTMLElement", "Node", "document", "customElements", reactive)(
      window.HTMLElement, window.Node, window.document, window.customElements,
    );
    const element = window.document.createElement("x-bundled-counter") as HTMLElement & { count: { value: number } };
    window.document.body.append(element);
    const span = element.querySelector("span")!;
    element.count.value = 7;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(element.querySelector("span")).toBe(span);
    expect(span.textContent).toBe("7");
  } finally {
    await window.happyDOM.close();
  }
});

test("unused components with static side effects retain their lifecycle setup", async () => {
  const text = `public class Main { public function Main() {} }
class Counter extends HTMLElement {
  public static var saved:Class<Counter> = Counter
  static { (globalThis as *).savedCounter = Counter }
  public var count:Signal<Int> = new Signal<Int>(0)
  public function connectedCallback():Void { replaceChildren(<span>{count.value}</span>) }
}`;
  const result = compileProject([{ path: "Main.xn", text }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  const out = join(import.meta.dir, ".signal-bundle");
  await mkdir(out, { recursive: true });
  const code = (await bundleOutputs(result.outputs, out, false))[0]!.text;
  const window = new Window();
  const globals: { savedCounter?: typeof HTMLElement } = {};
  try {
    new Function("HTMLElement", "Node", "document", "customElements", "globalThis", code)(
      window.HTMLElement, window.Node, window.document, window.customElements, globals,
    );
    expect(globals.savedCounter).toBeDefined();
    window.customElements.define("x-static-counter", globals.savedCounter!);
    const element = window.document.createElement("x-static-counter") as HTMLElement & { count: { value: number } };
    window.document.body.append(element);
    element.count.value = 3;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(element.textContent).toBe("3");
  } finally {
    await window.happyDOM.close();
  }
});

afterAll(() => Promise.all([
  rm(join(import.meta.dir, ".signal-ts"), { recursive: true, force: true }),
  rm(join(import.meta.dir, ".signal-alias-ts"), { recursive: true, force: true }),
  rm(join(import.meta.dir, ".signal-bundle"), { recursive: true, force: true }),
]));
