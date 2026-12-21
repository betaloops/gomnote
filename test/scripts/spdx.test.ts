/** The license whitelist check of `npm run licenses` (scripts/spdx.mjs): SPDX expressions from package.json. */
import { describe, expect, it } from "vitest";
import { spdxAllowed } from "../../scripts/spdx.mjs";

describe("spdxAllowed", () => {
  it("single licenses: the whitelist, nothing else", () => {
    for (const l of ["MIT", "ISC", "Apache-2.0", "BSD-3-Clause", "0BSD", "Unlicense", "CC0-1.0"]) expect(spdxAllowed(l), l).toBe(true);
    for (const l of ["GPL-3.0", "LGPL-2.1", "AGPL-3.0", "BUSL-1.1", "SSPL-1.0", "UNLICENSED", "CC-BY-NC-4.0"])
      expect(spdxAllowed(l), l).toBe(false);
  });

  it("OR needs one allowed choice, AND needs all; parentheses group", () => {
    expect(spdxAllowed("(MIT OR CC0-1.0)")).toBe(true);
    expect(spdxAllowed("MIT OR GPL-3.0")).toBe(true);
    expect(spdxAllowed("MIT AND GPL-3.0")).toBe(false);
    expect(spdxAllowed("MIT AND (Apache-2.0 OR GPL-2.0)")).toBe(true);
    expect(spdxAllowed("(MIT AND GPL-2.0) OR LGPL-3.0")).toBe(false);
    expect(spdxAllowed("Apache-2.0+")).toBe(true); // "or any later version" of an allowed license
  });

  it("WITH an exception is never accepted blindly (read the text by hand)", () => {
    expect(spdxAllowed("Apache-2.0 WITH LLVM-exception")).toBe(false);
    expect(spdxAllowed("MIT OR (Apache-2.0 WITH LLVM-exception)")).toBe(true);
  });

  it("malformed expressions throw (the gate then fails the package)", () => {
    for (const e of ["", "MIT OR", "(MIT", "MIT)", "OR MIT", "MIT MIT"]) expect(() => spdxAllowed(e), e).toThrow("bad SPDX");
  });
});
