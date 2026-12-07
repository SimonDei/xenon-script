import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Window } from "happy-dom";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const source = `public class Main {
  public function Main() {}
  public static function define():Void {
    customElements.define('x-signal-counter', Counter)
  }
}

class Counter extends HTMLElement {
  private final count:Signal<Int> = new Signal<Int>(0)
  private var text:Text? = null
  private var stop:(() -> Void)? = null

  public function connectedCallback():Void {
    if (text == null) {
      var node = document.createTextNode('')
      text = node
      replaceChildren(<div><span>{node}</span><input /><button onclick={increment}>Add</button></div>)
    }
    if (var node = text) {
      node.data = $'{count.value}'
      stop = count.subscribe((value) => { node.data = $'{value}' })
    }
  }

  public function disconnectedCallback():Void {
    if (var unsubscribe = stop) unsubscribe()
    stop = null
  }

  private function increment():Void { count.value++ }
}
`;

const stripModule = (code: string) =>
  code.replace(/^import .*$/gm, "").replace(/^export /gm, "").replace(/\/\/# sourceMappingURL.*$/gm, "");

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
    expect(span.textContent).toBe("2");
    expect(element.querySelector("input")).toBe(input);
    expect(input.value).toBe("preserved");
    expect(window.document.activeElement).toBe(input);
    button.click();
    element.remove();
    await Promise.resolve();
    expect(span.textContent).toBe("2");
    window.document.body.append(element);
    expect(span.textContent).toBe("3");
    expect(element.querySelector("span")).toBe(span);
    button.click();
    await Promise.resolve();
    expect(span.textContent).toBe("4");
  } finally {
    await window.happyDOM.close();
  }
});

test("signal bindings produce valid TypeScript", () => {
  const result = compileProject([{ path: "Main.xn", text: source }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error")).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".signal-ts"))).toEqual([]);
});

afterAll(() => rm(join(import.meta.dir, ".signal-ts"), { recursive: true, force: true }));
