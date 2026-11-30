/** The browser's DOM (src/prelude/std/dom): typed use, compiled code running against happy-dom, and own classes named like DOM ones. */
import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { compileProject } from "../src/compiler.ts";

const main = `public class Main {
  public function Main() {}

  /** Paragraphs of a Word document without a page break, as in a letter template. */
  public static function keep(root:Element):Array<String> {
    var kept:Array<String> = []
    for (var p:Element of root.getElementsByTagName('w:p')) {
      var breaks:Array<Element> = Array.from(p.getElementsByTagName('w:br'))
      if (breaks.some((br:Element):Boolean => br.getAttribute('w:type') == 'page')) continue
      var text:String = p.textContent ?? ''
      kept.push($'{p.localName}:{text}:{p.parentElement?.tagName ?? '-'}:{p.childNodes.length}')
    }
    return kept
  }

  public static function isElement(n:Node):Boolean => n.nodeType == Node.ELEMENT_NODE
}
`;

test("DOM code type-checks and runs against a DOM", async () => {
  const result = compileProject([{ path: "Main.xn", text: main }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("n.nodeType === 1"); // `Node.ELEMENT_NODE` is pasted

  const window = new Window();
  try {
    const xml = new window.DOMParser().parseFromString(
      `<w:body xmlns:w="urn:w"><w:p>Hello</w:p><w:p>skip<w:br w:type="page"/></w:p><w:p>Bye<w:br/></w:p></w:body>`, "application/xml");
    // The compiled class, with the DOM's classes as globals (as in a browser).
    const run = new Function("Node", "Element", `${js.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`);
    const Main = run(window.Node, window.Element);
    expect(Main.keep(xml.documentElement)).toEqual(["p:Hello:w:body:1", "p:Bye:w:body:2"]);
    expect(Main.isElement(xml.documentElement)).toBe(true);
  } finally {
    await window.happyDOM.close();
  }
});

test("an empty array can be a DOM fallback through Iterable", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public function Main() {}
  public static function children(parent:Node?):Array<Node> {
    return Array.from(parent?.childNodes ?? ([] : Iterable<Node>))
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("Element.attributes is an iterable collection of Attr values", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public function Main() {}
  public static function attributes(element:Element):Array<String> {
    return [...element.attributes].map(attr => $'{attr.name}={attr.value}')
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("Element.style is dynamic for CSS property assignment", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function style(element:Element):Void {
    Object.assign(element.style, { position: 'absolute', width: '10pt' })
    element.style.display = 'none'
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("HTMLElement.style exposes CSSStyleProperties and CSSStyleDeclaration methods", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function style(element:HTMLElement):Void {
    var styles:CSSStyleProperties = element.style
    styles.display = 'none'
    styles.backgroundColor = 'red'
    styles.setProperty('margin-top', '1rem', 'important')
    trace(styles.getPropertyValue('border-top'), styles.cssText, styles.item(0), styles.length)
    element.style.cssText = 'position: absolute'
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("getComputedStyle returns CSSStyleProperties", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function margin(element:Element):String {
    return getComputedStyle(element, null).marginTop
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("HTMLElement exposes MDN properties and interaction methods", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function use(doc:Document):Void {
    var element:HTMLElement = doc.createElement('div')
    element.accessKey = 'x'
    element.autocapitalize = 'words'
    element.autofocus = true
    element.contentEditable = 'true'
    element.dataset.previewId = 'frame'
    element.dir = 'ltr'
    element.hidden = 'until-found'
    element.inert = true
    element.innerText = 'preview'
    element.popover = 'manual'
    element.tabIndex = 0
    element.focus({ preventScroll: true })
    element.showPopover({ source: element })
    trace(element.offsetParent, element.togglePopover(false))
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("document is typed and creates a TreeWalker", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function walk(root:Node):Node? {
    var walker:TreeWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, node => node.nodeValue != '' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
    var next:Node? = walker.nextNode()
    if (next != null) walker.currentNode = next
    return walker.parentNode()
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("Text inherits CharacterData text mutation", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function change(document:Document):String {
    var text:Text = document.createTextNode('hello')
    var data:CharacterData = text
    data.replaceData(0, 5, 'world')
    data.appendData('!')
    return data.substringData(0, data.length)
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("a stable value keeps a guard's narrowing inside a callback", () => {
  const safe = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function has(data:Object?, key:String):Boolean {
    if (data == null || typeof data != 'object') return false
    return [key].some(item => item in data)
  }
}
` }], { main: "Main", nullSafety: true });
  expect(safe.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual([]);

  const changedLater = compileProject([{ path: "Main.xn", text: `public class Main {
  public static function has(data:Object?, key:String):Boolean {
    if (data == null) return false
    var read:() -> Boolean = () => key in data
    data = null
    return read()
  }
}
` }], { main: "Main", nullSafety: true });
  expect(changedLater.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0398"]);
});

test("a matching optional member narrows its receiver", () => {
  const result = compileProject([{ path: "Main.xn", text: `typedef Frame = { key:String, count:int }
public class Main {
  public static function increment(current:Frame?, key:String):Frame? {
    if (current?.key == key) {
      current.count++
    }
    return current
  }
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
});

test("Element.textContent is non-null and writable; Document.textContent stays nullable", () => {
  const result = compileProject([{
    path: "Main.xn",
    text: `public class Main {
  public function Main() {}
  public static function text(element:Element):int {
    element.textContent = ''
    return element.textContent.length
  }
  public static function documentText(document:Document):int => document.textContent.length
}
`,
  }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0398"]);
});

test("a DOM result that may be missing is T? with null safety; the DOM's names are free for own classes", () => {
  const nullSafe = compileProject([{ path: "Main.xn", text: `public class Main {
  public function Main() {}
  public static function type(e:Element):int => e.getAttribute('w:type').length
}
` }], { main: "Main", nullSafety: true });
  expect(nullSafe.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["X0398"]);

  // A program's own `Element` and `Node` shadow the DOM's (unlike `Map` or `Exception`, which are reserved).
  const own = compileProject([
    { path: "Main.xn", text: "public class Main {\n  public function Main() { trace(new Element('a').name, Node.count) }\n}\n" },
    { path: "Element.xn", text: "public class Element {\n  public var name:String\n  public function Element(name:String) { this.name = name }\n}\n" },
    { path: "Node.xn", text: "public class Node {\n  public static var count:int = 0\n}\n" },
  ], { main: "Main" });
  expect(own.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
});

test("EventTarget: Node extends it; own classes can extend it; listeners get an Event", async () => {
  const sources = [
    { path: "Main.xn", text: `public class Main {
  public function Main() {
    var store:Store = new Store()
    var seen:Array<String> = []
    store.addEventListener('saved', (e:Event):Void => { seen.push(e.type + ':' + (e.target == store)) })
    store.addEventListener('saved', (e:Event):Void => { seen.push('once') }, { once: true })
    store.addEventListener('delete', (e:Event):Void => { e.preventDefault() })
    store.save()
    store.save()
    trace(seen.join(','), store.dispatchEvent(new Event('delete', { cancelable: true })))
  }

  /** Listens on a DOM node: \`Node\` is an \`EventTarget\`. */
  public static function count(node:Node, type:String):Array<int> {
    var n:Array<int> = [0]
    node.addEventListener(type, (e:Event):Void => { n[0] = n[0] + e.eventPhase })
    return n
  }
}
` },
    { path: "Store.xn", text: `public class Store extends EventTarget {
  public function Store() { super() }
  public function save():void { dispatchEvent(new Event('saved')) }
}
` },
  ];
  const result = compileProject(sources, { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  // Run in Bun, which has EventTarget and Event.
  const { mkdir, rm } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const out = join(import.meta.dir, ".events-out");
  await rm(out, { recursive: true, force: true });
  try {
    for (const o of result.outputs) {
      await mkdir(dirname(join(out, o.path)), { recursive: true });
      await Bun.write(join(out, o.path), o.text);
    }
    await Bun.write(join(out, "run.mjs"), "import { Main } from './Main.js';\nnew Main();\n");
    const proc = Bun.spawn(["bun", join(out, "run.mjs")], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(stderr).toBe("");
    expect(stdout).toBe("saved:true,once,saved:true false\n");
    // A DOM node in happy-dom: the listener runs at the target (phase 2). The compiled module is
    // imported with its imports (the prelude's runtime helpers, such as checked indexing).
    const window = new Window();
    try {
      const { Main } = await import(join(out, "Main.js"));
      const el = window.document.createElement("div");
      const n = Main.count(el, "ping");
      el.dispatchEvent(new window.Event("ping"));
      expect(n).toEqual([2]);
    } finally {
      await window.happyDOM.close();
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("DOM code's TypeScript output type-checks (TypeScript's DOM library)", async () => {
  const { typeCheck } = await import("./tsemit.ts");
  const { join } = await import("node:path");
  const code = `public class Main {
  public function Main() {}
  public static function texts(root:Element):Array<String> {
    var out:Array<String> = []
    for (var p:Element of root.getElementsByTagName('w:p')) out.push(p.textContent ?? '')
    var all:NodeList<Element> = root.querySelectorAll('w\\\\:br')
    for (var br:Element of all) out.push(br.getAttribute('w:type') ?? '')
    var first:Node? = root.firstChild
    if (first != null && first.nodeType == Node.TEXT_NODE) out.push(first.nodeValue ?? '')
    root.addEventListener('click', (e:Event):Void => e.preventDefault())
    return out
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".dom-ts"))).toEqual([]);
});

test("DOMParser and Document: parse Word XML, change it, read it back (and the TypeScript output checks)", async () => {
  const code = `public class Main {
  public function Main() {}
  private static constexpr final W:String = 'urn:w'

  /** The paragraphs' text, after appending one more paragraph. */
  public static function paragraphs(xml:String):Array<String> {
    var doc:Document = new DOMParser().parseFromString(xml, 'application/xml')
    if (doc.getElementsByTagName('parsererror').length > 0) return ['invalid']
    var body:Element? = doc.documentElement?.firstElementChild
    if (body == null) return []
    var p:Element = doc.createElementNS(W, 'w:p')
    p.append(doc.createTextNode('added'))
    body.append(p)
    // (\`getElementsByTagNameNS(W, 'p')\` would do too in a browser; happy-dom doesn't find namespaced elements that way.)
    return Array.from(doc.getElementsByTagName('w:p'), (e:Element, i:int):String => $'{i}:{e.textContent ?? ''}:{e.ownerDocument == doc}')
  }
}
`;
  const xml = `<w:document xmlns:w="urn:w"><w:body><w:p>Hello</w:p><w:p>World</w:p></w:body></w:document>`;
  const js = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(js.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const source = js.outputs.find((o) => o.path === "Main.js")!.text;
  const window = new Window();
  try {
    const Main = new Function("DOMParser", `${source.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)(window.DOMParser);
    expect(Main.paragraphs(xml)).toEqual(["0:Hello:true", "1:World:true", "2:added:true"]);
    expect(Main.paragraphs("<w:document")).toEqual(["invalid"]);
  } finally {
    await window.happyDOM.close();
  }
  const { typeCheck } = await import("./tsemit.ts");
  const { join } = await import("node:path");
  const ts = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".dom-ts"))).toEqual([]);
});

test("XMLSerializer: a parsed and changed document back to XML text (and the TypeScript output checks)", async () => {
  const code = `public class Main {
  public function Main() {}

  /** Removes the placeholder from every text run and serializes the document again. */
  public static function clean(xml:String, placeholder:String):String {
    var doc:Document = new DOMParser().parseFromString(xml, 'application/xml')
    for (var t:Element of doc.getElementsByTagName('w:t')) {
      var text:String = t.textContent ?? ''
      if (text.includes(placeholder)) t.textContent = text.replaceAll(placeholder, '')
    }
    return new XMLSerializer().serializeToString(doc)
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const source = result.outputs.find((o) => o.path === "Main.js")!.text;
  const window = new Window();
  try {
    const Main = new Function("DOMParser", "XMLSerializer", `${source.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)(window.DOMParser, window.XMLSerializer);
    const xml = `<w:document xmlns:w="urn:w"><w:p><w:t>Dear ~</w:t></w:p></w:document>`;
    expect(Main.clean(xml, "~")).toBe(`<w:document xmlns:w="urn:w"><w:p><w:t>Dear </w:t></w:p></w:document>`);
  } finally {
    await window.happyDOM.close();
  }
  const { typeCheck } = await import("./tsemit.ts");
  const { join } = await import("node:path");
  const ts = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".dom-ts"))).toEqual([]);
});

const inputCode = `public class Main {
  public function Main() {}

  /** A listener for one element: \`Event<HTMLInputElement>\` types the target. */
  public static function watch(input:HTMLInputElement, log:Array<String>):Void {
    input.addEventListener('input', (e:Event<HTMLInputElement>):Void => {
      var field:HTMLInputElement? = e.target
      if (field != null) log.push($'{field.type}:{field.value}:{field.checked}:{e.currentTarget == field}')
    })
  }

  /** An untyped listener: a plain \`Event\` (its \`target\` is an \`EventTarget?\`). */
  public static function plain(el:Element, log:Array<String>):Void {
    el.addEventListener('click', (e:Event):Void => { var t:EventTarget? = e.target; log.push(e.type + ':' + (t != null)) })
    el.addEventListener('click', e => log.push('untyped:' + e.type))
  }

  public static function fill(input:HTMLInputElement, text:String):Int {
    input.value = text
    input.disabled = false
    input.maxLength = 10
    input.setSelectionRange(1, 3)
    return (input.selectionStart ?? -1) * 10 + (input.selectionEnd ?? -1)
  }

  public static function count(input:HTMLInputElement):Int {
    var files:FileList? = input.files
    if (files == null) return -1
    var n:Int = 0
    for (var f:File of files) n += f.name.length
    return n + Array.from(files).length * 100
  }
}
`;

test("HTMLInputElement and Event<T>: typed targets, runs against a DOM (and the TypeScript output checks)", async () => {
  const result = compileProject([{ path: "Main.xn", text: inputCode }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const source = result.outputs.find((o) => o.path === "Main.js")!.text;
  const window = new Window();
  try {
    const Main = new Function(`${source.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)();
    const input = window.document.createElement("input");
    const log: string[] = [];
    Main.watch(input, log);
    Main.plain(input, log);
    input.value = "hello";
    input.dispatchEvent(new window.Event("input"));
    input.dispatchEvent(new window.Event("click"));
    expect(log).toEqual(["text:hello:false:true", "click:true", "untyped:click"]);
    expect(Main.fill(input, "abcdef")).toBe(13);
    expect(input.value).toBe("abcdef");
    expect(Main.count(input)).toBe(input.files == null ? -1 : 0); // a text input has no file list (happy-dom: an empty one)
    const file = window.document.createElement("input");
    file.type = "file";
    expect(Main.count(file)).toBe(0);
  } finally {
    await window.happyDOM.close();
  }
  const { typeCheck } = await import("./tsemit.ts");
  const { join } = await import("node:path");
  const ts = compileProject([{ path: "Main.xn", text: inputCode }], { main: "Main", target: "ts" });
  expect(ts.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".dom-ts"))).toEqual([]);
});

test("HTMLTemplateElement and DocumentFragment: clone a template's content into the page (and the TypeScript output checks)", async () => {
  const code = `public class Main {
  public function Main() {}

  /** One \`<li>\` per name, cloned from the \`<template>\` and inserted through one fragment. */
  public static function fill(doc:Document, names:Array<String>):Int {
    var template:HTMLTemplateElement? = doc.querySelector('#row') as HTMLTemplateElement
    var list:Element? = doc.querySelector('ul')
    if (template == null || list == null) return -1
    var rows:DocumentFragment = doc.createDocumentFragment()
    for (var name:String of names) {
      var row:DocumentFragment? = template.content.cloneNode(true) as DocumentFragment
      if (row == null) continue
      var label:Element? = row.querySelector('.name')
      if (label != null) label.textContent = name
      rows.append(row)
    }
    var empty:DocumentFragment = new DocumentFragment()
    list.append(rows, empty)
    return rows.childElementCount + template.content.childElementCount * 10 + (template.content.firstElementChild?.tagName?.length ?? 0) * 100
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const source = result.outputs.find((o) => o.path === "Main.js")!.text;
  const window = new Window();
  try {
    const Main = new Function("HTMLTemplateElement", "DocumentFragment", `${source.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)(window.HTMLTemplateElement, window.DocumentFragment);
    window.document.body.innerHTML = `<template id="row"><li><span class="name"></span></li></template><ul></ul>`;
    // The fragment is empty after appending; the template keeps its one `<li>`.
    expect(Main.fill(window.document, ["Ann", "Bob"])).toBe(0 + 10 + 200);
    expect([...window.document.querySelectorAll("ul li .name")].map((e) => e.textContent)).toEqual(["Ann", "Bob"]);
  } finally {
    await window.happyDOM.close();
  }
  const { typeCheck } = await import("./tsemit.ts");
  const { join } = await import("node:path");
  const ts = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".dom-ts"))).toEqual([]);
});

test("native properties: fields to read and write, `final` ones read-only, a setter taking another type than its getter gives", () => {
  const code = `public class Main {
  public function Main() {}
  public static function f(el:HTMLElement, e:Element, input:HTMLInputElement, s:Set<Int>):Void {
    el.style = 'color: red'
    el.style.color = 'blue'
    var st:CSSStyleProperties = el.style
    e.textContent = null
    var t:String = e.textContent
    input.value = 'x'
    el.style = 5
    s.size = 1
    input.validationMessage = 'no'
    trace(st, t)
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`)).toEqual([
    "X0308 mismatched types",
    "X0504 `size` is read-only",
    "X0504 `validationMessage` is read-only",
  ]);
});

test("HTMLSelectElement and HTMLOptionElement: read and change the selection (and the TypeScript output checks)", async () => {
  const code = `public class Main {
  public function Main() {}

  public static function mode(doc:Document):String {
    var select:HTMLSelectElement? = doc.querySelector('#mode') as HTMLSelectElement
    if (select == null) return '-'
    var before:String = $'{select.value}:{select.selectedIndex}:{select.length}:{select.type}'
    select.value = 'Smtp'
    var chosen:HTMLOptionElement? = select.item(select.selectedIndex)
    var after:String = $'{select.value}:{chosen?.text ?? '-'}:{chosen?.selected ?? false}'
    // (Read before adding and removing: happy-dom loses the selection when the options change.)
    var extra:HTMLOptionElement? = doc.createElement('option') as HTMLOptionElement
    if (extra != null) {
      extra.value = 'Test'
      extra.text = 'Testadresse'
      select.add(extra)
    }
    var names:Array<String> = []
    for (var o:Element of select.options) names.push(o.textContent)
    select.remove(0)
    return $'{before}|{after}|{names.join(',')}|{select.length}'
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: code }], { main: "Main" });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  const source = result.outputs.find((o) => o.path === "Main.js")!.text;
  const window = new Window();
  try {
    const Main = new Function("HTMLSelectElement", "HTMLOptionElement", `${source.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)(window.HTMLSelectElement, window.HTMLOptionElement);
    window.document.body.innerHTML = `<select id="mode"><option value="Pickup">Ablage</option><option value="Smtp">SMTP</option></select>`;
    expect(Main.mode(window.document)).toBe("Pickup:0:2:select-one|Smtp:SMTP:true|Ablage,SMTP,Testadresse|2");
  } finally {
    await window.happyDOM.close();
  }
  const { typeCheck } = await import("./tsemit.ts");
  const { join } = await import("node:path");
  const ts = compileProject([{ path: "Main.xn", text: code }], { main: "Main", target: "ts" });
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".dom-ts"))).toEqual([]);
});

test("indexing a DOM list (operator[]): typed like item(i), const through a const view, plain JS indexing", async () => {
  const ok = compileProject([{ path: "Main.xn", text: `public class Main {
  public function Main() {}
  public static function first(e:const Event<HTMLInputElement>):const File? => e.target?.files?.[0]
  public static function second(root:Element):String {
    var kids:HTMLCollection = root.children
    var nodes:NodeList<Node> = root.childNodes
    var el:Element? = kids[1]
    var n:Node? = nodes[0]
    var attr:Attr? = root.attributes[0]
    var cls:String? = root.classList[0]
    return $'{el?.localName}:{n?.nodeName}:{attr?.name}:{cls}:{kids[9] == null}'
  }
}
` }], { main: "Main", nullSafety: true });
  expect(ok.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
  const js = ok.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).not.toContain("operator[]");

  const window = new Window();
  try {
    const root = new window.DOMParser().parseFromString(`<r id="x" class="a b"><p/><q/></r>`, "application/xml").documentElement;
    const Main = new Function(`${js.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)();
    expect(Main.second(root)).toBe("q:p:id:a:true");
  } finally {
    await window.happyDOM.close();
  }

  const errors = (body: string) => compileProject([{ path: "Main.xn", text: `public class Main {
  public function Main() {}
  public static function run(e:const Event<HTMLInputElement>, list:FileList):Void {
${body}
  }
}
` }], { main: "Main", nullSafety: true }).diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.labels[0]?.message ?? d.message}`);
  expect(errors("    var f:File? = e.target?.files?.[0]\n    trace(f)")).toEqual(["X0308 expected `File?`, found `const File?`"]);
  expect(errors("    var f:File? = list['a']\n    trace(f)")).toEqual(["X0308 expected `Int`, found `String`"]);
  expect(errors("    list[0] = null")).toEqual(["X0374 read-only index"]);
});

test("operator[] on a user class compiles to ['operator[]'](i) and runs", () => {
  const result = compileProject([{ path: "Main.xn", text: `public class Main {
  public function Main() {}
  public function operator[](i:Int):Int => i * 10
  public static function test():Int => new Main()[3]
}
` }], { main: "Main", nullSafety: true });
  expect(result.diagnostics.items.filter((d) => d.severity === "error").map((d) => [d.code, d.message])).toEqual([]);
  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("['operator[]'](3)");
  const Main = new Function(`${js.replace(/^export /m, "").replace(/\/\/# sourceMappingURL.*$/m, "")}; return Main;`)();
  expect(Main.test()).toBe(30);
});
