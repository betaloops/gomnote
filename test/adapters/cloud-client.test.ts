/** The answer of `POST /v1/sync/fetch` (src/adapters/cloud/client.ts): a JSON header, then the parts one after another. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpCloudClient } from "../../src/adapters/cloud/client.js";

const REFS = [0, 1, 2].map((i) => ({ item: "m", part: `p${i}`, revision: 1 }));
const client = new HttpCloudClient("https://sync.test", { version: "1.0.0" });

function answer(parts: { i: number; content: string }[], cut = 0): Uint8Array<ArrayBuffer> {
  const header = new TextEncoder().encode(
    JSON.stringify({
      parts: parts.map((p) => ({ i: p.i, size: p.content.length, keyVersion: 1 })),
      changed: [],
      missing: [1],
      later: [],
      new: "field",
    }),
  );
  const out = new Uint8Array(4 + header.length + parts.reduce((a, p) => a + p.content.length, 0));
  new DataView(out.buffer).setUint32(0, header.length);
  out.set(header, 4);
  let at = 4 + header.length;
  for (const p of parts) {
    out.set(new TextEncoder().encode(p.content), at);
    at += p.content.length;
  }
  return out.slice(0, out.length - cut);
}

/** The body in small pieces, as a network gives it. */
const serve = (body: Uint8Array<ArrayBuffer>) =>
  vi.stubGlobal("fetch", async () => {
    let at = 0;
    return new Response(
      new ReadableStream({
        pull(c) {
          if (at >= body.length) return c.close();
          c.enqueue(body.slice(at, (at += 7)));
        },
      }),
    );
  });

afterEach(() => vi.unstubAllGlobals());

describe("HttpCloudClient.putPart", () => {
  it("sends contents of any size", async () => {
    const sent: number[] = [];
    vi.stubGlobal("fetch", async (_: string, o: RequestInit) => {
      sent.push((o.body as Uint8Array).length);
      return Response.json({ revision: 1, seq: 1 });
    });
    const write = { item: "m", part: "info", base: 0, epoch: "e", keyVersion: 1, writeId: "w" };
    for (const n of [0, 1, 777, 100_001]) expect(await client.putPart("token", write, new Uint8Array(n))).toEqual({ revision: 1, seq: 1 });
    expect(sent).toEqual([0, 1, 777, 100_001]);
  });
});

describe("HttpCloudClient.fetchParts", () => {
  it("reads every part, an empty one too", async () => {
    serve(
      answer([
        { i: 0, content: "first" },
        { i: 2, content: "" },
      ]),
    );
    const r = await client.fetchParts("token", REFS);
    expect(r.parts.map((p) => [p.i, new TextDecoder().decode(p.content)])).toEqual([
      [0, "first"],
      [2, ""],
    ]);
    expect(r.missing).toEqual([1]);
  });

  it("an answer that breaks off is an error, wherever it does: nothing is read from it", async () => {
    const whole = answer([
      { i: 0, content: "first" },
      { i: 2, content: "third" },
    ]);
    for (const cut of [1, 5, 9, whole.length - 5, whole.length - 2, whole.length]) {
      serve(whole.slice(0, whole.length - cut));
      await expect(client.fetchParts("token", REFS), `${cut} bytes missing`).rejects.toThrow();
    }
  });
});
