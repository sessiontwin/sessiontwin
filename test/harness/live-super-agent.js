/**
 * The live proof: a Super Agent causes a real Claude Code session to run.
 *
 * `super-agent-run.js` proves the management chain on real handler code with a
 * scripted worker. This proves the one link that harness explicitly does not:
 * that the mission the Super Agent created is picked up by `morning`, executed
 * by a governed `stwin` participant — an actual `claude` process on this
 * machine — governed effect by governed effect, judged by an independent
 * verifier, and reported back so the objective closes on that verdict.
 *
 * Nothing about the chain is simulated. What is local is the CLOUD: the Company
 * OS functions run in this process against the harness store, behind a real HTTP
 * server on 127.0.0.1, because deploying is the founder's decision and not this
 * script's. `morning` does not know the difference — it speaks the same
 * `/api/functions/report` it speaks to production, over a socket, with a bearer
 * token it resolved from its own credential store.
 *
 * PRECONDITIONS (checked, and refused loudly rather than skipped):
 *   · `claude` installed and logged in
 *   · `deno`, `node`, `git`
 *   · STWIN_ALLOW_SAME_UID_PARTICIPANT=1 — this host has no `stwin-agent` OS user
 *
 * A live run costs real tokens and takes about a minute and a half.
 *
 *   deno run -A test/harness/live-super-agent.js
 *
 * ── THE REPOSITORY ROW (2026-09-17, docs/open/DECISIONS-2026-09-06.md #5) ────
 *
 * This harness had been failing 13 checks, all cascading from one refusal:
 *
 *     {"type":"delegate","ok":false,"reason":"no_repo",
 *      "error":"No repository is bound to this work..."}
 *
 * The product grew a `no_repo` refusal — `resolveManagedRepo` in
 * base44/shared/enqueue-machine-mission.js binds a delegation to the
 * workspace's ONE active Repository row, and refuses before spending a run
 * when there is none — and this harness never seeded one. `super-agent-run.js`
 * does (`seedRepository(wsId, REPO)`), so the refusal here was STRUCTURAL: no
 * live run could have passed whatever the worker did.
 *
 * It now seeds the row, and the row must name the repository the way `morning`
 * will poll for it, or the machine claim is refused as a repo mismatch instead.
 * `morning/lib/repo.js:resolveRepoIdentity` reads `git remote get-url origin`
 * and takes the last two path segments as `owner/name`; with no remote it
 * falls back to the directory's basename, a one-part id the funnel refuses
 * ("repo is required for machine_queue missions (owner/name)"). So the scratch
 * repo gets a bare local origin at `<scratch>/origin/rounding.git` — no
 * network, nothing outside the scratch dir — which morning reads as
 * `origin/rounding`, and that is the string seeded. The live run cross-checks
 * the string against morning's own answer before the tick.
 *
 * WHY IT STAYS OUT OF THE GATE (test/a-harness-nobody-runs-is-not-a-gate.test.js
 * EXCLUDED): the remaining reasons are the ones that were always true — it
 * spends real model tokens, spawns a real `claude` process, and borrows
 * `~/.morning/cloud.json`. None of that belongs in an unattended run.
 *
 * WHAT CAN RUN UNATTENDED is everything up to the worker, and now does:
 *
 *   LIVE_SUPER_AGENT_DRY_RUN=1 deno run -A test/harness/live-super-agent.js
 *
 * stands up the fake plane, seeds the company and the repository, creates the
 * scratch repo, states the objective and runs the tick — and stops right after
 * the delegate, before anything costs money or touches a credential store.
 * `claude` is not required for it. `test/the-live-proof-seeds-the-repository-
 * it-needs.test.js` runs it and requires the delegate to succeed, and runs it
 * once more with LIVE_SUPER_AGENT_DRY_RUN_UNSEEDED=1 (dry run only) and
 * requires the `no_repo` refusal back — so the seeding is proved load-bearing
 * in both directions, against the fake plane only.
 *
 * NOT VERIFIED LIVE: whether a real `morning watch` claims and completes the
 * mission with the bound repo. That costs tokens and is the founder's to spend.
 */
import { registerFunction, reset, setUser, rules, seedWorkspace, seedRepository, dump } from "./base44-fake.js";

/* Dry run: everything up to the delegate, on the fake plane, no `claude`, no
 * tokens, no ~/.morning. See the header. */
const DRY_RUN = Deno.env.get("LIVE_SUPER_AGENT_DRY_RUN") === "1";
/* The control for the dry run's test: skip the repository row and expect the
 * structural refusal back. Refused outside a dry run — a live run without the
 * row would spend nothing but would also prove nothing. */
const UNSEEDED = Deno.env.get("LIVE_SUPER_AGENT_DRY_RUN_UNSEEDED") === "1";
if (UNSEEDED && !DRY_RUN) {
  console.log("LIVE_SUPER_AGENT_DRY_RUN_UNSEEDED is a dry-run control only. Refusing.");
  Deno.exit(2);
}

const ROOT = new URL("../../", import.meta.url);
// morning is packages/morning of this repository since 2026-10-30 (bin/packages.mjs).
const MORNING_BIN = decodeURIComponent(new URL("packages/morning/bin/morning.js", ROOT).pathname);

let bad = 0;
const ck = (l, ok, d = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${l}${d ? ` — ${d}` : ""}`);
  if (!ok) bad++;
};
const step = (t) => console.log(`\n── ${t} ${"─".repeat(Math.max(0, 58 - t.length))}`);

async function sh(cmd, args, { cwd, env } = {}) {
  const p = new Deno.Command(cmd, {
    args,
    cwd,
    env,
    stdout: "piped",
    stderr: "piped",
  });
  const { code, stdout, stderr } = await p.output();
  return {
    code,
    out: new TextDecoder().decode(stdout),
    err: new TextDecoder().decode(stderr),
  };
}

/* ── preconditions ─────────────────────────────────────────────────────────── */

step(DRY_RUN ? "preconditions (DRY RUN — no claude, no tokens, no ~/.morning)" : "preconditions");
for (const bin of DRY_RUN ? ["node", "git"] : ["claude", "node", "git"]) {
  const r = await sh("which", [bin]).catch(() => ({ code: 1 }));
  ck(`${bin} on PATH`, r.code === 0, r.out?.trim() ?? "");
}
if (bad) {
  console.log("\nFAILED — cannot run a live proof without the real tools.\n");
  Deno.exit(1);
}

/* ── the local cloud ───────────────────────────────────────────────────────── */

for await (const f of Deno.readDir(new URL("base44/entities/", ROOT))) {
  if (!f.name.endsWith(".json")) continue;
  rules.set(
    f.name.replace(".json", ""),
    JSON.parse(await Deno.readTextFile(new URL(`base44/entities/${f.name}`, ROOT))).rls ?? {},
  );
}

const H = new Map();
const realServe = Deno.serve;
for (const n of ["workspace", "report", "advance", "verify"]) {
  const c = [];
  Deno.serve = (h) => { c.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`base44/functions/${n}/entry.js`, ROOT).href + `?v=live-${n}`);
  Deno.serve = realServe;
  H.set(n, c[0]);
  registerFunction(n, c[0]);
}
Deno.serve = realServe;

const ALICE = { email: "alice@example.com", id: "u1", role: "user", full_name: "Alice" };
setUser(ALICE);
reset();
Deno.env.set(
  "STWIN_SIGNING_JWK",
  JSON.stringify(await crypto.subtle.exportKey(
    "jwk",
    (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])).privateKey,
  )),
);
Deno.env.set("ALLOW_OPEN_INTERNAL", "1");
Deno.env.set("GIT_TOKEN_ENCRYPTION_SECRET", Deno.env.get("GIT_TOKEN_ENCRYPTION_SECRET") ?? "harness-git-token-secret");
Deno.env.set("NODE_ENV", "test");

const call = async (n, b, u = ALICE, extraHeaders = {}) => {
  const r = await H.get(n)(new Request(`http://fn/${n}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": JSON.stringify(u), ...extraHeaders },
    body: JSON.stringify(b),
  }));
  return { status: r.status, body: await r.json() };
};
const tick = () => call("advance", { cron_secret: "" }, null);

step("serving the Company OS on 127.0.0.1");
const PORT = 8919 + Math.floor(Math.random() * 400);
const server = realServe({ port: PORT, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
  const name = new URL(req.url).pathname.split("/").pop();
  const handler = H.get(name);
  if (!handler) return new Response(JSON.stringify({ error: "no such function" }), { status: 404 });
  // No `x-user`: a machine call must authenticate with its bearer token or not
  // at all. This is exactly what production gives `morning`.
  return handler(new Request(`http://fn/${name}`, {
    method: "POST",
    headers: req.headers,
    body: await req.text(),
  }));
});
const API_BASE = `http://127.0.0.1:${PORT}/api/functions`;
ck("local Company OS listening", true, API_BASE);

/* ── the company ───────────────────────────────────────────────────────────── */

step("a real company: linked machine + one hired engineer");
const wsId = seedWorkspace(ALICE, { plan: "pro" });
const tok = await call("workspace", { action: "create_cli_token", workspace_id: wsId });
ck("CLI token minted", Boolean(tok.body.token), tok.body.error ?? "");

const hire = await call("workspace", {
  action: "hire_agent",
  workspace_id: wsId,
  display_name: "Claude",
  department_id: "engineering",
  role_title: "Lead Engineer",
  executor_uri: "cli://claude-code",
  auto_dispatch: false,
  hire_request_id: "live-hire-1",
});
const agentId = hire.body.agent?.id ?? null;
ck("AI Employee hired", Boolean(agentId), hire.body.error ?? "");

/* ── the work: a real repo with a real failing test ────────────────────────── */

step("a scratch repo with a genuinely failing test");
/**
 * The scratch repo lives under $HOME, NOT under the OS temp dir, and that is a
 * finding rather than a preference.
 *
 * `Deno.makeTempDir()` returns `/var/folders/…` on macOS, but `/var` is a
 * symlink to `/private/var`, so Claude Code reports its cwd as `/private/var/…`.
 * `.stwin/hooks/pre-tool.mjs` compares the repo it was installed for against the
 * repo it is invoked in with `resolve()`, which does not resolve symlinks — the
 * two strings differ, the hook decides it is governing somebody else's tree, and
 * it FAILS OPEN. Measured: 0 EffectProposed for a session that really did edit
 * files, and every Bash call then bounced off Claude Code's own permission
 * prompt ("This command requires approval") because nothing had authorised it.
 *
 * That is a genuine governance hole in `stwin` on macOS temp paths and it is
 * written up in the report; this script simply does not stand on it.
 */
const scratch = await Deno.makeTempDir({
  dir: Deno.env.get("HOME"),
  prefix: ".stwin-live-proof-",
});

await Deno.writeTextFile(`${scratch}/package.json`, JSON.stringify({
  name: "rounding", version: "1.0.0", type: "module",
  scripts: { test: "node --test" },
}, null, 2));
await Deno.writeTextFile(`${scratch}/rounding.js`, `/** Round a money amount to cents. */
export function roundCents(amount) {
  // BUG: truncates instead of rounding, so 1.005 becomes 1.00 and not 1.01.
  return Math.floor(amount * 100) / 100;
}
`);
await Deno.writeTextFile(`${scratch}/rounding.test.js`, `import { test } from "node:test";
import assert from "node:assert/strict";
import { roundCents } from "./rounding.js";

test("rounds a half cent up", () => {
  assert.equal(roundCents(1.005), 1.01);
});

test("leaves an exact amount alone", () => {
  assert.equal(roundCents(2.5), 2.5);
});
`);
await sh("git", ["init", "-q"], { cwd: scratch });
await sh("git", ["config", "user.email", "live@example.com"], { cwd: scratch });
await sh("git", ["config", "user.name", "Live Harness"], { cwd: scratch });
await sh("git", ["add", "-A"], { cwd: scratch });
await sh("git", ["commit", "-qm", "rounding: initial (failing)"], { cwd: scratch });

const pre = await sh("npm", ["test"], { cwd: scratch });
ck("the test really fails before the agent touches it", pre.code !== 0, `exit ${pre.code}`);

/* ── the repository the work is bound to ───────────────────────────────────── */

step("the company has ONE repository connected, named the way morning polls for it");
/* A bare local origin, so the scratch repo has an `owner/name` identity without
 * a network or a real remote. morning reads the last two path segments of the
 * origin URL: <scratch>/origin/rounding.git → `origin/rounding`. */
const originDir = `${scratch}/origin/rounding.git`;
await Deno.mkdir(originDir, { recursive: true });
await sh("git", ["init", "-q", "--bare", originDir]);
await sh("git", ["remote", "add", "origin", originDir], { cwd: scratch });
const REPO_ID = "origin/rounding";
const originUrl = await sh("git", ["remote", "get-url", "origin"], { cwd: scratch });
ck("scratch repo has an origin morning can name", originUrl.code === 0 && originUrl.out.trim() === originDir);

if (!DRY_RUN) {
  /* The live cross-check: the string seeded below must be the string morning
   * will poll with, read from morning's own resolver, not re-derived here. */
  const asked = await sh("node", [
    "--input-type=module", "-e",
    "const m = await import(process.argv[1]); console.log(m.resolveRepoIdentity(process.argv[2]));",
    new URL("packages/morning/lib/repo.js", ROOT).href, scratch,
  ]);
  ck("morning names the scratch repo the same way", asked.code === 0 && asked.out.trim() === REPO_ID,
    asked.code === 0 ? `morning says ${JSON.stringify(asked.out.trim())}` : asked.err.trim().slice(0, 300));
}

if (UNSEEDED) {
  console.log(`  ⚠ UNSEEDED control: no Repository row — the delegate below is expected to refuse with no_repo`);
} else {
  seedRepository(wsId, REPO_ID);
  const rows = dump("Repository").filter((r) => r.workspace_id === wsId && r.status === "active");
  ck("exactly one active Repository row, so the manager binds it without choosing", rows.length === 1
    && rows[0].full_name === REPO_ID, JSON.stringify(rows.map((r) => r.full_name)));
}

/* ── the founder states an outcome, and stops ──────────────────────────────── */

step("the founder states an objective — and does nothing else");
const created = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Fix roundCents in rounding.js so half a cent rounds up, and keep the suite green.",
  target: "npm test passes",
  department_id: "engineering",
  plan: [{
    title: "Fix roundCents",
    goal: "In this repository, rounding.js exports roundCents(amount). It truncates instead of rounding, "
      + "so roundCents(1.005) returns 1.00 when it must return 1.01. Fix the implementation in rounding.js "
      + "so both tests in rounding.test.js pass. Run `npm test` to confirm, then commit the fix.",
    done_when: "npm-test",
  }],
});
const objId = created.body.objective?.id ?? null;
ck("objective created", Boolean(objId), created.body.error ?? "");
ck("nothing has run yet", created.body.objective?.mission_ids?.length === 0);

/* ── the tick delegates ────────────────────────────────────────────────────── */

step("the cron tick: the Super Agent delegates");
const t1 = await tick();
const m1 = (t1.body.super_agents?.managed || []).find((m) => m.objective === objId);
ck("Super Agent managed the objective", Boolean(m1), JSON.stringify(t1.body).slice(0, 200));
const delegated = (m1?.applied || []).find((a) => a.type === "delegate");
if (UNSEEDED) {
  /* The control. Without the row the product must refuse, by name, and must
   * not have created a mission. A control that passed with a mission created
   * would mean the seeding above is decoration. */
  ck("UNSEEDED control: the delegate refused with no_repo", delegated?.ok === false && delegated?.reason === "no_repo",
    JSON.stringify(delegated ?? {}));
  /* Hiring wrote one `hire_charter` mission; that is the employee's, not the
   * objective's. The refusal must have created nothing for THIS objective. */
  const forObjective = dump("Mission").filter((m) => m.objective_id === objId || m.kind === "machine_queue");
  ck("UNSEEDED control: no mission was created for the objective", forObjective.length === 0,
    JSON.stringify(forObjective.map((m) => ({ id: m.id, kind: m.kind }))));
  await server.shutdown().catch(() => {});
  await Deno.remove(scratch, { recursive: true }).catch(() => {});
  console.log(`\n${bad ? "FAILED" : "CONTROL HELD"} — without a Repository row the delegate refuses (${bad} failures)\n`);
  Deno.exit(bad ? 1 : 0);
}
ck("it delegated", delegated?.ok === true, JSON.stringify(delegated ?? {}));
ck("not refused for no_repo — the repository row is bound", delegated?.reason !== "no_repo");
const missionId = delegated?.mission_id;
ck("to the hired employee", delegated?.agent_id === agentId);
const boundMission = dump("Mission").find((m) => m.id === missionId);
ck("the mission names the repository morning will poll as", boundMission?.repo === REPO_ID,
  JSON.stringify(boundMission?.repo ?? null));
const contract = dump("Contract").find((c) => c.mission_id === missionId);
// The contract stores the verifier NAME, never a command — `morning` resolves
// `npm-test` against its own local vocabulary before anything reaches a shell.
ck("with npm-test as the frozen definition of done (a name, not a command)",
  /Local verification: npm-test/.test(contract?.checks?.[0]?.description ?? ""),
  contract?.checks?.[0]?.description ?? "none");

if (DRY_RUN) {
  /* Everything past this line spends tokens, spawns `claude` and borrows
   * ~/.morning/cloud.json. The dry run stops here, with the delegate proved
   * against the fake plane and nothing outside the scratch dir touched. */
  await server.shutdown().catch(() => {});
  await Deno.remove(scratch, { recursive: true }).catch(() => {});
  console.log(`\n${bad ? "FAILED" : "DRY RUN OK"} — Super Agent delegated with a bound repository; the worker was NOT run (${bad} failures)\n`);
  console.log("UNVERIFIED by this run: that a real morning watch claims and completes it. That is `npm run live:super-agent`, on purpose.\n");
  Deno.exit(bad ? 1 : 0);
}

/* ── the real worker ───────────────────────────────────────────────────────── */

step("morning claims it and a governed claude session runs");

/**
 * The worker must run under the REAL $HOME, and this is the one uncomfortable
 * thing in this script, so it is stated plainly.
 *
 * A temp HOME was tried first and it fails for a specific reason: Claude Code's
 * Max login lives in the macOS Keychain and does not resolve under a different
 * HOME, even with ~/.claude symlinked (measured: "Not logged in · Please run
 * /login", twice, and the runtime correctly abandoned the mission). So the
 * governed participant gets the operator's real home, exactly as it does on a
 * normal `morning watch`.
 *
 * `morning` reads its link from ~/.morning, which is where the founder's real
 * production link lives. So this script BORROWS that one file and puts it back:
 *
 *   · `cloud.json` is copied aside and restored in a finally, and again on
 *     SIGINT/SIGTERM. The backup path is printed before anything is written, so
 *     a hard kill leaves a one-command recovery visible in the transcript.
 *   · The bearer token goes to `cli.token.<harness-workspace-id>`, a NEW file
 *     whose name cannot collide with the founder's, and it is deleted after.
 *   · MORNING_CREDENTIAL_STORE=file keeps the Keychain untouched.
 *   · Claim state is keyed by a hash of the scratch repo path, so it cannot
 *     collide with a real repo's claim either.
 */
const realHome = Deno.env.get("HOME");
const morningDir = `${realHome}/.morning`;
const cloudJson = `${morningDir}/cloud.json`;
const cloudBackup = `${scratch}/cloud.json.borrowed`;
const tokenFile = `${morningDir}/cli.token.${wsId}`;

await Deno.mkdir(morningDir, { recursive: true });
let hadCloudJson = false;
try {
  await Deno.copyFile(cloudJson, cloudBackup);
  hadCloudJson = true;
  console.log(`  ⛨ borrowed ${cloudJson}\n    backup: ${cloudBackup}`);
} catch {
  console.log(`  ⛨ no existing ${cloudJson} — nothing to borrow`);
}

const restoreMorning = () => {
  try {
    if (hadCloudJson) Deno.copyFileSync(cloudBackup, cloudJson);
    else Deno.removeSync(cloudJson);
  } catch { /* nothing to restore */ }
  try { Deno.removeSync(tokenFile); } catch { /* already gone */ }
};
for (const sig of ["SIGINT", "SIGTERM"]) {
  Deno.addSignalListener(sig, () => { restoreMorning(); Deno.exit(130); });
}
// And on ANY exit, including an unexpected throw below. `restoreMorning` is
// idempotent, so the explicit call at the end and this one cannot fight.
globalThis.addEventListener("unload", restoreMorning);

await Deno.writeTextFile(cloudJson, `${JSON.stringify({
  workspace_id: wsId,
  api_base: API_BASE,
  plan: "pro",
  plan_checked_at: new Date().toISOString(),
  token_prefix: `${String(tok.body.token).slice(0, 12)}…`,
  linked_at: new Date().toISOString(),
  token_expires_at: null,
  credential_store: "file",
}, null, 2)}\n`);
await Deno.writeTextFile(tokenFile, `${tok.body.token}\n`, { mode: 0o600 });

const workerEnv = {
  ...Deno.env.toObject(),
  MORNING_CREDENTIAL_STORE: "file",
  MORNING_ALLOW_OS_CLAIMS: "1",
  STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
};

console.log("  (a live Claude Code session — this takes about 80 seconds)\n");
const started = Date.now();
const watch = await sh("node", [MORNING_BIN, "watch", "--once", "--repo", scratch], {
  cwd: scratch,
  env: workerEnv,
});
const secs = ((Date.now() - started) / 1000).toFixed(0);
console.log(watch.out.split("\n").map((l) => `    ${l}`).join("\n"));
if (watch.err.trim()) console.log(`    stderr: ${watch.err.trim().slice(0, 2000)}`);
ck(`morning watch completed (${secs}s)`, watch.code === 0, `exit ${watch.code}`);

/* ── the evidence ──────────────────────────────────────────────────────────── */

step("evidence");
const post = await sh("npm", ["test"], { cwd: scratch });
ck("the test now passes — a real file on disk was really changed", post.code === 0, `exit ${post.code}`);

const diff = await sh("git", ["log", "--oneline", "-5"], { cwd: scratch });
console.log(`    git log:\n${diff.out.split("\n").filter(Boolean).map((l) => `      ${l}`).join("\n")}`);

const ledger = await Deno.readTextFile(`${scratch}/.stwin/events.jsonl`).catch(() => "");
const events = ledger.split("\n").filter(Boolean).map((l) => {
  try { return JSON.parse(l); } catch { return null; }
}).filter(Boolean);
const count = (t) => events.filter((e) => (e.type || e.event) === t).length;
console.log(`    ledger events: ${events.length}`);
for (const t of ["EffectProposed", "EffectDenied", "EffectAuthorized", "VerificationVerdict", "MissionCompleted"]) {
  const n = count(t);
  if (n) console.log(`      ${t}: ${n}`);
}
ck("the runtime governed real effects", count("EffectProposed") > 0, `${count("EffectProposed")} proposed`);
ck("an independent verifier produced a verdict", count("VerificationVerdict") > 0);

const steps = dump("Step").filter((s) => s.mission_id === missionId);
const snapStep = steps.find((s) => s.payload?.runtime_snapshot?.schema === "stwin.report.v1");
ck("the runtime snapshot reached the cloud", Boolean(snapStep), `${steps.length} steps synced`);
ck("the snapshot says verified", snapStep?.payload?.runtime_snapshot?.verified === true,
  JSON.stringify(snapStep?.payload?.runtime_snapshot ?? {}).slice(0, 200));
const verdict = dump("Verdict").find((v) => v.mission_id === missionId);
ck("a Verdict row exists", Boolean(verdict), verdict ? `passed=${verdict.passed}` : "none");
ck("the verifier is not the executor", verdict && verdict.verifier !== verdict.executor,
  `${verdict?.verifier} vs ${verdict?.executor}`);

/* ── the objective closes on that verdict ──────────────────────────────────── */

step("the tick closes the objective on the verdict");
const t2 = await tick();
const m2 = (t2.body.super_agents?.managed || []).find((m) => m.objective === objId);
ck("objective ACHIEVED", m2?.status === "achieved", `${m2?.status} ${m2?.blocked_reason ?? ""}`);
const objRow = dump("Objective").find((o) => o.id === objId);
console.log(`    evidence on the objective:`);
for (const e of objRow?.evidence ?? []) console.log(`      ${e.type} ${e.id ?? ""} — ${e.detail ?? ""}`);

const os = await call("workspace", { action: "os", workspace_id: wsId });
ck("nothing was escalated to the founder", (os.body.judgment?.count ?? 0) === 0, String(os.body.judgment?.count));

/* ── clean up ──────────────────────────────────────────────────────────────── */

restoreMorning();
console.log(`  ⛨ restored ${cloudJson}`);
await server.shutdown().catch(() => {});
await Deno.remove(scratch, { recursive: true }).catch(() => {});

console.log(`\n${bad ? "FAILED" : "LIVE-PROVEN"} — Super Agent → real worker → verdict → outcome (${bad} failures)\n`);
Deno.exit(bad ? 1 : 0);
