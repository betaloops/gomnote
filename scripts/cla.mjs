/**
 * The CLA check (.github/workflows/cla.yml): who wrote the PR's commits, who has signed, and the commit status "CLA".
 * Runs on GitHub with a write token, also for PRs from forks: it reads the PR through the API only and treats every
 * name and comment in it as data. `runCla` takes the API as a function, so tests run without GitHub.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const SIGN_PHRASE = "I have read the CLA Document and I hereby sign the CLA";
export const BRANCH = "cla-signatures";
export const FILE = "signatures/cla.json";
const MARKER = "<!-- cla-check -->";
/** GitHub lists at most 250 commits of a PR: above that some authors would go unseen. */
const MAX_COMMITS = 250;

const fold = (s) => s.trim().replace(/\s+/g, " ").replace(/\.$/, "").toLowerCase();
export const isSigning = (body) => fold(body ?? "") === fold(SIGN_PHRASE);

/**
 * People who must have signed: the PR's author and the author of every commit. The repo owner and bots need no CLA.
 * `unlinked`: commits whose email belongs to no GitHub account, so nobody can sign for them (the owner's own PRs excepted).
 */
export function contributors(pr, commits, ownerId) {
  const people = new Map();
  const unlinked = [];
  for (const u of [pr.user, ...commits.map((c) => c.author ?? c)]) {
    if (u?.sha) {
      if (pr.user.id !== ownerId) unlinked.push(u.sha.slice(0, 7));
    } else if (u.id !== ownerId && u.type !== "Bot") people.set(u.id, { id: u.id, login: u.login });
  }
  return { people: [...people.values()], unlinked };
}

export function message({ missing, unlinked, tooMany, claUrl }) {
  if (!missing.length && !unlinked.length && !tooMany)
    return `${MARKER}\nEveryone in this pull request has signed the [CLA](${claUrl}). Thank you!`;
  const out = [MARKER];
  if (missing.length)
    out.push(
      `Thank you for the contribution! Before it can be merged, please read the [Contributor License Agreement](${claUrl}) and sign it by posting this exact sentence as a comment here:`,
      `> ${SIGN_PHRASE}`,
      `Still to sign: ${missing.map((p) => `@${p.login}`).join(", ")}`,
    );
  if (unlinked.length)
    out.push(
      `These commits use an email that belongs to no GitHub account: ${unlinked.join(", ")}. Add the email to your account, or change the commit author, then push again.`,
    );
  if (tooMany)
    out.push(`This pull request has more than ${MAX_COMMITS} commits, so not every author can be checked. Please split or squash it.`);
  return out.join("\n\n");
}

/** Signatures file on its branch; `sha` is needed to replace it. An unreadable file throws: never overwritten. */
async function readSignatures(api, repo) {
  const r = await api("GET", `${repo}/contents/${FILE}?ref=${BRANCH}`, undefined, [404]);
  if (!r) return { list: [], sha: undefined };
  const data = JSON.parse(Buffer.from(r.content, "base64").toString("utf8"));
  if (!Array.isArray(data.signatures)) throw new Error(`${FILE}: no "signatures" list`);
  return { list: data.signatures, sha: r.sha };
}

async function ensureBranch(api, repo, defaultBranch) {
  if (await api("GET", `${repo}/git/ref/heads/${BRANCH}`, undefined, [404])) return;
  const head = await api("GET", `${repo}/git/ref/heads/${defaultBranch}`);
  await api("POST", `${repo}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha: head.object.sha }, [422]); // 422: just created by another run
}

async function addSignature(api, repo, defaultBranch, signature) {
  await ensureBranch(api, repo, defaultBranch);
  for (let i = 0; i < 5; i++) {
    const { list, sha } = await readSignatures(api, repo);
    if (list.some((s) => s.id === signature.id)) return;
    const content = Buffer.from(`${JSON.stringify({ version: 1, signatures: [...list, signature] }, null, 2)}\n`).toString("base64");
    const body = { message: `CLA signed by ${signature.login} (#${signature.pr})`, branch: BRANCH, content, sha };
    if (await api("PUT", `${repo}/contents/${FILE}`, body, [409, 422])) return; // refused: another signature came first, read again
  }
  throw new Error("could not store the signature");
}

async function pages(api, path) {
  const all = [];
  for (let page = 1; ; page++) {
    const r = await api("GET", `${path}?per_page=100&page=${page}`);
    all.push(...r);
    if (r.length < 100) return all;
  }
}

export async function runCla(event, api, now = () => new Date().toISOString()) {
  const repo = `/repos/${event.repository.full_name}`;
  const { default_branch: main, html_url: url, owner } = event.repository;
  const number = event.pull_request?.number ?? event.issue.number;
  const pr = await api("GET", `${repo}/pulls/${number}`);
  const { people, unlinked } = contributors(pr, await pages(api, `${repo}/pulls/${number}/commits`), owner.id);
  const tooMany = pr.commits > MAX_COMMITS;

  const signed = new Set((await readSignatures(api, repo)).list.map((s) => s.id));
  const c = event.comment;
  if (c && isSigning(c.body) && !signed.has(c.user.id) && people.some((p) => p.id === c.user.id)) {
    const cla = await api("GET", `${repo}/contents/.github/CLA.md?ref=${main}`); // which text was signed
    const signature = { id: c.user.id, login: c.user.login, pr: number, comment: c.html_url, signedAt: now(), claSha: cla.sha };
    await addSignature(api, repo, main, signature);
    signed.add(c.user.id);
  }

  const missing = people.filter((p) => !signed.has(p.id));
  const ok = !missing.length && !unlinked.length && !tooMany;
  const claUrl = `${url}/blob/${main}/.github/CLA.md`;
  const body = message({ missing, unlinked, tooMany, claUrl });
  const old = (await pages(api, `${repo}/issues/${number}/comments`)).find((x) => x.user?.type === "Bot" && x.body?.startsWith(MARKER));
  if (old && old.body !== body) await api("PATCH", `${repo}/issues/comments/${old.id}`, { body });
  if (!old && !ok) await api("POST", `${repo}/issues/${number}/comments`, { body });
  const description = ok ? "Signed, or not needed" : "Waiting: see the comment in the pull request";
  await api("POST", `${repo}/statuses/${pr.head.sha}`, {
    state: ok ? "success" : "pending",
    context: "CLA",
    description,
    target_url: claUrl,
  });
  return { ok, missing: missing.map((p) => p.login), unlinked };
}

/** GitHub's REST API. Statuses in `allowed` return null instead of throwing. */
async function github(method, path, body, allowed = []) {
  const res = await fetch(`${process.env.GITHUB_API_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
    body: body && JSON.stringify(body),
  });
  if (allowed.includes(res.status)) return null;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href)
  console.log(await runCla(JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")), github));
