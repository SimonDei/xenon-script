import { expect, test } from "bun:test";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (result: ReturnType<typeof compileProject>) => result.diagnostics.items.filter((d) => d.severity === "error");

test("Intl.DateTimeFormat formats dates with and without new", () => {
  const text = `
public class Main {
  public static function run():String {
    var options:DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }
    var date = new Date('2024-02-29T12:00:00Z')
    var formatter:DateTimeFormat = Intl.DateTimeFormat('de-DE', options)
    var other = new DateTimeFormat(['de-DE'], options)
    var parts:Array<DateTimeFormatPart> = formatter.formatToParts(date)
    var range = formatter.formatRange(date, date)
    var rangeParts:Array<DateTimeRangeFormatPart> = formatter.formatRangeToParts(date, date)
    var resolved:ResolvedDateTimeFormatOptions = formatter.resolvedOptions()
    var locale:String = resolved.locale
    var supported:Array<String> = DateTimeFormat.supportedLocalesOf(['de-DE'])
    var number:String = Intl.NumberFormat('de-DE').format(1234)
    if (parts.length == 0 || rangeParts.length == 0 || supported.length == 0 || locale == '' || number == '') return 'bad'
    return formatter.format(date) + '|' + other.format(date.getTime()) + '|' + range
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text }], { main: null });
  expect(errors(result)).toEqual([]);
  const js = result.outputs.find((o) => o.path === "Main.js")!.text;
  expect(js).toContain("Intl.DateTimeFormat(");
  expect(js).toContain("new Intl.DateTimeFormat(");
  const Main = new Function(`${js.replace(/^export /m, "")}; return Main;`)();
  expect(Main.run()).toBe("29.02.2024|29.02.2024|29.02.2024");

  const ts = compileProject([{ path: "Main.xn", text }], { main: null, target: "ts" });
  expect(errors(ts)).toEqual([]);
  expect(typeCheck(ts.outputs, join(import.meta.dir, ".intl-ts"))).toEqual([]);
});

test("Intl.DateTimeFormat checks locales, options and dates", () => {
  for (const expression of [
    "Intl.DateTimeFormat(42)",
    "Intl.DateTimeFormat('de-DE', { day: 'invalid' })",
    "Intl.DateTimeFormat('de-DE', null)",
    "Intl.DateTimeFormat('de-DE').format('2024-01-01')",
    "new DateTimeFormat('de-DE').formatRange(new Date(), 'today')",
  ]) {
    const text = `public class Main { public function Main() { var result = ${expression} } }`;
    expect(errors(compileProject([{ path: "Main.xn", text }], { main: null })).length).toBeGreaterThan(0);
  }
});

test("C-style code can narrow a nullable date or string before formatting", () => {
  const text = `
public class Main {
  public String formatDate(Date | String? value) {
    if (value == null) return 'missing';
    Date date = value is String ? new Date(value) : value;
    return Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
  }
}
`;
  expect(errors(compileProject([{ path: "Main.xn", text }], { main: null, typeSyntax: "c" }))).toEqual([]);
});
