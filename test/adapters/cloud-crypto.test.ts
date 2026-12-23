import { describe, expect, it } from "vitest";
import { fromBase64, keyFromCode, open, randomKey, seal, toBase64 } from "../../src/adapters/cloud/crypto.js";

const text = (s: string) => new TextEncoder().encode(s);

describe("seal / open", () => {
  it("gives back what was sealed; never the same bytes twice", async () => {
    const key = randomKey();
    const [a, b] = [await seal(key, text("Biên bản họp"), ["part", "m1", 3]), await seal(key, text("Biên bản họp"), ["part", "m1", 3])];
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(Buffer.from(await open(key, a, ["part", "m1", 3])).toString()).toBe("Biên bản họp");
    expect(await open(key, await seal(key, new Uint8Array(), []), [])).toEqual(new Uint8Array());
  });

  it("refuses another key, another label, and any changed byte", async () => {
    const key = randomKey();
    const s = await seal(key, text("x"), ["part", "m1", 3]);
    await expect(open(randomKey(), s, ["part", "m1", 3])).rejects.toThrow();
    for (const label of [
      ["part", "m1", 2],
      ["part", "m2", 3],
      ["part", "m1", "3"],
      ["part", "m1"],
      ["partm1", 3],
    ])
      await expect(open(key, s, label)).rejects.toThrow();
    for (let i = 0; i < s.length; i++) {
      const bad = Uint8Array.from(s);
      bad[i]! ^= 1;
      await expect(open(key, bad, ["part", "m1", 3])).rejects.toThrow();
    }
    await expect(open(key, s.subarray(0, 20), ["part", "m1", 3])).rejects.toThrow(/format/);
  });

  it("the key of a code depends on the code and the account", async () => {
    const code = new Uint8Array(16).fill(7);
    const k = toBase64(await keyFromCode(code, "u1"));
    expect(toBase64(await keyFromCode(code, "u1"))).toBe(k);
    expect(toBase64(await keyFromCode(code, "u2"))).not.toBe(k);
    expect(toBase64(await keyFromCode(new Uint8Array(16).fill(8), "u1"))).not.toBe(k);
  });

  it("data already on the server stays readable", async () => {
    const key = await keyFromCode(new Uint8Array(16).fill(7), "u1");
    expect(toBase64(key)).toBe("h9P6dVG3toDnu1PxuImKUFGaqny3L1vIihGBb+UdipI=");
    expect(
      Buffer.from(await open(key, fromBase64("AcETgVtBBnMeMgypq6Oxa3MEjhd1DL0Ey7Nd86nqBiAhy7xczQ=="), ["account-key", "u1"])).toString(),
    ).toBe("format 1");
  });
});
