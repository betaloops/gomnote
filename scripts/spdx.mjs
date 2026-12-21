/** SPDX license expressions against the license whitelist (scripts/licenses.mjs). */

/** Whitelist (CLAUDE.md "Rules"): permissive licenses only. */
export const ALLOWED = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "CC-BY-4.0",
  "Unlicense",
  "Python-2.0",
]);

/** Is an SPDX expression ("MIT", "(MIT OR CC0-1.0)", "A AND B") made of allowed licenses? WITH: never (read by hand). */
export function spdxAllowed(expr) {
  const tokens = expr.replace(/[()]/g, " $& ").trim().split(/\s+/);
  let i = 0;
  const primary = () => {
    const t = tokens[i++];
    if (t === "(") {
      const v = orExpr();
      if (tokens[i++] !== ")") throw new Error(`bad SPDX expression: ${expr}`);
      return v;
    }
    if (!t || /^(AND|OR|WITH|\))$/.test(t)) throw new Error(`bad SPDX expression: ${expr}`);
    if (tokens[i] === "WITH") {
      i += 2;
      return false;
    }
    return ALLOWED.has(t.replace(/\+$/, ""));
  };
  const andExpr = () => {
    let v = primary();
    while (tokens[i] === "AND") {
      i++;
      v = primary() && v;
    }
    return v;
  };
  const orExpr = () => {
    let v = andExpr();
    while (tokens[i] === "OR") {
      i++;
      v = andExpr() || v;
    }
    return v;
  };
  const v = orExpr();
  if (i !== tokens.length) throw new Error(`bad SPDX expression: ${expr}`);
  return v;
}
