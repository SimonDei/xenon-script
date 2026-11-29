/** Narrowing on `final` fields, `static final` fields, `final` shape members, and `const` paths. */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { compileProject } from "../src/compiler.ts";
import { renderAll } from "../src/diagnostics.ts";
import { typeCheck } from "./tsemit.ts";

const errors = (r: ReturnType<typeof compileProject>) => r.diagnostics.items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);

const program = `typedef Mode = 'utf8' | 'ascii'
typedef Opts = { final id:Int?, label:String? }

class Animal {
  public final name:String;
  public function Animal(name:String) { this.name = name; }
}
class Dog extends Animal {
  public function Dog(name:String) { super(name); }
  public function bark():String => $'{name}: woof'
}
class Customer {
  public var email:String?;
  public final role:String;
  public function Customer(email:String?, role:String) {
    this.email = email;
    this.role = role;
  }
}
class Order {
  public var customer:Customer?;
  public final owner:Customer?;
  public function Order(customer:Customer?, owner:Customer?) {
    this.customer = customer;
    this.owner = owner;
  }
  public function ownerEmail():String const {
    if (customer != null && customer.email != null) return customer.email.toUpperCase()
    return 'none'
  }
}
class Config {
  public static final endpoint:String? = 'https://example.com';
}

public class Main {
  public function Main() {}
}

class Demo {
  public final pet:Animal;
  public final user:Customer?;
  public final mode:Mode;
  public final order:Order;

  public function Demo(pet:Animal, user:Customer?, mode:Mode, order:Order) {
    this.pet = pet;
    this.user = user;
    this.mode = mode;
    this.order = order;
  }

  public function describe():String {
    var parts:Array<String> = [];

    // Implicit this and explicit this. share the same narrowing key.
    if (this.user != null) parts.push(user.role);
    if (user != null) parts.push(this.user.role);

    // Optional chain comparison on a final field.
    if (this.user?.role == 'admin') parts.push(this.user.role.toUpperCase());

    // is narrowing on a final field, plus ternary and &&.
    if (this.pet is Dog) parts.push(this.pet.bark());
    if (pet is Dog && pet.bark().length > 0) parts.push(this.pet.bark());
    parts.push(this.pet is Dog ? this.pet.bark() : this.pet.name);

    // Literal union narrowing on a final field.
    if (this.mode == 'utf8') {
      var u:'utf8' = this.mode;
      parts.push(u);
    } else {
      var a:'ascii' = this.mode;
      parts.push(a);
    }

    // static final narrowing.
    if (Config.endpoint != null) parts.push(Config.endpoint.toUpperCase());

    // Arrow closure may rely on a final field narrowed outside it.
    if (this.user != null) {
      var getRole:() -> String = () => this.user.role;
      parts.push(getRole());
    }

    // Early return on a final field.
    if (this.user == null) return parts.join(',');
    parts.push(this.user.role);
    return parts.join(',')
  }

  public static function constPaths(cart:const Order, opts:Opts, roOpts:const Opts):String {
    var out = '';
    // Chained narrowing through a const view (var fields are read-only here).
    if (cart.customer != null && cart.customer.email != null) {
      out += cart.customer.email.toUpperCase();
    }
    // final field chain on a non-const local.
    if (cart.owner != null) out += cart.owner.role;
    // final shape member narrows even on a mutable shape; any member narrows on a const shape.
    if (opts.id != null) out += $'{opts.id + 1}';
    if (roOpts.label != null) out += roOpts.label.toUpperCase();
    return out
  }
}
`;

test("narrows final fields, static final fields, final shape members, and const paths", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main" });
  expect(errors(result)).toEqual([]);
});

test("TypeScript output for narrowed final fields and const paths type-checks", () => {
  const result = compileProject([{ path: "Main.xn", text: program }], { main: "Main", target: "ts" });
  expect(errors(result)).toEqual([]);
  expect(typeCheck(result.outputs, join(import.meta.dir, ".path-narrowing-ts"))).toEqual([]);
});

test("keeps mutable fields, getters, reassigned locals, and const-view closures sound", () => {
  const bad = `typedef Opts = { label:String? }

class Box {
  public var value:Int? = 1;
  public function get computed():Int? const => value
}

public class Main {
  public var mutableField:Int? = 1;
  public final finalField:Int? = 1;
  public function Main() {}

  public function checks(box:Box, ro:const Box, opts:Opts):Void {
    // 1. Mutable var field on non-const object does NOT narrow.
    if (this.mutableField != null) trace(this.mutableField + 1);

    // 2. Mutable field on non-const local does NOT narrow.
    if (box.value != null) trace(box.value + 1);

    // 3. Mutable shape member on non-const shape does NOT narrow.
    if (opts.label != null) trace(opts.label.length);

    // 4. Getter NEVER narrows, even on a const view.
    if (ro.computed != null) trace(ro.computed + 1);

    // 5. Reassigning the root local invalidates path narrowing.
    var cur:const Box = ro;
    if (cur.value != null) {
      cur = box;
      trace(cur.value + 1);
    }

    // 6. Mutable field through a const view cannot carry narrowing into a closure.
    if (ro.value != null) {
      var f:() -> Int = () => ro.value + 1;
      trace(f());
    }

    // 7. Reassigning root local in a loop invalidates path narrowing inside the loop.
    var iter:const Box = ro;
    if (iter.value != null) {
      while (true) {
        trace(iter.value + 1);
        iter = box;
        break;
      }
    }
  }
}
`;
  const result = compileProject([{ path: "Main.xn", text: bad }], { main: "Main" });
  const diags = result.diagnostics.items.filter((d) => d.severity === "error");
  expect(diags.map((d) => d.code)).toEqual(["X0398", "X0398", "X0398", "X0398", "X0398", "X0398", "X0398"]);
  const rendered = renderAll(diags, { color: false });
  expect(rendered).toContain("a null check outside a function expression doesn't reach into it");
});

afterAll(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(join(import.meta.dir, ".path-narrowing-ts"), { recursive: true, force: true });
});
