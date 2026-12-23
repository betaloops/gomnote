import { describe, expect, it } from "vitest";
import { cloudService } from "../../src/domain/sync/cloud-folder.js";
import { formatCode, parseCode } from "../../src/domain/sync/recovery-code.js";

const bytes = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 255);
const code = formatCode(bytes);

describe("recovery code", () => {
  it("28 characters in groups of 4, and back", () => {
    // Written down: codes people have saved must keep working.
    expect(code).toBe("1CR5-AYMZ-RKMG-WCTR-FPHC-FV0H-6TFH");
    expect(parseCode(code)).toEqual(bytes);
    for (const b of [new Uint8Array(16), new Uint8Array(16).fill(255)]) expect(parseCode(formatCode(b))).toEqual(b);
  });

  it("case, spaces, dashes and look-alikes do not matter", () => {
    const zeros = formatCode(new Uint8Array(16));
    expect(parseCode(zeros.replace(/0/g, "o"))).toEqual(new Uint8Array(16));
    expect(parseCode(` ${code.toLowerCase().replace(/-/g, " – ")}\n`)).toEqual(bytes);
    expect(parseCode(code.replace(/1/g, "l"))).toEqual(bytes);
  });

  it("finds every wrong character and every swap of two neighbours", () => {
    const s = code.replace(/-/g, "");
    for (let i = 0; i < s.length; i++) {
      for (const c of "0123456789ABCDEFGHJKMNPQRSTVWXYZ") if (c !== s[i]) expect(parseCode(s.slice(0, i) + c + s.slice(i + 1))).toBeNull();
      if (s[i + 1] && s[i] !== s[i + 1]) expect(parseCode(s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2))).toBeNull();
    }
    for (const bad of ["", s.slice(1), `${s}0`, s.replace(/./, "U"), "not a code"]) expect(parseCode(bad)).toBeNull();
  });
});

it("cloudService: known by the path", () => {
  expect(cloudService("/Users/an/Library/Mobile Documents/com~apple~CloudDocs/Notes")).toBe("iCloud Drive");
  expect(cloudService("/Users/an/Library/CloudStorage/Dropbox")).toBe("Dropbox");
  expect(cloudService("/Users/an/Library/CloudStorage/GoogleDrive-an@example.com/My Drive/Họp")).toBe("Google Drive");
  expect(cloudService("C:\\Users\\an\\OneDrive - Công ty\\Notes")).toBe("OneDrive");
  expect(cloudService("/Users/an/Documents/Dropbox notes.d")).toBeNull();
  expect(cloudService("/Users/an/Library/Application Support/x/recordings")).toBeNull();
});
