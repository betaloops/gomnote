/** "Send feedback…" with the real HTTP client against a small stand-in for the server. */
import { afterEach, expect, it, vi } from "vitest";
import { HttpCloudClient } from "../../src/adapters/cloud/client.js";
import { FeedbackService, type FeedbackDraft } from "../../src/app/feedback.js";
import { FEEDBACK_TEXT_MAX } from "../../src/core/cloud.js";

const ABOUT = { app: "App 0.3.0", os: "macOS 26.6 (arm64)", lang: "vi" };
const DRAFT: FeedbackDraft = { kind: "bug", text: " It stops \n", email: " an@example.com " };
type Sent = Record<string, string>;

function setup() {
  const sent: Sent[] = [];
  const headers: Headers[] = [];
  const logs: string[] = [];
  const answers: (() => Response)[] = [];
  vi.stubGlobal("fetch", async (url: string, o: RequestInit) => {
    expect([o.method, url]).toEqual(["POST", "https://cloud.test/v1/feedback"]);
    sent.push(JSON.parse(o.body as string) as Sent);
    headers.push(new Headers(o.headers));
    return (answers.shift() ?? (() => Response.json({})))();
  });
  const client = new HttpCloudClient("https://cloud.test", { version: "0.3.0" });
  return { f: new FeedbackService({ client, about: () => ABOUT, log: (m) => logs.push(m) }), sent, headers, logs, answers };
}
afterEach(() => vi.unstubAllGlobals());

const offline = () => {
  throw new TypeError("fetch failed");
};

it("sends what was written and what the dialog names, never the account", async () => {
  const { f, sent, headers } = setup();
  expect(await f.send(DRAFT)).toBeNull();
  expect(sent).toEqual([{ id: expect.any(String), kind: "bug", text: "It stops", email: "an@example.com", ...ABOUT }]);
  expect(headers[0]!.has("Authorization")).toBe(false);
});

it("refuses here what the server would: nothing written, too long, no address", async () => {
  const { f, sent } = setup();
  for (const o of [{ text: " \n" }, { text: "a".repeat(FEEDBACK_TEXT_MAX + 1) }, { email: "an" }, { email: "a b@c" }])
    expect(await f.send({ ...DRAFT, ...o }), JSON.stringify(o).slice(0, 40)).toEqual(expect.any(String));
  expect(sent).toEqual([]);
  expect(await f.send({ ...DRAFT, email: "" })).toBeNull();
});

it("failed and sent again: the same id while nothing changed, another one after an edit or a success", async () => {
  const { f, sent, answers, logs } = setup();
  answers.push(offline, offline);
  expect(await f.send(DRAFT)).toMatch(/connection/);
  expect(await f.send(DRAFT)).toMatch(/connection/);
  expect(await f.send({ ...DRAFT, text: "It stops at once" })).toBeNull();
  expect(await f.send({ ...DRAFT, text: "It stops at once" })).toBeNull();
  const ids = sent.map((s) => s.id);
  expect(ids[1]).toBe(ids[0]);
  expect(new Set(ids).size).toBe(3);
  // The log says why, never what was written.
  expect(logs).toHaveLength(2);
  expect(logs.join()).not.toMatch(/stops|example\.com/);
});

it("says when the server takes no more", async () => {
  const { f, answers } = setup();
  answers.push(() => Response.json({ error: { code: "rate_limited", message: "x" } }, { status: 429 }));
  expect(await f.send(DRAFT)).toMatch(/too much feedback/);
});
