import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadUpdate, pruneInstalled } from "../../src/adapters/update/download.js";
import { fetchLatest } from "../../src/adapters/update/latest.js";
import { parseRelease } from "../../src/domain/update/release.js";

let server: http.Server | null = null;
afterEach(() => server?.close());

function serve(status: number, body: string, seen: http.IncomingHttpHeaders[] = []): Promise<string> {
  server = http.createServer((req, res) => {
    seen.push(req.headers);
    res.writeHead(status, { "Content-Type": "application/json" }).end(body);
  });
  return new Promise((r) =>
    server!.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/latest.json`)),
  );
}

describe("fetchLatest", () => {
  it("reads latest.json; the request carries only the app name and version", async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    const url = await serve(200, JSON.stringify({ version: "0.2.0", url: "https://gomnote.app/download" }), seen);
    expect(await fetchLatest(url, { version: "0.1.0" })).toEqual({ version: "0.2.0", url: "https://gomnote.app/download", notes: "" });
    expect(seen[0]!["user-agent"]).toBe("Gomnote/0.1.0");
    expect(seen[0]!.cookie).toBeUndefined();
  });

  it("throws on an HTTP error or a bad file", async () => {
    await expect(fetchLatest(await serve(404, "{}"), { version: "0.1.0" })).rejects.toThrow("404");
    server!.close();
    await expect(fetchLatest(await serve(200, "<html>"), { version: "0.1.0" })).rejects.toThrow();
  });
});

describe("the file the app installs itself", () => {
  const latest = { version: "0.2.0", url: "https://gomnote.app/download" };
  const mac = { url: "https://example.com/a.zip", bytes: 10, sha256: "a".repeat(64) };

  it("is read when it is well formed; otherwise the version is still told about", () => {
    expect(parseRelease({ ...latest, mac }).mac).toEqual(mac);
    for (const bad of [{ ...mac, url: "http://example.com/a.zip" }, { ...mac, sha256: "x" }, { ...mac, bytes: 0 }, "a.zip", null])
      expect(parseRelease({ ...latest, mac: bad })).toEqual({ ...latest, notes: "" });
  });

  it("is resumed, verified, and replaces the downloads of other versions; other files stay", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upd-"));
    const body = Buffer.from("0123456789");
    for (const f of ["gomnote-0.1.5.zip", "gomnote-0.1.6.zip.part", "other.zip"]) fs.writeFileSync(path.join(dir, f), "x");
    fs.writeFileSync(path.join(dir, "gomnote-0.2.0.zip.part"), body.subarray(0, 4));
    const ranges: (string | null)[] = [];
    const o = {
      log: () => {},
      freeBytes: () => 1e12,
      fetch: (async (_u: unknown, init?: RequestInit) => {
        const range = new Headers(init?.headers).get("range");
        ranges.push(range);
        return new Response(body.subarray(4), { status: 206 });
      }) as typeof fetch,
    };
    const file = { ...mac, sha256: crypto.createHash("sha256").update(body).digest("hex") };
    const zip = await downloadUpdate("0.2.0", file, dir, o);
    expect(fs.readFileSync(zip)).toEqual(body);
    expect(ranges).toEqual(["bytes=4-"]);
    expect(fs.readdirSync(dir).sort()).toEqual(["gomnote-0.2.0.zip", "other.zip"]);
    pruneInstalled(dir, "0.1.0");
    expect(fs.existsSync(zip)).toBe(true);
    pruneInstalled(dir, "0.2.0");
    expect(fs.readdirSync(dir)).toEqual(["other.zip"]);
  });

  it("is refused when damaged", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upd-"));
    const o = { log: () => {}, freeBytes: () => 1e12, fetch: (async () => new Response("0123456789")) as typeof fetch };
    await expect(downloadUpdate("0.2.0", mac, dir, o)).rejects.toThrow("SHA-256");
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
