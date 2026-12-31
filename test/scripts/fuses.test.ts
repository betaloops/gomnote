/** The fuses of the installed app, set on a stand-in for Electron's binary: only the bytes around the marker matter. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { FuseV1Options as F, getCurrentFuseWire } from "@electron/fuses";
// @ts-expect-error: plain .mjs script, no types
import { setFuses } from "../../scripts/fuses.mjs";

const binary = (wire: string) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fuses-")), "app.exe");
  fs.writeFileSync(
    f,
    Buffer.concat([Buffer.from("xxdL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"), Buffer.from([1, wire.length]), Buffer.from(`${wire}xx`)]),
  );
  return f;
};

it("nobody can start the installed app with code of their own", async () => {
  const f = binary("101100011"); // as Electron ships it
  await setFuses(f);
  const now = await getCurrentFuseWire(f);
  for (const fuse of [F.RunAsNode, F.EnableNodeOptionsEnvironmentVariable, F.EnableNodeCliInspectArguments])
    expect(String.fromCharCode(now[fuse]!)).toBe("0");
});

it("a fuse this Electron has and we have not decided on stops the release", async () => {
  await expect(setFuses(binary("1011000111"))).rejects.toThrow(/strictlyRequireAllFuses/);
});
