/** The VS Code TextMate grammar (packages/vscode-xenon), run with VS Code's own tokenizer. */
import { expect, test } from "bun:test";
import { join, relative } from "node:path";
import * as oniguruma from "vscode-oniguruma";
import { INITIAL, parseRawGrammar, Registry, type StateStack } from "vscode-textmate";

const root = join(import.meta.dir, "..");
const grammarPath = join(root, "packages", "vscode-xenon", "syntaxes", "xenon.tmLanguage.json");
const wasm = await Bun.file(join(root, "node_modules", "vscode-oniguruma", "release", "onig.wasm")).arrayBuffer();
await oniguruma.loadWASM(wasm);
const registry = new Registry({
  onigLib: Promise.resolve({ createOnigScanner: (p: string[]) => new oniguruma.OnigScanner(p), createOnigString: (s: string) => new oniguruma.OnigString(s) }),
  loadGrammar: async () => parseRawGrammar(await Bun.file(grammarPath).text(), grammarPath),
});
const grammar = (await registry.loadGrammar("source.xenon"))!;

interface Tok { text: string; scopes: string[] }

function tokenize(source: string): { lines: Tok[][]; end: StateStack } {
  let stack = INITIAL;
  const lines = source.split("\n").map((line) => {
    const r = grammar.tokenizeLine(line, stack);
    stack = r.ruleStack;
    return r.tokens.map((t) => ({ text: line.slice(t.startIndex, t.endIndex), scopes: t.scopes }));
  });
  return { lines, end: stack };
}

/** Innermost scope of the `nth` token whose text is exactly `text`. */
function scopeOf(source: string, text: string, nth = 0): string {
  const all = tokenize(source).lines.flat().filter((t) => t.text.trim() === text);
  const tok = all[nth];
  if (!tok) throw new Error(`no token \`${text}\` in: ${source}\n${JSON.stringify(tokenize(source).lines.flat().map((t) => t.text))}`);
  return tok.scopes.at(-1)!;
}

const cases: [string, string, string, number?][] = [
  // declarations
  ["package com.zoo {", "com.zoo", "entity.name.namespace.xenon"],
  ["import com.zoo.Dog;", "Dog", "entity.name.type.xenon"],
  ["import static ui.H.*;", "static", "storage.modifier.xenon"],
  ["import static ui.H.*;", "H", "entity.name.type.xenon"],
  ["import static ui.H.div;", "div", "variable.other.property.xenon"],
  ["var css = '''\n  :host { display: block }\n  ''';", ":host { display: block }", "string.quoted.multi.xenon"],
  ["var css = '''\n  a\n  ''';\nvar after = 1;", "after", "variable.other.declaration.xenon"],
  ["var t = $'''\n  it's {name}\n  ''';", "name", "meta.embedded.line.xenon"],
  ["var t = $'''\n  it's {name}\n  ''';", "it's", "string.template.xenon"],
  ["private var root:(HTMLElement | DocumentFragment)? = null", "DocumentFragment", "entity.name.type.xenon"],
  ["private var cb:((int) -> void)? = null", "void", "support.type.primitive.xenon"],
  ["import _ from 'lodash';", "from", "keyword.control.from.xenon"],
  ["import * as path from 'node:path';", "path", "variable.other.readwrite.alias.xenon"],
  ["public final class Dog extends Animal implements IPet {", "Dog", "entity.name.type.class.xenon"],
  ["public final class Dog extends Animal implements IPet {", "final", "storage.modifier.xenon"],
  ["public final class Dog extends Animal implements IPet {", "extends", "storage.modifier.extends.xenon"],
  ["public interface IShape {", "IShape", "entity.name.type.interface.xenon"],
  ["public enum Direction { Up, Down }", "Direction", "entity.name.type.enum.xenon"],
  ["public typedef Point = { x:float, ?label:String }", "Point", "entity.name.type.alias.xenon"],
  ["native('Date') class Moment {", "'Date'", "string.quoted.single.xenon"],
  ["public function speak():String {", "speak", "entity.name.function.xenon"],
  ["public get name():String const {", "get", "storage.type.property.xenon"],
  ["public get name():String const {", "name", "entity.name.function.xenon"],
  ["public get name():String const {", "const", "storage.modifier.const.xenon"],
  ["public get total() => items.length", "get", "storage.type.property.xenon"],
  ["public get total() => items.length", "total", "entity.name.function.xenon"],
  ["  set query(v:String) {},", "set", "storage.type.property.xenon"],
  ["public function operator+(o:Vec2):Vec2 {", "operator+", "entity.name.function.xenon"],
  ["function operator[](index:int):File?", "operator[]", "entity.name.function.xenon"],
  ["public function operator==(o:Vec2):bool const {", "operator==", "entity.name.function.xenon"],
  ["public function ~User() { conn.close() }", "User", "entity.name.function.destructor.xenon"],
  ["final id:String = make()", "id", "variable.other.declaration.xenon"],
  ["final id:String = make()", "make", "entity.name.function.call.xenon"],
  ["var count:int = 0", "count", "variable.other.declaration.xenon"],
  ["float value = 1.5", "float", "support.type.primitive.xenon"],
  ["bool flag = true", "bool", "support.type.primitive.xenon"],
  ["byte value = 1", "byte", "support.type.primitive.xenon"],
  ["short value = 1", "short", "support.type.primitive.xenon"],
  ["string value = 'a'", "string", "support.type.primitive.xenon"],
  ["function pick(event:const Event<const HTMLInputElement>):void {", "Event", "entity.name.type.xenon"],
  ["function pick(event:const Event<const HTMLInputElement>):void {", "HTMLInputElement", "entity.name.type.xenon"],
  ["function pick(event: const Event):void {", "const", "storage.type.const.xenon"],
  ["var c:const Cart = view", "Cart", "entity.name.type.xenon"],
  ["var m:Map<String, const Cart> = view as const Map<String, Cart>", "Cart", "entity.name.type.xenon"],
  ["var m:Map<String, const Cart> = view as const Map<String, Cart>", "Map", "entity.name.type.xenon", 1],
  ["var el = <div class='card'>{name}</div>", "div", "entity.name.tag.xenon"],
  ["var el = <div class='card'>{name}</div>", "class", "entity.other.attribute-name.xenon"],
  ["var el = <input type='text' />", "input", "entity.name.tag.xenon"],
  ["const LIMIT:int = 3", "LIMIT", "variable.other.constant.xenon"],
  ["function pick(final event:const Event):void {", "event", "source.xenon"],
  ["function pick(a:int, final b:int):void {", "b", "source.xenon"],
  ["function pick(final event:Event):void {", "final", "storage.type.final.xenon"],
  ["if (final user:User = find()) {}", "user", "variable.other.declaration.xenon"],
  ["for (final item of items) {}", "item", "variable.other.declaration.xenon"],
  ["using u:User = new User('42')", "u", "variable.other.declaration.xenon"],
  ["private static constexpr final MAX_HP:int = 100", "MAX_HP", "variable.other.declaration.xenon"],
  // types
  ["var a:Array<int> = []", "Array", "support.type.builtin.xenon"],
  ["var a:Array<int> = []", "int", "support.type.primitive.xenon"],
  ["var t:Tuple<String, int> = ['a', 1]", "Tuple", "support.type.builtin.xenon"],
  ["trace((n : Point), (pair : Tuple<String, int>))", "Point", "entity.name.type.xenon"],
  ["trace((n : Point), (pair : Tuple<String, int>))", "Tuple", "support.type.builtin.xenon"],
  ["trace((n : Point), (pair : Tuple<String, int>))", "String", "support.type.primitive.xenon"],
  ["var x:* = null", "*", "support.type.dynamic.xenon"],
  ["var f:(int) -> void = g", "->", "storage.type.function.arrow.xenon"],
  ["var f:(int) -> void = g", "void", "support.type.primitive.xenon"],
  ["trace(JSON.parse(s), Box.of(1))", "JSON", "entity.name.type.xenon"],
  ["trace(hp > MAX_HP)", "MAX_HP", "variable.other.constant.xenon"],
  ["throw new StateException('x')", "StateException", "support.class.exception.xenon"],
  // strings
  ["var s:String = 'it\\'s'", "\\'", "constant.character.escape.xenon"],
  ["var s:String = $'Hi {user?.name ?? 'guest'}!'", "user", "meta.embedded.line.xenon"],
  ["var s:String = $'Hi {user?.name ?? 'guest'}!'", "guest", "string.quoted.single.xenon"],
  ["var s:String = $'Hi {user?.name ?? 'guest'}!'", "!", "string.template.xenon"],
  ["var s:String = $'set: \\{1\\} {n}'", "\\{", "constant.character.escape.xenon"],
  ["var s:String = $'{ {a: 1}.a }'", "a", "meta.embedded.line.xenon", 1],
  // TypeScript's names for the `{…}` parts, which themes reset to the code's colours (else the code looks like string text).
  ["var s:String = $'{response.status} ok'", "{", "punctuation.definition.template-expression.begin.xenon"],
  ["var s:String = $'{response.status} ok'", "}", "punctuation.definition.template-expression.end.xenon"],
  ["var s:String = \"double\"", "\"double\"", "invalid.illegal.string.double.xenon"],
  ["var r:RegExp = ~/a\\/b[/]+/gi", "gi", "keyword.other.flag.regexp.xenon"],
  ["var r:RegExp = ~/a\\/b[/]+/gi", "[/]", "constant.other.character-class.regexp.xenon"],
  ["var q:float = a / b / c", "/", "keyword.operator.arithmetic.xenon", 1],
  // numbers and ranges
  ["for (var i:int of 0..10 step 2) {}", "0", "constant.numeric.decimal.xenon"],
  ["for (var i:int of 0..10 step 2) {}", "..", "keyword.operator.range.xenon"],
  ["for (var i:int of 0..10 step 2) {}", "of", "keyword.control.loop.xenon"],
  ["for (var i:int of 0..10 step 2) {}", "step", "keyword.control.loop.xenon"],
  ["for (var i:int of 0..=n) {}", "..=", "keyword.operator.range.xenon"],
  ["var step:int = of + 1", "of", "source.xenon"],
  ["var n:float = 1_000.5e-3 + 0xFF + 0b1010 + .5", "1_000.5e-3", "constant.numeric.decimal.xenon"],
  ["var n:float = 1_000.5e-3 + 0xFF + 0b1010 + .5", "0xFF", "constant.numeric.hex.xenon"],
  ["var n:float = 1_000.5e-3 + 0xFF + 0b1010 + .5", ".5", "constant.numeric.decimal.xenon"],
  ["trace(3.75.toFixed(1))", "3.75", "constant.numeric.decimal.xenon"],
  // keywords, literals, operators
  ["if (var u:User = find(id)) {} else {}", "else", "keyword.control.conditional.xenon"],
  ["match (opt) { Some(v) => v, None => 0 }", "match", "keyword.control.conditional.xenon"],
  ["'abc'.match(~/a/)", "match", "entity.name.function.call.xenon"],
  ["if (x is Dog && y as Cat != null) {}", "is", "keyword.operator.expression.xenon"],
  ["trace(x ?? y, a?.b, ...rest)", "?.", "keyword.operator.optional.xenon"],
  ["trace(x ?? y, a?.b, ...rest)", "...", "keyword.operator.spread.xenon"],
  ["trace(...?rest)", "...?", "keyword.operator.spread.xenon"],
  ["if (x == undefined) return", "undefined", "constant.language.undefined.xenon"],
  ["defer cleanup()", "defer", "keyword.control.flow.xenon"],
  ["trace(worker.defer())", "defer", "entity.name.function.call.xenon"],
  ["var let:int = 1", "let", "invalid.illegal.reserved.xenon"],
  // member reads are properties (themes colour `variable`, as for JavaScript); calls and types aren't
  ["if (!res.ok) trace(res?.statusText, res.headers.get('x'))", "ok", "variable.other.property.xenon"],
  ["if (!res.ok) trace(res?.statusText, res.headers.get('x'))", "statusText", "variable.other.property.xenon"],
  ["if (!res.ok) trace(res?.statusText, res.headers.get('x'))", "get", "entity.name.function.call.xenon"],
  ["var b:Sheet.Book = this.count", "Book", "entity.name.type.xenon"],
  ["var b:Sheet.Book = this.count", "count", "variable.other.property.xenon"],
  ["var n:float = 1.5", "1.5", "constant.numeric.decimal.xenon"],
  ["public static constexpr function kib(n:int):int => n * 1024", "constexpr", "storage.modifier.xenon"],
  ["public static consteval function kib(n:int):int => n * 1024", "consteval", "storage.modifier.xenon"],
  ["trace(nameof(user.email), obj.nameof())", "nameof", "keyword.operator.expression.xenon"],
  ["trace(nameof(user.email), obj.nameof())", "nameof", "entity.name.function.call.xenon", 1],
  ["unconst(view).total = 1", "unconst", "keyword.operator.expression.xenon"],
  ["var c:const Cart = view", "const", "storage.type.const.xenon"],
  ["var read:(User) -> String = User::name", "::", "keyword.operator.optional.xenon"],
  ["class Producer<out T> {", "out", "storage.modifier.variance.xenon"],
  ["class Cage<T extends Animal> {", "extends", "storage.modifier.extends.xenon"],
  // keywords as member names: called, they are method calls like any other (`p.catch(f)`)
  ["trace(nums.with(0, 99), p.catch(f), x?.default)", "with", "entity.name.function.call.xenon"],
  ["trace(nums.with(0, 99), p.catch(f), x?.default)", "catch", "entity.name.function.call.xenon"],
  ["trace(nums.with(0, 99), p.catch(f), x?.default)", "default", "variable.other.property.xenon"],
  ["trace(this.name, super.x)", "trace", "support.function.trace.xenon"],
  ["var f:Function = async (u:String):Promise<*> => await load(u)", "await", "keyword.control.flow.xenon"],
  // comments
  ["/** Doc with `code` and @param x */", "@param", "storage.type.class.doc.xenon"],
  ["trace(undefined /* xenon-allow X0840 */)", "X0840", "constant.other.error-code.xenon"],
  ["var a:int = 1 // trailing", "trailing", "comment.line.double-slash.xenon"],
];

for (const [source, text, scope, nth] of cases) {
  test(`grammar: \`${text}\` in ${source}`, () => {
    expect(scopeOf(source, text, nth)).toBe(scope);
  });
}

test("grammar: code in a template's `{…}` is outside the string scope (so every theme colours it as code)", () => {
  const toks = tokenize("var s:String = $'{response.status} ok'").lines.flat();
  const scopes = (text: string) => toks.find((t) => t.text.trim() === text)!.scopes;
  expect(scopes("response").some((s) => s.startsWith("string"))).toBe(false);
  expect(scopes("ok")).toContain("string.template.xenon");
  expect(scopes("$'")).toContain("string.template.xenon");
});

test("grammar: every .xn file in the repository ends outside any region, with no illegal tokens", async () => {
  // Cases that are meant to contain illegal syntax.
  const allowIllegal = new Set(["tests/errors/foreign-strings.xn", "tests/errors/reserved.xn", "tests/errors/regex.xn"]);
  // Cases about unclosed delimiters.
  const allowOpen = new Set(["tests/errors/recovery.xn", "tests/errors/unclosed-paren.xn"]);
  const files = [
    ...(await Array.fromAsync(new Bun.Glob("{examples,tests,src}/**/*.xn").scan({ cwd: root }))),
  ].filter((f) => !f.includes("/out/") && !f.includes(".test-out"));
  expect(files.length).toBeGreaterThan(40);
  const problems: string[] = [];
  for (const file of files) {
    const { lines, end } = tokenize(await Bun.file(join(root, file)).text());
    if (!allowOpen.has(file) && end !== INITIAL && (end as unknown as { depth: number }).depth > 1) problems.push(`${file}: region left open at end of file`);
    if (allowIllegal.has(relative(root, join(root, file)))) continue;
    lines.forEach((toks, i) => {
      for (const t of toks) if (t.scopes.some((s) => s.startsWith("invalid.illegal"))) problems.push(`${file}:${i + 1}: illegal \`${t.text}\``);
    });
  }
  expect(problems).toEqual([]);
});
