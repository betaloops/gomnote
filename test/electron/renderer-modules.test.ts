/**
 * The app window's renderer (src/electron/renderer/app.ts + app/): ES modules without a bundler. What keeps it
 * working that the compiler does not check: imports the browser can resolve, shared state in one place, and
 * listeners registered by the entry in a fixed order.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY, esc, html, joinHtml, trusted } from "../../src/electron/renderer/app/html.js";

const dir = path.resolve(import.meta.dirname, "../../src/electron/renderer");
const modules = fs.readdirSync(path.join(dir, "app")).filter((f) => f.endsWith(".ts"));
const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
const all = [["app.ts", read("app.ts")], ...modules.map((m) => [`app/${m}`, read(`app/${m}`)])] as const;

describe("renderer modules", () => {
  it("app.html loads the entry as a module", () => {
    expect(read("app.html")).toContain('<script type="module" src="app.js"></script>');
  });

  it("imports are relative .js paths the browser resolves (no bare specifiers, no node or src/ imports)", () => {
    for (const [f, src] of all) {
      for (const m of src.matchAll(/^import (?:type )?\{[^}]*\} from "([^"]+)";/gm)) {
        expect(m[1], f).toMatch(/^\.\.?\/[\w/.-]+\.js$/);
        expect(m[1], f).not.toMatch(/\.\.\/\.\./); // stays inside renderer/
      }
    }
  });

  it("shared mutable state lives in S (app/state.ts): no module-level `let` elsewhere", () => {
    for (const [f, src] of all) expect(src.match(/^(?:export )?let /m), f).toBeNull();
  });

  it("modules only declare: their listeners are in install…(), called by the entry in order", () => {
    const entry = read("app.ts");
    const installs = [...entry.matchAll(/^(install\w+)\(\);$/gm)].map((m) => m[1]);
    const defined = modules.flatMap((m) => [...read(`app/${m}`).matchAll(/^export function (install\w+)\(/gm)].map((x) => x[1]));
    expect(installs.sort()).toEqual(defined.sort());
    for (const m of modules) {
      // No statement at module level that registers or runs something on load.
      expect(read(`app/${m}`), m).not.toMatch(/^(?:document|window|B)\.\w+\(|^setInterval\(|^void /m);
    }
  });
  it("markup reaches the page only through setHtml / replaceHtml (app/html.ts)", () => {
    for (const [f, src] of all) {
      if (f === "app/html.ts") continue;
      expect(src.match(/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML/), f).toBeNull();
    }
  });

  it("views do not escape by hand: `html` does it (only markdown.ts builds markup from strings)", () => {
    for (const [f, src] of all) {
      if (f === "app/html.ts" || f === "app/markdown.ts") continue;
      expect(src.match(/\besc\(/), f).toBeNull();
    }
  });

  it("attribute values in templates are quoted (escaping does not protect an unquoted value)", () => {
    for (const [f, src] of all) expect(src.match(/=\$\{/), f).toBeNull();
  });
});

describe("html", () => {
  const evil = `<img src=x onerror="a('b')">`;

  it("escapes every value that is not markup", () => {
    expect(html`<b title="${evil}">${evil}</b>`.toString()).toBe(`<b title="${esc(evil)}">${esc(evil)}</b>`);
    expect(html`${42} ${true} ${null}${undefined}|`.toString()).toBe("42 true |");
  });

  it("keeps markup built with html, lists included, and escapes text in lists", () => {
    const item = (t: string) => html`<li>${t}</li>`;
    expect(html`<ul>${["a", "<b>"].map(item)}</ul>`.toString()).toBe("<ul><li>a</li><li>&lt;b&gt;</li></ul>");
    expect(html`${["<i>", html`<i>`]}`.toString()).toBe("&lt;i&gt;<i>");
    expect(html`a${EMPTY}b`.toString()).toBe("ab");
  });

  it("joinHtml escapes items and separator unless markup", () => {
    expect(joinHtml(["<a>", html`<b>`], " & ").toString()).toBe("&lt;a&gt; &amp; <b>");
    expect(joinHtml(["x", "y"], html`<hr>`).toString()).toBe("x<hr>y");
  });

  it("trusted is the only way to pass a string as markup", () => {
    expect(html`${trusted("<svg></svg>")}`.toString()).toBe("<svg></svg>");
  });
});

describe("esc", () => {
  it("escapes text and attribute values", () => {
    expect(esc(`<img src=x onerror="a('b')"> & co`)).toBe("&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt; &amp; co");
    expect(esc("Họp “project” 100%")).toBe("Họp “project” 100%");
  });
});
