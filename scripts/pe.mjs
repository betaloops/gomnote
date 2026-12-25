/** The little of a Windows program (.exe, .dll, .node) the release needs to know: which libraries it loads, and whether it is signed. */
import fs from "node:fs";

/** null = not a 64-bit Windows program. */
export function readPe(file) {
  const b = fs.readFileSync(file);
  if (b.length < 0x40 || b.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = b.readUInt32LE(0x3c);
  if (pe + 24 > b.length || b.readUInt32LE(pe) !== 0x4550) return null;
  const opt = pe + 24;
  if (b.readUInt16LE(opt) !== 0x20b) return null;
  const first = opt + b.readUInt16LE(pe + 20);
  const sections = Array.from({ length: b.readUInt16LE(pe + 6) }, (_, i) => {
    const at = first + 40 * i;
    return { va: b.readUInt32LE(at + 12), size: Math.max(b.readUInt32LE(at + 8), b.readUInt32LE(at + 16)), raw: b.readUInt32LE(at + 20) };
  });
  const offset = (rva) => {
    const s = sections.find((x) => rva >= x.va && rva < x.va + x.size);
    if (!s) throw new Error(`${file}: damaged import table`);
    return rva - s.va + s.raw;
  };
  const directory = (i) => b.readUInt32LE(opt + 112 + 8 * i);
  const imports = [];
  // Import table: 20-byte entries, name at +12, an empty one ends it. Libraries loaded only when used ("delay") are not in it.
  if (directory(1)) {
    for (let at = offset(directory(1)); b.readUInt32LE(at + 12); at += 20) {
      const name = offset(b.readUInt32LE(at + 12));
      imports.push(b.toString("latin1", name, b.indexOf(0, name)));
    }
  }
  return { imports, signed: directory(4) !== 0 };
}
