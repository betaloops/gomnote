/** The CLA check of pull requests (scripts/cla.mjs) against a fake GitHub API. */
import { beforeEach, describe, expect, it } from "vitest";
import { BRANCH, type ClaUser, contributors, FILE, isSigning, runCla, SIGN_PHRASE } from "../../scripts/cla.mjs";

const owner: ClaUser = { id: 1, login: "owner", type: "User" };
const lan: ClaUser = { id: 2, login: "lan", type: "User" };
const minh: ClaUser = { id: 3, login: "minh", type: "User" };
const bot: ClaUser = { id: 9, login: "dependabot[bot]", type: "Bot" };
const commit = (author: ClaUser | null, sha = "abcdef1234") => ({ sha, author });
const repository = { full_name: "o/r", default_branch: "main", html_url: "https://github.com/o/r", owner };

interface Comment {
  id: number;
  user: { type: string };
  body: string;
}
let gh: {
  author: ClaUser;
  commits: ReturnType<typeof commit>[];
  count?: number;
  branch: boolean;
  file: string | null;
  rev: number;
  conflicts: number;
  comments: Comment[];
  statuses: { state: string; context: string }[];
};
const b64 = (s: string) => Buffer.from(s).toString("base64");
const stored = () => JSON.parse(gh.file!).signatures as { id: number; login: string; pr: number; claSha: string }[];

async function api(method: string, path: string, body?: unknown, allowed: number[] = []): Promise<unknown> {
  const b = body as Record<string, string>;
  const fail = (status: number) => {
    if (allowed.includes(status)) return null;
    throw new Error(`${method} ${path}: ${status}`);
  };
  const at = `${method} ${path.replace("/repos/o/r", "").replace(/\?per_page.*/, "")}`;
  if (at === "GET /pulls/7") return { user: gh.author, commits: gh.count ?? gh.commits.length, head: { sha: "head" } };
  if (at === "GET /pulls/7/commits") return gh.commits;
  if (at === `GET /contents/${FILE}?ref=${BRANCH}`) return gh.file === null ? fail(404) : { content: b64(gh.file), sha: `r${gh.rev}` };
  if (at === "GET /contents/.github/CLA.md?ref=main") return { sha: "cla1" };
  if (at === `GET /git/ref/heads/${BRANCH}`) return gh.branch ? {} : fail(404);
  if (at === "GET /git/ref/heads/main") return { object: { sha: "m" } };
  if (at === "POST /git/refs") return (gh.branch = true);
  if (at === `PUT /contents/${FILE}`) {
    expect(gh.branch).toBe(true);
    if (gh.conflicts-- > 0) {
      gh.file = JSON.stringify({ version: 1, signatures: [{ id: 50 + gh.conflicts, login: "other" }] });
      gh.rev++;
    }
    if (b.sha !== (gh.file === null ? undefined : `r${gh.rev}`)) return fail(409);
    gh.file = Buffer.from(b.content!, "base64").toString("utf8");
    gh.rev++;
    return {};
  }
  if (at === "GET /issues/7/comments") return gh.comments;
  if (at === "POST /issues/7/comments") return gh.comments.push({ id: 100, user: { type: "Bot" }, body: b.body! });
  if (at === "PATCH /issues/comments/100") return (gh.comments.find((c) => c.id === 100)!.body = b.body!);
  if (at === "POST /statuses/head") return gh.statuses.push(body as { state: string; context: string });
  throw new Error(`unexpected ${at}`);
}
const opened = () => runCla({ repository, pull_request: { number: 7 } }, api);
const says = (user: ClaUser, body: string) => runCla({ repository, issue: { number: 7 }, comment: { user, body, html_url: "c" } }, api);

beforeEach(() => {
  gh = { author: lan, commits: [commit(lan)], branch: false, file: null, rev: 1, conflicts: 0, comments: [], statuses: [] };
});

describe("CLA check", () => {
  it("accepts only the sentence itself", () => {
    expect(isSigning(` ${SIGN_PHRASE.toLowerCase()}.\r\n`)).toBe(true);
    for (const s of [`I don't think ${SIGN_PHRASE}`, `> ${SIGN_PHRASE}\nwhat is this?`, "", null])
      expect(isSigning(s), String(s)).toBe(false);
  });

  it("asks the PR author and every commit author, not the owner or bots", () => {
    const r = contributors({ user: lan }, [commit(lan), commit(minh), commit(owner), commit(bot), commit(null)], owner.id);
    expect(r).toEqual({
      people: [
        { id: 2, login: "lan" },
        { id: 3, login: "minh" },
      ],
      unlinked: ["abcdef1"],
    });
    expect(contributors({ user: owner }, [commit(null)], owner.id)).toEqual({ people: [], unlinked: [] });
  });

  it("new contributor: one comment, pending; signing stores it, updates the comment, passes; the next PR passes at once", async () => {
    expect(await opened()).toEqual({ ok: false, missing: ["lan"], unlinked: [] });
    await opened(); // another push
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toContain("@lan");
    expect((await says(lan, "what is this?")).ok).toBe(false);
    expect((await says(lan, SIGN_PHRASE)).ok).toBe(true);
    expect(stored()).toMatchObject([{ id: 2, login: "lan", pr: 7, claSha: "cla1" }]);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toContain("has signed");
    expect(gh.statuses.map((s) => s.state)).toEqual(["pending", "pending", "pending", "success"]);

    gh.comments = [];
    expect((await opened()).ok).toBe(true);
    expect(gh.comments).toEqual([]);
  });

  it("nobody signs for someone else, and one signature is not enough for two authors", async () => {
    gh.commits = [commit(lan), commit(minh)];
    expect((await says({ id: 4, login: "stranger" }, SIGN_PHRASE)).missing).toEqual(["lan", "minh"]);
    expect(gh.file).toBeNull();
    expect((await says(lan, SIGN_PHRASE)).missing).toEqual(["minh"]);
  });

  it("Dependabot and the owner need nothing", async () => {
    for (const u of [bot, owner]) {
      gh.author = u;
      gh.commits = [commit(u)];
      expect((await opened()).ok).toBe(true);
    }
    expect(gh.comments).toEqual([]);
  });

  it("keeps a signature stored by another run at the same moment", async () => {
    gh.branch = true;
    gh.conflicts = 1;
    expect((await says(lan, SIGN_PHRASE)).ok).toBe(true);
    expect(stored().map((s) => s.login)).toEqual(["other", "lan"]);
  });

  it("does not pass when authors cannot be checked, and never overwrites an unreadable file", async () => {
    gh.file = JSON.stringify({ version: 1, signatures: [{ id: 2 }] });
    gh.commits = [commit(null)];
    expect((await opened()).unlinked).toEqual(["abcdef1"]);
    gh.commits = [commit(lan)];
    gh.count = 300;
    expect((await opened()).ok).toBe(false);
    gh.file = "{}";
    await expect(says(lan, SIGN_PHRASE)).rejects.toThrow('no "signatures" list');
    expect(gh.file).toBe("{}");
  });
});
