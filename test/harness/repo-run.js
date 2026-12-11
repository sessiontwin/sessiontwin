/**
 * The whole loop, against a real repository, before any secret is stored.
 *
 * This runs `base44/functions/*​/entry.js` unmodified — the files that deploy —
 * with the SDK faked and GitHub real. A token is read from the environment for
 * the length of this process and written nowhere.
 *
 * What it proves is the thing that was missing until today. The worker is handed
 * the actual contents of a file in a real repository, and what it returns becomes
 * a branch, a commit and a pull request. Then it waits, because the verdict is
 * not ours to compute: GitHub Actions runs that repository's own tests, on its
 * own runners, on a clean checkout, and this only reads the answer.
 *
 *   GITHUB_TOKEN=$(gh auth token) deno run -A test/harness/repo-run.js
 */
import { registerFunction, reset, setAgentScript, setUser, rules, dump, seedWorkspace } from "./base44-fake.js";

const ROOT = new URL("../../", import.meta.url);
const REPO = Deno.env.get("DEMO_REPO") ?? "sessiontwin/sessiontwin-demo";
const PATH = "src/tax.js";

if (!Deno.env.get("GITHUB_TOKEN")) {
  console.error("GITHUB_TOKEN is not set. Try: GITHUB_TOKEN=$(gh auth token) deno run -A test/harness/repo-run.js");
  Deno.exit(2);
}

// Harness uses a real demo repo; allowlist that repo (or break-glass).
Deno.env.set("ALLOW_OPEN_INTERNAL", Deno.env.get("ALLOW_OPEN_INTERNAL") ?? "1");
Deno.env.set("GIT_TOKEN_ENCRYPTION_SECRET", Deno.env.get("GIT_TOKEN_ENCRYPTION_SECRET") ?? "harness-git-token-secret");
Deno.env.set("NODE_ENV", Deno.env.get("NODE_ENV") ?? "test");
if (!Deno.env.get("GITHUB_ALLOWED_REPOS") && Deno.env.get("ALLOW_ANY_GITHUB_REPO") !== "1") {
  Deno.env.set("GITHUB_ALLOWED_REPOS", REPO);
}

/** Drop stale sessiontwin/* branches so a prior run cannot make the next one look broken. */
async function cleanupBranches(repo) {
  const token = Deno.env.get("GITHUB_TOKEN");
  const res = await fetch(`https://api.github.com/repos/${repo}/branches?per_page=100`, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${token}`,
      "user-agent": "sessiontwin-e2e",
    },
  });
  if (!res.ok) return;
  const branches = await res.json();
  for (const b of branches) {
    if (!b.name.startsWith("sessiontwin/")) continue;
    await fetch(`https://api.github.com/repos/${repo}/git/refs/heads/${encodeURIComponent(b.name)}`, {
      method: "DELETE",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        authorization: `Bearer ${token}`,
        "user-agent": "sessiontwin-e2e",
      },
    });
  }
}

await cleanupBranches(REPO);

for await (const f of Deno.readDir(new URL("base44/entities/", ROOT))) {
  if (!f.name.endsWith(".json")) continue;
  const schema = JSON.parse(await Deno.readTextFile(new URL(`base44/entities/${f.name}`, ROOT)));
  rules.set(f.name.replace(".json", ""), schema.rls ?? {});
}

const NAMES = ["chat", "advance", "repo", "verify", "answer", "checkpoint", "audit", "tamper"];
const HANDLERS = new Map();
const realServe = Deno.serve;
for (const name of NAMES) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`base44/functions/${name}/entry.js`, ROOT).href + `?v=${name}`);
  Deno.serve = realServe;
  HANDLERS.set(name, captured[0]);
  registerFunction(name, captured[0]);
}

const USER = { email: "sam@example.com", id: "u1", role: "user", full_name: "Sam" };
setUser(USER);
const call = async (name, body) => {
  const res = await HANDLERS.get(name)(new Request(`http://fn/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": JSON.stringify(USER) },
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

/* The contract is written by the architect in production. Here it is fixed, so
   that what this run exercises is the repository loop and not the drafting. */
const CONTRACT = JSON.stringify({
  checks: [{ id: "ci", description: "the repository's own test suite passes", kind: "ci_passes" }],
  budget: { max_attempts: 3, max_steps: 40 },
});

/* The worker is a real model in production. Here it is scripted, because the
   claim under test is "a pull request is opened and CI decides", and a live
   model would make the run non-deterministic without making it more true. */
const FIXED = `Read src/tax.js and found the rounding happening per line.
Rewrote invoiceTotal to sum first and round once at the total.

\`\`\`js
/**
 * Invoice totals.
 */

/**
 * Total an invoice's line amounts, in dollars, rounded to cents.
 * @param {number[]} lines
 * @returns {number}
 */
export function invoiceTotal(lines) {
  // Sum first, round once. Rounding each line loses up to half a cent per line,
  // and the loss compounds with the number of lines.
  return Math.round(lines.reduce((sum, line) => sum + line, 0) * 100) / 100;
}
\`\`\``;

setAgentScript(async (agent) => (agent === "architect" ? CONTRACT : FIXED));

let failures = 0;
const check = (label, ok, detail = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

reset();
const workspaceId = seedWorkspace(USER);
Deno.env.set("STWIN_SIGNING_JWK", Deno.env.get("STWIN_SIGNING_JWK") ?? await (async () => {
  const p = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return JSON.stringify(await crypto.subtle.exportKey("jwk", p.privateKey));
})());

/* A run must start from the repository as it really is. The branch survives
   between runs and carries the previous run's fix, so the second run finds the
   file already correct, `writeFile` reports "unchanged" — correctly — and the
   loop has nothing to do. That is the harness leaking state, not the product
   failing, but it looks identical from the outside. */
console.log(`\n── the repository, before ──────────────────────────────────`);
const before = await call("repo", { action: "read", repo: REPO, path: PATH });
check("the real file was read", before.body.ok === true, `${before.body.lines} lines`);
check("it still has the bug", /Math\.round\(line \* 100\)/.test(before.body.content ?? ""), "rounds per line");

console.log(`\n── you ask for something ───────────────────────────────────`);
const started = await call("chat", {
  goal: `In ${REPO}, invoiceTotal rounds every line before summing, so sub-cent amounts vanish. Round once at the total instead.`,
  repo: REPO,
  path: PATH,
  workspace_id: workspaceId,
});
check("the mission started", started.body.ok === true, started.body.error ?? "");
const id = started.body.mission_id;
check("it names a real repository", Boolean(dump("Mission")[0]?.repo), REPO);

console.log(`\n── it works, and opens a pull request ──────────────────────`);
const t1 = await call("advance", { mission_id: id });
if (!dump("Mission")[0]?.pr_number) {
  console.log("     advance said:", JSON.stringify(t1.body).slice(0, 300));
  for (const s of dump("Step")) console.log(`     ${s.seq} [${s.kind}] ${String(s.title).slice(0, 60)} — ${String(s.detail ?? "").slice(0, 90)}`);
}
const m1 = dump("Mission")[0];
check("a branch was pushed", Boolean(m1.branch), m1.branch);
check("a pull request was opened", Boolean(m1.pr_number), m1.pr_url);
check("against a real commit", Boolean(m1.head_sha), m1.head_sha?.slice(0, 7));
console.log(`\n     ${m1.pr_url}\n`);

console.log(`── and now it waits, because the verdict is not ours ───────`);
let ci = null;
for (let i = 0; i < 22; i++) {
  const r = await call("repo", { action: "checks", repo: REPO, sha: m1.head_sha });
  ci = r.body;
  process.stdout.write(`\r     ${i * 10}s  ${ci.state}${" ".repeat(20)}`);
  if (ci.state === "passed" || ci.state === "failed") break;
  await wait(10000);
}
console.log("");
check("GitHub Actions ran", ci.state !== "none", `${ci.runs?.length ?? 0} checks`);
check("and it passed", ci.state === "passed", ci.state);

console.log(`\n── the mission closes on somebody else's verdict ───────────`);
for (let i = 0; i < 3 && dump("Mission")[0].status !== "completed"; i++) await call("advance", { mission_id: id });
const m2 = dump("Mission")[0];
check("the mission completed", m2.status === "completed", `status ${m2.status}`);
const v = dump("Verdict").at(-1);
check("on a CI verdict, not a computed one", v?.results?.[0]?.actual?.includes("passed"), v?.results?.[0]?.actual);
check("the verifier is not the executor", v && v.verifier !== v.executor, `${v?.executor} vs ${v?.verifier}`);

console.log(`\n── the ledger ─────────────────────────────────────────────`);
const a = await call("audit", { mission_id: id });
check("every step verifies under its key", a.body.ok === true, `${a.body.size} steps`);

console.log("\n" + "─".repeat(60));
console.log(failures === 0
  ? `ALL PASSED — an agent changed a real repository, and its own tests decided.\n     ${m1.pr_url}`
  : `${failures} FAILED`);
Deno.exit(failures === 0 ? 0 : 1);
