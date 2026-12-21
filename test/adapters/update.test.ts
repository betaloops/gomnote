import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fetchLatest } from "../../src/adapters/update/latest.js";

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
