/**
 * STAGE 0, REHEARSED IN CODE: A STRANGER REACHES A VERIFIED MISSION.
 *
 * Launched by `scripts/stranger-journey-check.sh`, which owns the cluster (it
 * borrows one from `scripts/migrations-apply-check.sh` through ST_KEEP_CLUSTER,
 * exactly as `scripts/local-plane-check.sh` does). Run directly it refuses:
 * ST_PG_SOCK is not set and there is nothing to talk to.
 *
 * ── WHAT IS DIFFERENT FROM `scripts/local-plane/chain.js` ──────────────────
 *
 * chain.js proves the loop with the handlers called IN-PROCESS and the claim
 * made by the rig itself over a credential the rig seeded into the row. This
 * file proves the journey a stranger takes, and the parts it adds are the ones
 * chain.js stands in for:
 *
 *   · the handlers are served over a REAL HTTP socket on 127.0.0.1, so the
 *     worker is a separate OS process speaking the same `/functions/v1/<fn>`
 *     it speaks to production;
 *   · nobody is seeded into a company. The founder opens theirs by signing in
 *     (as a signup admin); the stranger is admitted only by the founder's
 *     `invite_signup`, opens THEIR OWN company by signing in, and is refused by
 *     the company door before that invite exists. The public `signup_status`
 *     judges no typed address (2026-10-07): it gives them, the founder and an
 *     address nobody invited one identical reply, and their admission is asked
 *     with THEIR OWN verified session once the invite has given them an account;
 *   · the machine credential is minted by the product's one minting door —
 *     `morning connect` (device code) approved by the stranger — never written
 *     into the row by this rig;
 *   · the worker is `node packages/morning/bin/morning.js watch --once`, a real
 *     process with its own $HOME, and the Verdict is written by the REAL
 *     `verify` handler when that worker calls it.
 *
 * The same loading trick chain.js uses is used here (intercept `Deno.serve`
 * while importing each handler; `./deno.json` remaps the supabase-js specifier
 * to `./plane-client.js`, which composes `scripts/local-plane/pg-supabase-client.js`).
 *
 * ── THE EXECUTOR, SAID BEFORE ANYTHING RUNS ────────────────────────────────
 *
 * The worker runs `morning watch --once --demo`: the mission's executor is
 * `cli://script`, and the participant is morning's own bundled scripted one
 * (`morning/demo/participant.js`, which fixes `divide()` in `src/math.py`).
 * Without --real, a REAL `claude` is NOT run: the default gate is free,
 * offline and deterministic, and every line of output says `executor:
 * scripted` so no reader can mistake it for a model run. Everything else — the
 * claim, the stwin-governed run, the clean-checkout verifier, the close and the
 * Verdict — is the real code.
 *
 * `--real` (ST_JOURNEY_REAL=1, set only by the script's --real): the mission's
 * executor is cli://claude-code and the worker runs `watch --once` WITHOUT
 * --demo, so a real `claude` does the work. The worker's $HOME is still this
 * mktemp's; what it is LENT of the operator's is one link — its
 * Library/Keychains to theirs, where `claude` resolves its own login — plus them
 * user NAME ($USER/LOGNAME), which that keychain lookup is keyed by. morning's
 * state goes to MORNING_HOME (morning/lib/paths.js), the ledger key, git's
 * global config and Claude Code's own ~/.claude stay in the mktemp. What is
 * lent, why, and what it does NOT stop (a same-uid participant can still READ
 * their files by absolute path) is in ./worker-env.js. Step 5 then checks, by
 * file NAME and link only (no token is read), that the credential this run
 * minted sits in MORNING_HOME — not in the worker's $HOME/.morning and not in
 * them ~/.morning — that the runtime keyed the ledger in the worker's $HOME,
 * and that the keychain link is the only thing in that $HOME pointing out of
 * the mktemp. Every line says `executor: REAL claude`, and the PASS line too.
 *
 * ── PLANTED DEFECTS (STRANGER_JOURNEY_PLANT) ───────────────────────────────
 *
 *   founder-credential  the FOUNDER approves the stranger's Mac, so the worker
 *                       holds a credential that belongs to the founder's
 *                       company. Expected: the product never hands the
 *                       stranger's mission to it — step 5 goes red.
 *   founder-repo        the stranger's mission is aimed at the FOUNDER's
 *                       registered repository. Expected: the plane refuses to
 *                       enqueue it — step 4 goes red.
 *   interventions-every-answer
 *                       the rig's own intervention count uses the definition
 *                       criterion 18 dropped on 2026-10-04 (every ANSWERED row,
 *                       Twin, policy and machine answers included). Expected:
 *                       it disagrees with the database's count once the control
 *                       rows are in — step 6 goes red. This one perturbs the
 *                       rig, not the product: it proves the interventions check
 *                       can fail at all.
 *
 * A planted run never prints PASS and exits 1 when the step it names went red.
 *
 * ── --hosted: NO MAC AT ALL (ST_JOURNEY_HOSTED=1, Company OS stage 2) ──────
 *
 * Set only by `scripts/stranger-journey-check.sh --hosted`, never with --real.
 * Steps 1, 2, 4 and 6 are the same checks; steps 3 and 5 change:
 *
 *   3  the user mints a hosted worker token with THEIR session
 *      (`mint_hosted_worker_token`); `morning connect` is never run and no
 *      device_code_* action is served. Worker A — `morning watch --hosted
 *      --demo`, long-running, its environment ./worker-env.js
 *      hostedWorkerEnvFor (SESSIONTWIN_WORKER_TOKEN, MORNING_API_BASE,
 *      MORNING_HOME, MORNING_MACHINE_LABEL, its own $HOME, no USER, no
 *      keychain link) — registers; the plane must call it hosted in
 *      environments.hosting, connection_health, list_environments and
 *      worker_pulse. SIGTERM, exit 0.
 *   5  worker B, the SAME env and MORNING_HOME — the restart — claims them
 *      mission under THEIR hosted token (every claim's bearer hashes to them
 *      token's token_hash), the real verify records PASS, the same machine
 *      identity survives, and no file in the worker's box holds the token.
 *
 * Its plants are a separate map (HOSTED_PLANTS), listed and accepted only
 * under --hosted:
 *
 *   hosted-founder-token   the FOUNDER mints the token the worker is given.
 *                          Expected: the stranger's mission is never claimed
 *                          by it — step 5 goes red at the claim.
 *   hosted-purpose-erased  after the mint the rig sets that row's purpose to
 *                          NULL. Expected: the plane does not call the worker
 *                          hosted — step 3 goes red on the hosting check.
 *
 * The container recipe in morning/deploy/, its image and a cloud host are
 * UNVERIFIED by this run: the worker is a local process. Every hosted run says
 * so in its trailer and its PASS line.
 *
 * ── EXIT ───────────────────────────────────────────────────────────────────
 *   0  every one of the six steps was measured and every check in it held
 *   1  a check failed, or a step was never reached (a skipped step is never 0)
 *   3  NOT_MEASURED — this machine lacks something the rig needs (morning)
 */

import { raw, rows, invited, stats } from "./plane-client.js";
import { linksOutside, lendClaudeLogin, macLayout, modelRepliesRecorded, realTrailer, workerEnvFor, KEYCHAIN_DIR } from "./worker-env.js";
import { filesContaining, hostedLayout, hostedWorkerEnvFor, HOSTED_MACHINE_LABEL } from "./worker-env.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";

/* --hosted: set by `scripts/stranger-journey-check.sh --hosted` only. Never inferred. */
const HOSTED = Deno.env.get("ST_JOURNEY_HOSTED") === "1";
const PLANT = Deno.env.get("STRANGER_JOURNEY_PLANT") || "";
const PLANTS = Object.freeze({
  "founder-credential": 5,
  "founder-repo": 4,
  "interventions-every-answer": 6,
});
/* The hosted journey's own plants — a separate map, so the Mac journey's list
 * (and what the script shows for it) is unchanged, and neither map's plant
 * runs against the other journey. */
const HOSTED_PLANTS = Object.freeze({
  "hosted-founder-token": 5,
  "hosted-purpose-erased": 3,
});
const ACTIVE_PLANTS = HOSTED ? HOSTED_PLANTS : PLANTS;
if (Deno.env.get("STRANGER_JOURNEY_LIST_PLANTS") === "1") {
  for (const k of Object.keys(ACTIVE_PLANTS)) console.log(k);
  Deno.exit(0);
}
if (PLANT && !(PLANT in ACTIVE_PLANTS)) {
  console.log(`✗ unknown STRANGER_JOURNEY_PLANT=${PLANT} — known: ${Object.keys(ACTIVE_PLANTS).join(", ")}`);
  Deno.exit(1);
}

const WORK = Deno.env.get("ST_JOURNEY_WORK") || "";
const MORNING_BIN = Deno.env.get("ST_JOURNEY_MORNING_BIN") || "";
/* --real: set by `scripts/stranger-journey-check.sh --real` only, after it saw
 * `claude auth status` answer 0. Never inferred from the machine. */
const REAL = Deno.env.get("ST_JOURNEY_REAL") === "1";
if (REAL && HOSTED) {
  console.log("✗ ST_JOURNEY_REAL and ST_JOURNEY_HOSTED together: the hosted gate runs the scripted executor only. Exit 2.");
  Deno.exit(2);
}
const CLAUDE_BIN = REAL ? (Deno.env.get("ST_JOURNEY_CLAUDE_BIN") || "") : "";
const REAL_HOME = REAL ? (Deno.env.get("ST_JOURNEY_REAL_HOME") || "") : "";
const REAL_USER = REAL ? (Deno.env.get("ST_JOURNEY_REAL_USER") || "") : "";
const EXECUTOR = REAL ? "cli://claude-code" : "cli://script";
const EXECUTOR_LABEL = REAL
  ? `REAL claude (${EXECUTOR}) at ${CLAUDE_BIN} — one run; n=1 says this path can close, not how often it does`
  : HOSTED
    ? "hosted worker (scripted executor) — morning watch --hosted --demo, cli://script. A real model run is NOT claimed by this output."
    : "scripted (morning --demo, cli://script). A real model run is NOT claimed by this output.";
if (!Deno.env.get("ST_PG_SOCK") || !WORK) {
  throw new Error("ST_PG_SOCK / ST_JOURNEY_WORK are not set — run scripts/stranger-journey-check.sh");
}

/* ── the office. The plane has had no built-in site since 2026-10-24
 * (`supabase/functions/_shared/site-origin.ts`): with SITE_URL unset,
 * invite_signup (step 1) and device_code_start (step 3) refuse
 * site_url_not_configured, as they must, and this gate was red at step 1 for
 * the rig's reason, not the product's. `scripts/stranger-journey-check.sh`
 * sets SITE_URL to a loopback office; anything that is not a loopback http
 * origin is refused here, before a step runs, so no link this plane builds can
 * name a hosted office. Nothing serves the office: steps 1 and 3 check that the
 * links the plane builds land on it, and never follow them. ─────────────── */
function originOf(u) {
  try { return new URL(String(u)).origin; } catch { return null; }
}
function loopbackOffice(v) {
  try {
    const u = new URL(String(v ?? ""));
    return u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ? u.origin : null;
  } catch {
    return null;
  }
}
const OFFICE = loopbackOffice(Deno.env.get("SITE_URL"));
if (!OFFICE) {
  throw new Error(`SITE_URL=${JSON.stringify(Deno.env.get("SITE_URL") ?? null)} is not a loopback http office — ` +
    "run scripts/stranger-journey-check.sh, which sets it");
}

const ROOT = new URL("../../../supabase/", import.meta.url);

/* ── no outbound network from the handlers. register_repo tries GitHub for a
 * public observation; here that attempt is refused and counted, and the
 * registration lands by name only, which is the handler's own fallback. ─── */
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (...args) => {
  outbound.push(String(args[0]?.url ?? args[0]));
  return Promise.reject(new Error(`stranger-journey: outbound fetch refused — ${args[0]?.url ?? args[0]}`));
};

/* ── the real handlers, unmodified ─────────────────────────────────────── */
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report", "verify"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve(), shutdown: async () => {} }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=stranger-journey");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

const RUN = crypto.randomUUID().slice(0, 8);
const FOUNDER = `founder-${RUN}@acme-founder.test`;
const STRANGER = `stranger-${RUN}@stranger-co.test`;
const NOBODY = `nobody-${RUN}@uninvited.test`;
const STRANGER_REPO = "stranger-co/ledger";
const FOUNDER_REPO = "acme/billing";

Deno.env.set("SUPABASE_URL", "http://local.plane.invalid");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "stranger-journey-no-hosted-project");
Deno.env.set("SIGNUP_ADMIN_EMAILS", FOUNDER);
Deno.env.set("INVITE_ONLY", "1");

/* ── the socket. Every request is logged with WHO asked (the bearer's kind,
 * never its value) so the claim can be shown to have come over HTTP from a
 * machine credential, not from this process. ───────────────────────────── */
const served = [];
const server = realServe({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
  const u = new URL(req.url);
  const m = u.pathname.match(/^\/functions\/v1\/([a-z-]+)\/?$/);
  let action = "";
  try { action = String((await req.clone().json())?.action || ""); } catch { /* not json */ }
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const who = bearer.startsWith("stwin_") ? "cli" : bearer.startsWith("stsa_") ? "svc"
    : bearer.includes("@") ? `user:${bearer}` : bearer ? "other" : "anon";
  if (!m || !H.has(m[1])) {
    served.push({ fn: u.pathname, action, who, status: 404 });
    return new Response(JSON.stringify({ error: "not served by the local plane" }), { status: 404 });
  }
  const res = await H.get(m[1])(req);
  served.push({
    fn: m[1], action, who, status: res.status,
    cliHash: bearer.startsWith("stwin_") ? await hashCliToken(bearer) : null,
    // A service token (a hosted worker's): its digest, never its value.
    svcHash: bearer.startsWith("stsa_") ? await hashServiceToken(bearer) : null,
  });
  return res;
});
const BASE = `http://127.0.0.1:${server.addr.port}/functions/v1`;

/** A browser call: the bearer is the signed-in person (the local plane's convention). */
async function api(fn, body, bearer) {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await realFetch(`${BASE}/${fn}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) });
  let out = {};
  try { out = await res.json(); } catch { out = { unreadable: true }; }
  return { status: res.status, body: out };
}

/* ── bookkeeping: six steps, each must be reached and must hold ─────────── */
const STEPS = {
  1: "the founder's company exists and the user invites a stranger",
  2: "the stranger signs up through the invite — not the founder",
  3: "the stranger's own company exists and onboarding's server half completes",
  4: "the stranger hires an employee and starts a machine mission on THEIR repo",
  5: "a real morning worker claims under THEIR credential and the real verify records the Verdict",
  6: "ownership, verdict, interventions, and the founder's blindness",
};
if (HOSTED) {
  STEPS[3] = "their company exists, and a hosted worker with no Mac registers as hosted";
  STEPS[5] = "the hosted worker restarts, claims under THEIR token, and the real verify records the Verdict";
}
const reached = new Set();
const failedIn = new Map();
let failures = 0;
const say = (s) => console.log(s);
const j = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
let current = 0;
function step(n) {
  current = n;
  reached.add(n);
  say(`\n── ${n}. ${STEPS[n]} ${"─".repeat(Math.max(2, 74 - STEPS[n].length))}`);
}
function check(label, ok, detail = "") {
  if (ok) {
    say(`  ✓ ${label}`);
  } else {
    failures += 1;
    failedIn.set(current, (failedIn.get(current) || 0) + 1);
    say(`  ✗ ${current}. ${label}${detail ? `\n      ${String(detail).slice(0, 600)}` : ""}`);
  }
  return Boolean(ok);
}
/** A step that cannot go on: the rest of the journey is UNMEASURED, never green. */
class Halt extends Error {}
function must(label, ok, detail) {
  if (!check(label, ok, detail)) throw new Halt(label);
}

async function sh(cmd, args, { cwd, env, input } = {}) {
  const c = new Deno.Command(cmd, {
    args, cwd, env, clearEnv: Boolean(env), stdin: input ? "piped" : "null", stdout: "piped", stderr: "piped",
  });
  const child = c.spawn();
  if (input) { const w = child.stdin.getWriter(); await w.write(new TextEncoder().encode(input)); await w.close(); }
  const o = await child.output();
  const dec = new TextDecoder();
  return { code: o.code, out: dec.decode(o.stdout), err: dec.decode(o.stderr) };
}

/* ── the worker's world: its own $HOME, a clean PATH, no inherited secrets ─
 * Built by ./worker-env.js, the one place, so the test runs it rather than
 * reading it. --real adds the operator's user NAME, MORNING_HOME, a same-uid
 * participant by name, and (below, once the home exists) ONE link: the
 * worker's Library/Keychains to theirs. Never them $HOME. */
const { mac: MAC, home: MAC_HOME, morningHome: MORNING_HOME, checkout: MAC_CHECKOUT } = macLayout(WORK);
/* --hosted: the box a hosted worker runs on, a sibling of the Mac's. */
const HOST = hostedLayout(WORK);
const CHECKOUT = HOSTED ? HOST.checkout : MAC_CHECKOUT;
const REMOTES = `${WORK}/remotes`;
const GIT_ID = {
  GIT_AUTHOR_NAME: "Stranger Co", GIT_AUTHOR_EMAIL: STRANGER,
  GIT_COMMITTER_NAME: "Stranger Co", GIT_COMMITTER_EMAIL: STRANGER,
};
const workerEnv = workerEnvFor({
  work: WORK,
  path: Deno.env.get("ST_JOURNEY_PATH") || Deno.env.get("PATH") || "/usr/bin:/bin",
  gitId: GIT_ID,
  real: REAL ? { claudeBin: CLAUDE_BIN, user: REAL_USER } : null,
});
/* What --real measured in THIS run, for the trailer: null until measured. */
/* The rig's own git and npm calls: the Mac's env, or (--hosted) the hosted
 * box's env WITHOUT the worker's bearer. */
const rigEnv = HOSTED
  ? hostedWorkerEnvFor({ work: WORK, path: Deno.env.get("ST_JOURNEY_PATH") || Deno.env.get("PATH") || "/usr/bin:/bin", gitId: GIT_ID })
  : workerEnv;
/* --hosted: filled in step 3. The raw token lives in this process's memory
 * and the worker's env only; it is never printed. */
let hostedRaw = "";
let hostedHash = "";
let hostedEnv = null;
let hostedFp = "";
const workers = new Set();
/** Other children of this run (`morning connect`), killed in the final `finally`. */
const strays = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A long-running `morning watch --hosted --demo`, its output captured. */
function startHostedWorker(name) {
  const args = [MORNING_BIN, "watch", "--hosted", "--demo", "--repo", CHECKOUT, "--interval", "2"];
  const child = new Deno.Command("node", {
    args, cwd: CHECKOUT, env: hostedEnv, clearEnv: true, stdin: "null", stdout: "piped", stderr: "piped",
  }).spawn();
  const w = { name, child, out: "", err: "", status: null, t0: Date.now() };
  const pump = async (stream, key) => {
    const dec = new TextDecoder();
    try { for await (const c of stream) w[key] += dec.decode(c, { stream: true }); } catch { /* closed */ }
  };
  w.pumps = Promise.allSettled([pump(child.stdout, "out"), pump(child.stderr, "err")]);
  w.done = child.status.then((s) => { w.status = s; return s; });
  workers.add(w);
  return w;
}
/** SIGTERM, then wait up to `ms` for it to exit. null: it did not (it is then killed). */
async function stopHostedWorker(w, ms = 30_000) {
  if (!w) return null;
  if (!w.status) { try { w.child.kill("SIGTERM"); } catch { /* gone */ } }
  const s = await Promise.race([w.done, sleep(ms).then(() => null)]);
  if (!s) {
    try { w.child.kill("SIGKILL"); } catch { /* gone */ }
    await w.done.catch(() => {});
  }
  await Promise.race([w.pumps, sleep(2000)]);
  workers.delete(w);
  return s;
}
function workerTail(w, n = 40) {
  const lines = w.out.trim().split("\n").slice(-n).map((l) => `        │ ${l}`);
  if (w.err.trim()) lines.push(...w.err.trim().split("\n").slice(-15).map((l) => `        │ (stderr) ${l}`));
  return lines.join("\n");
}
let lent = REAL ? null : { lent: [], reason: "scripted: nothing is lent" };
let realProbeCode = null;
let realWatchRan = false;

let missionId = "";
let strangerWs = "";
let founderWs = "";
let exitOverride = null;

try {
  say("\n══ a stranger reaches a VERIFIED mission — on a throwaway local plane ═════");
  say(`   plane     ${BASE}  (real Postgres, real handlers, one deno process)`);
  if (REAL) {
    say(`   executor  REAL claude — ${EXECUTOR}, ${CLAUDE_BIN}; asked to run once — whether it reached the model is counted at the end`);
    say(`   worker    node ${MORNING_BIN} — its own $HOME at ${MAC_HOME}, MORNING_HOME at ${MORNING_HOME};`);
    say(`             to be lent of the operator's: their user name, and ${MAC_HOME}/${KEYCHAIN_DIR} → their keychain directory (where claude resolves its login), if the user has one`);
  } else if (HOSTED) {
    say(`   executor  hosted worker (scripted executor) — morning's bundled demo participant (cli://script); a real claude is NOT run`);
    say(`   worker    node ${MORNING_BIN} watch --hosted — NO Mac: its own $HOME at ${HOST.home}, MORNING_HOME at ${HOST.morningHome};`);
    say(`             only environment credentials; no companion, no launchd/systemd, no keychain link`);
  } else {
    say(`   executor  scripted — morning's bundled demo participant (cli://script); a real claude is NOT run`);
    say(`   worker    node ${MORNING_BIN} — its own $HOME at ${MAC_HOME}`);
  }
  if (PLANT) say(`   PLANTED   ${PLANT} — this run must go red at step ${ACTIVE_PLANTS[PLANT]} and will never print PASS`);

  if (!MORNING_BIN) {
    say("\n? NOT_MEASURED — no morning worker in this checkout (packages/morning/bin/morning.js).");
    exitOverride = 3;
    throw new Halt("no morning");
  }

  /* ═══ 1 ═══════════════════════════════════════════════════════════════ */
  step(1);
  // GoTrue's half of their own sign-up: an auth user exists. The user is the plane's
  // signup admin, which is how the founder's own account is admitted.
  must("the founder has an Auth account (seeded as GoTrue would, before any company exists)",
    (await raw(`insert into auth.users (email) values ('${FOUNDER}')`)).ok);
  const fList = await api("workspace", { action: "list" }, FOUNDER);
  founderWs = String(fList.body.workspaces?.[0]?.id || "");
  must("them first signed-in call opens their company",
    fList.status === 200 && Boolean(founderWs), `${fList.status} ${j(fList.body).slice(0, 300)}`);
  const fRow = (await rows(`select owner_email, plan from public.workspaces where id = '${founderWs}'`))[0] || {};
  check("…owned by them, on the internal plan a signup admin gets", fRow.owner_email === FOUNDER && fRow.plan === "founder", j(fRow));
  const fRepo = await api("workspace", { action: "register_repo", full_name: FOUNDER_REPO }, FOUNDER);
  check(`the founder's own repository ${FOUNDER_REPO} is registered to THEIR company`, fRepo.status === 200 && fRepo.body.ok === true,
    `${fRepo.status} ${j(fRepo.body).slice(0, 200)}`);

  check("BEFORE the invite, the stranger has no Auth account at all",
    !(await rows(`select 1 from auth.users where lower(email) = '${STRANGER}'`)).length);
  /* The public door no longer judges a typed address (2026-10-07): before the user
   * has verified an email it answers the same for them as for the founder, and
   * says admission is decided after verification. Their admission is asked with
   * THEIR session in step 2, once the invite has given them an account. */
  const before = await api("workspace", { action: "signup_status", email: STRANGER });
  const beforeFounder = await api("workspace", { action: "signup_status", email: FOUNDER });
  check("BEFORE the invite, the public signup_status says nothing about them — the founder's address gets the same reply",
    before.status === 200 && before.body.invite_only === true && before.body.admission === "after_verification"
      && !("admitted" in before.body) && !("reason" in before.body)
      && j(before.body) === j(beforeFounder.body), j({ stranger: before.body, founder: beforeFounder.body }));

  const invite = await api("workspace", { action: "invite_signup", email: STRANGER, note: "stage 0 rehearsal" }, FOUNDER);
  must("the founder invites the stranger's address (invite_signup)",
    invite.status === 200 && invite.body.ok === true && invite.body.email === STRANGER && Boolean(invite.body.invite_id),
    `${invite.status} ${j(invite.body).slice(0, 300)}`);
  check("…and Auth was asked to invite that address, once", invited.filter((i) => i.email === STRANGER).length === 1
    && invite.body.auth_invite?.ready === true, j({ invited, auth: invite.body.auth_invite }));
  const landing = invited.find((i) => i.email === STRANGER)?.redirectTo ?? null;
  check(`…and the invite lands them on this plane's office (${OFFICE}), not on anyone else's`,
    originOf(landing) === OFFICE, j({ redirectTo: landing }));
  const inviteRow = (await rows(
    `select created_by, consumed_at is null as open from public.signup_invites where email = '${STRANGER}'`,
  ));
  check("the invite row names the founder as its author and is open",
    inviteRow.length === 1 && inviteRow[0].created_by === FOUNDER && inviteRow[0].open === true, j(inviteRow));

  /* ═══ 2 ═══════════════════════════════════════════════════════════════ */
  step(2);
  const status = await api("workspace", { action: "signup_status" }, STRANGER);
  must("signup_status, asked with THEIR session, now admits them — by the invite, not as a member of anyone's company",
    status.status === 200 && status.body.admission === "decided" && status.body.admitted === true
      && status.body.reason === "signup_invite", j(status.body));
  const nobodyPublic = await api("workspace", { action: "signup_status", email: NOBODY });
  const strangerPublic = await api("workspace", { action: "signup_status", email: STRANGER });
  check("the public door still cannot tell them (invited) from an address nobody invited",
    nobodyPublic.status === 200 && j(nobodyPublic.body) === j(strangerPublic.body)
      && !("admitted" in nobodyPublic.body), j({ nobody: nobodyPublic.body, them: strangerPublic.body }));
  const authRow = await rows(`select id::text from auth.users where lower(email) = '${STRANGER}'`);
  /* What is true, and what is not: the REAL invite_signup handler asked Auth to
   * invite them (step 1 counted that call), and the row was written by this
   * rig's stand-in for GoTrue (`plane-client.js` inviteUserByEmail) — there is
   * no GoTrue here. So the account follows from the invite through a modelled
   * Auth, not from a seed: the user had none before (step 1) and none was inserted
   * by the journey itself. */
  check("their Auth account exists, and only after invite_signup asked Auth for it (Auth here is the rig's stand-in, not GoTrue)",
    authRow.length === 1 && invited.filter((i) => i.email === STRANGER).length === 1, j({ authRow, invited }));
  check("the user is NOT on the founder's member list (a signup invite is not a seat in that company)",
    !(await rows(`select 1 from public.workspaces where id = '${founderWs}' and '${STRANGER}' = any(member_emails)`)).length);

  /* ═══ 3 ═══════════════════════════════════════════════════════════════ */
  step(3);
  const sList = await api("workspace", { action: "list" }, STRANGER);
  strangerWs = String(sList.body.workspaces?.[0]?.id || "");
  must("them first signed-in call opens THEIR company",
    sList.status === 200 && Boolean(strangerWs) && strangerWs !== founderWs, `${sList.status} ${j(sList.body).slice(0, 300)}`);
  const sRow = (await rows(
    `select owner_email, member_emails, plan, signup_email from public.workspaces where id = '${strangerWs}'`,
  ))[0] || {};
  check("…owned by their alone, on the plan the product sells (free)",
    sRow.owner_email === STRANGER && j(sRow.member_emails) === j([STRANGER]) && sRow.plan === "free", j(sRow));
  const consumed = (await rows(`select consumed_at is not null as used from public.signup_invites where email = '${STRANGER}'`))[0];
  check("the founder's invite is consumed by that sign-up", consumed?.used === true, j(consumed));
  // The counter-case for "the invite is what let them in": an Auth account with
  // no invite. Seeded as GoTrue would hold it; the company door must refuse it.
  must("an uninvited Auth account exists for the counter-case", (await raw(`insert into auth.users (email) values ('${NOBODY}')`)).ok);
  const nobodyOwn = await api("workspace", { action: "signup_status" }, NOBODY);
  check("asked with ITS OWN session, an address nobody invited is refused (the gate discriminates)",
    nobodyOwn.body.admission === "decided" && nobodyOwn.body.admitted === false
      && nobodyOwn.body.reason === "invite_required", j(nobodyOwn.body));
  const nobodyIn = await api("workspace", { action: "list" }, NOBODY);
  check("an Auth account with no invite cannot open a company (403 invite required)",
    nobodyIn.status === 403 && !(await rows(`select 1 from public.workspaces where owner_email = '${NOBODY}'`)).length,
    `${nobodyIn.status} ${j(nobodyIn.body).slice(0, 200)}`);

  const h0 = await api("workspace", { action: "connection_health", workspace_id: strangerWs }, STRANGER);
  check("onboarding reads their company's health — no Mac linked yet",
    h0.status === 200 && h0.body.workspace?.cli_linked === false, `${h0.status} ${j(h0.body).slice(0, 300)}`);

  const sRepo = await api("workspace", { action: "register_repo", full_name: STRANGER_REPO }, STRANGER);
  must(`onboarding registers THEIR repository ${STRANGER_REPO}`, sRepo.status === 200 && sRepo.body.ok === true,
    `${sRepo.status} ${j(sRepo.body).slice(0, 300)}`);

  if (HOSTED) {
    /* NO MAC. The user mints the worker's credential with THEIR browser session —
     * the product's door for a hosted worker — and the worker is given that
     * token in its environment, nothing else. `morning connect` is never run. */
    const minter = PLANT === "hosted-founder-token" ? FOUNDER : STRANGER;
    const mint = await api("workspace", { action: "mint_hosted_worker_token" }, minter);
    hostedRaw = typeof mint.body?.token === "string" ? mint.body.token : "";
    const { token: _never, ...mintShown } = mint.body || {};
    must(`${minter === FOUNDER ? "the FOUNDER (planted)" : "the user"} mints a hosted worker token with ${minter === FOUNDER ? "THEIR OWN" : "THEM"} session (mint_hosted_worker_token) — it is stsa_…`,
      mint.status === 200 && mint.body?.ok === true && hostedRaw.startsWith("stsa_") && hostedRaw.length > 20,
      `${mint.status} ${j(mintShown).slice(0, 300)}`);
    hostedHash = await hashServiceToken(hostedRaw);
    const tokRow = await rows(
      `select workspace_id::text, purpose, token_prefix from public.service_tokens where token_hash = '${hostedHash}'`,
    );
    check("…and its row in public.service_tokens is THEIR company's, minted for a hosted worker (purpose 'hosted_worker')",
      tokRow.length === 1 && tokRow[0].workspace_id === strangerWs && tokRow[0].purpose === "hosted_worker",
      j({ rows: tokRow.map((r) => ({ theirs: r.workspace_id === strangerWs, founders: r.workspace_id === founderWs, purpose: r.purpose })) }));
    if (PLANT === "hosted-purpose-erased") {
      const erased = await raw(`update public.service_tokens set purpose = null where token_hash = '${hostedHash}'`);
      must("PLANTED — the rig set that token row's purpose to NULL after the mint", erased.ok, j(erased.error));
    }

    await Deno.mkdir(HOST.home, { recursive: true });
    await Deno.mkdir(HOST.tmp, { recursive: true });
    await Deno.mkdir(HOST.morningHome, { recursive: true, mode: 0o700 });
    const hClone = await sh("git", ["clone", "-q", `${REMOTES}/stranger-co/ledger.git`, CHECKOUT], { env: rigEnv });
    must("the hosted worker's box has a checkout of their repository", hClone.code === 0, hClone.err);
    await sh("git", ["-C", CHECKOUT, "config", "user.name", "Stranger Co"], { env: rigEnv });
    await sh("git", ["-C", CHECKOUT, "config", "user.email", STRANGER], { env: rigEnv });
    hostedEnv = hostedWorkerEnvFor({
      work: WORK,
      path: Deno.env.get("ST_JOURNEY_PATH") || Deno.env.get("PATH") || "/usr/bin:/bin",
      gitId: GIT_ID,
      token: hostedRaw,
      apiBase: BASE,
    });

    const A = startHostedWorker("A");
    /* Up to 60s for their environments row. The wait also ends when this
     * worker's row lands in ANY company (its label is unique on this
     * throwaway plane): where it registered is then measured, and waiting
     * longer cannot move it. */
    const seenBy = Date.now() + 60_000;
    let envRows = [];
    let anywhere = [];
    while (Date.now() < seenBy) {
      anywhere = await rows(
        `select workspace_id::text, machine_fingerprint, label, hosting from public.environments
          where workspace_id = '${strangerWs}' or label = '${HOSTED_MACHINE_LABEL}'`,
      );
      envRows = anywhere.filter((r) => r.workspace_id === strangerWs);
      if (anywhere.length || A.status) break;
      await sleep(1000);
    }
    const envRow = envRows[0] || {};
    hostedFp = String(envRow.machine_fingerprint || "");
    check("worker A (morning watch --hosted) registers with THEIR company within 60s: one environments row",
      envRows.length === 1 && Boolean(hostedFp),
      j({
        rows_hers: envRows.length,
        rows_elsewhere: anywhere.filter((r) => r.workspace_id !== strangerWs)
          .map((r) => (r.workspace_id === founderWs ? "THE FOUNDER'S company" : "another company")),
        worker_exited: A.status?.code ?? null,
        tail: `${A.out.slice(-600)}\n${A.err.slice(-300)}`,
      }));
    say(`      hosting ${envRow.hosting ?? "—"} · label ${envRow.label ?? "—"} · machine ${envRow.machine_fingerprint ?? "—"}`);
    check(`the plane calls their worker hosted: environments.hosting is 'hosted' and the label is '${HOSTED_MACHINE_LABEL}'`,
      envRow.hosting === "hosted" && envRow.label === HOSTED_MACHINE_LABEL, j(envRow));

    const hh = await api("workspace", { action: "connection_health", workspace_id: strangerWs }, STRANGER);
    const hw = hh.body.workspace || {};
    const blockers = Array.isArray(hw.blocking_failures) ? hw.blocking_failures : null;
    check("connection_health: a hosted worker links their company — hosted_worker_linked true, cli_linked false, no 'cli_unlinked' blocker, a registered repository",
      hh.status === 200 && hw.hosted_worker_linked === true && hw.cli_linked === false
        && Array.isArray(blockers) && !blockers.some((b) => b?.id === "cli_unlinked") && Number(hw.repos_registered) >= 1,
      `${hh.status} ${j({ hosted_worker_linked: hw.hosted_worker_linked, cli_linked: hw.cli_linked, blocking: blockers?.map((b) => b?.id), repos: hw.repos_registered })}`);
    const le = await api("workspace", { action: "list_environments", workspace_id: strangerWs }, STRANGER);
    const listed = Array.isArray(le.body.environments) ? le.body.environments : [];
    check("list_environments, read with THEIR session, lists that machine as hosted",
      le.status === 200 && Boolean(hostedFp) && listed.some((e) => e.machine_fingerprint === hostedFp && e.hosting === "hosted"),
      `${le.status} ${j(listed.map((e) => ({ hosting: e.hosting, label: e.label, same: e.machine_fingerprint === hostedFp })))}`);
    const wp = await api("workspace", { action: "worker_pulse", workspace_id: strangerWs }, STRANGER);
    check("worker_pulse, read with THEIR session, counts a live hosted worker (live_hosted_workers ≥ 1)",
      wp.status === 200 && Number(wp.body.live_hosted_workers) >= 1,
      `${wp.status} ${j({ live_hosted_workers: wp.body.live_hosted_workers, live_workers: wp.body.live_workers, error: wp.body.error })}`);
    check("`morning connect` was never run: no device_code_* action was served",
      !served.some((r) => r.fn === "workspace" && r.action.startsWith("device_code_")),
      j(served.filter((r) => r.action.startsWith("device_code_")).map((r) => r.action)));

    const aStop = await stopHostedWorker(A);
    say(`      worker A ran ${((Date.now() - A.t0) / 1000).toFixed(0)}s; SIGTERM → ${aStop ? `exit ${aStop.code}` : "no exit within 30s (killed)"} — its own words, last lines:`);
    say(workerTail(A, 20));
    check("SIGTERM stops worker A, and it exits 0 within 30s", aStop?.code === 0,
      `${aStop ? `exit ${aStop.code} signal ${aStop.signal}` : "did not exit within 30s"}\n${A.err.slice(-400)}`);
  } else {
    // Their Mac: a checkout of their repository with its own $HOME. `morning connect`
    // is the only door that mints a machine credential on this plane.
    await Deno.mkdir(MAC_HOME, { recursive: true });
    await Deno.mkdir(`${MAC}/tmp`, { recursive: true });
    if (REAL) {
      await Deno.mkdir(MORNING_HOME, { recursive: true, mode: 0o700 });
      lent = lendClaudeLogin({ workerHome: MAC_HOME, operatorHome: REAL_HOME, platform: Deno.build.os });
      say(`      lent: ${lent.lent.length ? lent.lent.map((l) => `${l.path} → ${l.target}`).join(", ") : "nothing"} — ${lent.reason}`);
    }
    const clone = await sh("git", ["clone", "-q", `${REMOTES}/stranger-co/ledger.git`, CHECKOUT], { env: workerEnv });
    must("their Mac has a checkout of their repository", clone.code === 0, clone.err);
    await sh("git", ["-C", CHECKOUT, "config", "user.name", "Stranger Co"], { env: workerEnv });
    await sh("git", ["-C", CHECKOUT, "config", "user.email", STRANGER], { env: workerEnv });

    const connect = new Deno.Command("node", {
      args: [MORNING_BIN, "connect", "--api", BASE, "--no-browser", "--no-tty", "--label", "stranger-mac"],
      cwd: CHECKOUT, env: workerEnv, clearEnv: true, stdin: "null", stdout: "piped", stderr: "piped",
    }).spawn();
    // Killed in the `finally` below if a `must` halts while it still polls:
    // Deno.exit does not reap it, and an orphaned connect polls a plane that
    // is gone for as long as its code lives.
    strays.add(connect);
    const dec = new TextDecoder();
    let connectOut = "";
    const reader = connect.stdout.getReader();
    let userCode = "";
    // THE DEADLINE BOUNDS THE READ, NOT ONLY THE LOOP. `await reader.read()`
    // never returns while connect sits polling and prints nothing more, so a
    // check of `Date.now() < deadline` between reads was never reached: when
    // morning's code line changed copy (2e7d0271, "Type this code on that
    // page") the match below stopped matching and the journey HUNG until the
    // caller's spawn timeout killed the script — and left deno, connect and
    // the cluster running — instead of failing at this check with the output
    // it got. Measured 2026-11-16 as a non-root account.
    const deadline = Date.now() + 60_000;
    while (!userCode) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      let timer;
      const got = await Promise.race([
        reader.read(),
        new Promise((r) => { timer = setTimeout(() => r({ timedOut: true }), left); }),
      ]);
      clearTimeout(timer);
      if (got.timedOut || got.done) break;
      connectOut += dec.decode(got.value);
      // The copy morning prints since 2e7d0271 (SEC-12), held by
      // test/a-pairing-code-is-typed-not-carried-in-by-the-link.test.js.
      userCode = connectOut.match(/Type this code on that page\s+(\S+)/)?.[1] || "";
    }
    if (!userCode) { try { connect.kill("SIGKILL"); } catch { /* gone */ } }
    must("`morning connect` asks the plane for a code and prints it (within 60s)", Boolean(userCode),
      connectOut.slice(-400) || "(nothing on stdout)");
    const approvalLink = connectOut.match(/1\. Open\s+(\S+)/)?.[1] || "";
    check(`…and the approval link it prints is on this plane's office (${OFFICE}), not on anyone else's`,
      originOf(approvalLink) === OFFICE, approvalLink || connectOut.slice(-400));
    const approver = PLANT === "founder-credential" ? FOUNDER : STRANGER;
    const looked = await api("workspace", { action: "device_code_lookup", user_code: userCode }, approver);
    check(`the approval page shows the waiting Mac to ${PLANT === "founder-credential" ? "the FOUNDER (planted)" : "them"}`,
      looked.status === 200 && looked.body.machine_label === "stranger-mac", `${looked.status} ${j(looked.body).slice(0, 200)}`);
    const approved = await api("workspace", { action: "device_code_approve", user_code: userCode }, approver);
    must("…and the Mac is approved", approved.status === 200 && approved.body.ok === true,
      `${approved.status} ${j(approved.body).slice(0, 200)}`);
    // Drain the rest of `connect` — it polls, redeems, and exits.
    const pump = (async () => {
      for (;;) { const { value, done } = await reader.read(); if (done) break; connectOut += dec.decode(value); }
    })();
    let drainTimer;
    const connectDone = await Promise.race([
      connect.status, new Promise((r) => { drainTimer = setTimeout(() => r({ code: "timeout" }), 90_000); }),
    ]);
    clearTimeout(drainTimer);
    // A connect still running here would hold stdout and stderr open, and the
    // two reads below would wait on it for ever: stop it first.
    if (connectDone.code === "timeout") { try { connect.kill("SIGKILL"); } catch { /* gone */ } }
    await pump.catch(() => {});
    const connectErr = dec.decode((await new Response(connect.stderr).arrayBuffer().catch(() => new ArrayBuffer(0))));
    const linkedTo = connectOut.match(/Linked to workspace (\S+)/)?.[1] || "";
    must("`morning connect` redeems and stores a machine credential", connectDone.code === 0 && Boolean(linkedTo),
      `exit ${connectDone.code}\n${connectOut.slice(-500)}\n${connectErr.slice(-300)}`);
    say(`      the Mac reports it is linked to workspace ${linkedTo} (${linkedTo === strangerWs ? "THEIRS" : linkedTo === founderWs ? "THE FOUNDER'S" : "unknown"})`);
    const h1 = await api("workspace", { action: "connection_health", workspace_id: strangerWs }, STRANGER);
    check("onboarding's server half is complete: their company has a linked Mac and a registered repository",
      h1.status === 200 && h1.body.workspace?.cli_linked === true && Number(h1.body.workspace?.repos_registered) >= 1,
      `${h1.status} ${j(h1.body.workspace).slice(0, 300)}`);
  }

  /* ═══ 4 ═══════════════════════════════════════════════════════════════ */
  step(4);
  const hire = await api("workspace", {
    action: "hire_agent", display_name: "Noa", department_id: "engineering", role_title: "Engineer",
    executor_uri: EXECUTOR, repo: STRANGER_REPO,
  }, STRANGER);
  const agentId = String(hire.body.agent?.id || "");
  must("the user hires an employee", hire.status === 200 && Boolean(agentId), `${hire.status} ${j(hire.body).slice(0, 300)}`);
  const agentRow = (await rows(`select workspace_id::text, display_name from public.agents where id = '${agentId}'`))[0] || {};
  check("…who works for THEIR company", agentRow.workspace_id === strangerWs, j(agentRow));

  const missionRepo = PLANT === "founder-repo" ? FOUNDER_REPO : STRANGER_REPO;
  const start = await api("workspace", {
    action: "start_machine_mission",
    goal: "divide() must refuse to divide by zero — make the failing test pass without touching the tests",
    repo: missionRepo, agent_id: agentId, executor: EXECUTOR,
    done_when: { verifier: "repo-tests" },
  }, STRANGER);
  missionId = String(start.body.mission_id || "");
  must(`the user starts a machine mission on ${missionRepo} with the bar {"verifier":"repo-tests"}`,
    start.status === 200 && start.body.ok === true && Boolean(missionId), `${start.status} ${j(start.body).slice(0, 400)}`);
  const mRow = (await rows(
    `select workspace_id::text, repo, executor, done_when, done_when_typed::text as typed, agent_id::text
       from public.missions where id = '${missionId}'`,
  ))[0] || {};
  check("the mission row: their company, their repo, their employee, the repo-tests bar",
    mRow.workspace_id === strangerWs && mRow.repo === STRANGER_REPO && mRow.agent_id === agentId
      && mRow.done_when === "repo-tests" && JSON.parse(mRow.typed || "null")?.verifier === "repo-tests",
    j(mRow));

  /* ═══ 5 ═══════════════════════════════════════════════════════════════ */
  if (REAL) {
    // Asked again, in the worker's own environment (MORNING_HOME and all): the
    // script's probe ran under the caller's. A "no" here is NOT_MEASURED, not red.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 30_000);
    let probe = { code: -1 };
    try {
      probe = await new Deno.Command(CLAUDE_BIN, {
        args: ["auth", "status"], env: workerEnv, clearEnv: true, stdin: "null", stdout: "null", stderr: "null", signal: ac.signal,
      }).output();
    } catch (e) {
      probe = { code: `could not run (${e?.name || e})` };
    } finally {
      clearTimeout(timer);
    }
    realProbeCode = probe.code;
    if (probe.code !== 0) {
      say(`\n? NOT_MEASURED — --real: \`claude auth status\` in the worker's environment answered ${probe.code}; step 5 cannot run a real executor.`);
      exitOverride = 3;
      throw new Halt("claude cannot authenticate");
    }
  }
  step(5);
  const baseSha = (await sh("git", ["-C", CHECKOUT, "rev-parse", "HEAD"], { env: rigEnv })).out.trim();
  let watch;
  let watchTail;
  /* --hosted: the hash of the token minted in step 3, as THEIR company's row
   * holds it — null when no row of theirs has it (the founder minted it). */
  let herHostedHash = null;
  if (HOSTED) {
    /* THE RESTART: worker B, the same env and the same MORNING_HOME as A. */
    const B = startHostedWorker("B");
    const verdictBy = Date.now() + 180_000;
    let passed = false;
    while (Date.now() < verdictBy) {
      const v = await rows(`select passed from public.verdicts where mission_id = '${missionId}'`);
      passed = v.some((r) => r.passed === true);
      // The Verdict, and the worker's own word that the mission is done.
      if ((passed && B.out.includes(`✓ mission ${missionId}`)) || B.status) break;
      await sleep(1000);
    }
    const bStop = await stopHostedWorker(B);
    watch = { code: bStop ? bStop.code : "no exit within 30s", out: B.out, err: B.err };
    watchTail = `${watch.out.slice(-1800)}\n${watch.err.slice(-800)}`;
    say(`      worker B — the restart, same env and MORNING_HOME — ran ${((Date.now() - B.t0) / 1000).toFixed(0)}s (a PASS Verdict ${passed ? "seen" : "NOT seen"}); SIGTERM → ${bStop ? `exit ${bStop.code}` : "no exit within 30s (killed)"} — its own words, last lines:`);
    say(workerTail(B, 40));
    check("SIGTERM stops worker B, the restart, and it exits 0 within 30s", bStop?.code === 0,
      `${bStop ? `exit ${bStop.code} signal ${bStop.signal}` : "did not exit within 30s"}\n${B.err.slice(-400)}`);
    herHostedHash = (await rows(
      `select token_hash from public.service_tokens where workspace_id = '${strangerWs}' and token_hash = '${hostedHash}'`,
    ))[0]?.token_hash ?? null;
    const hClaims = served.filter((r) => r.fn === "report" && r.action === "claim");
    check("every report claim came with THEIR hosted token — over HTTP, a bearer whose hashServiceToken is their token row's token_hash",
      Boolean(herHostedHash) && hClaims.length >= 1
        && hClaims.every((c) => c.who === "svc" && c.status === 200 && c.svcHash === herHostedHash),
      j({ her_row: Boolean(herHostedHash), claims: hClaims.map((c) => ({ who: c.who, status: c.status, theirs: c.svcHash === herHostedHash })) }));
    must(`the restarted worker CLAIMED their mission ${missionId.slice(0, 8)}…`,
      watch.out.includes(`Claimed ${missionId}`), watchTail);
    check(`…and ran it with the executor the mission names (${EXECUTOR})`,
      watch.out.includes(`tool ${EXECUTOR}`), watchTail.slice(-600));
  } else {
    const t0 = Date.now();
    const watchArgs = [MORNING_BIN, "watch", "--once", ...(REAL ? [] : ["--demo"]), "--repo", CHECKOUT, "--interval", "2"];
    realWatchRan = REAL;
    watch = await sh("node", watchArgs, { cwd: CHECKOUT, env: workerEnv });
    const secs = ((Date.now() - t0) / 1000).toFixed(0);
    watchTail = `${watch.out.slice(-1800)}\n${watch.err.slice(-800)}`;
    say(`      morning ${watchArgs.slice(1, REAL ? 3 : 4).join(" ")} exited ${watch.code} after ${secs}s — its own words, last lines:`);
    // A real model's run is the one a reader needs whole to see why it ended.
    say(watch.out.trim().split("\n").slice(REAL ? -160 : -40).map((l) => `        │ ${l}`).join("\n"));
    if (watch.err.trim()) say(watch.err.trim().split("\n").slice(-15).map((l) => `        │ (stderr) ${l}`).join("\n"));
    check("morning watch finished its one mission (exit 0)", watch.code === 0, watchTail);
    must(`the worker CLAIMED their mission ${missionId.slice(0, 8)}…`,
      watch.out.includes(`Claimed ${missionId}`), watchTail);
    check(`…and ran it with the executor the mission names (${EXECUTOR})`,
      watch.out.includes(`tool ${EXECUTOR}`), watchTail.slice(-600));
  }
  if (REAL) {
    /* ISOLATION, by file NAME and link only — no token, no key is read. The
     * machine credential this run minted is per-workspace (morning/lib/
     * credential-store.js fileSecretPath) and this workspace id was born in
     * this run, so where its file lands is where morning put its state. The
     * claim file is keyed by the checkout path (morning/lib/run.js
     * cloudStatePath), equally new. The worker's own $HOME/.morning is checked
     * too: with $HOME a fresh mktemp, a morning that ignored MORNING_HOME
     * would put them THERE, and only that check can tell. */
    const exists = async (p) => { try { await Deno.lstat(p); return true; } catch { return false; } };
    const claimKey = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(CHECKOUT))),
      (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
    const tokenName = `cli.token.${strangerWs.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64)}`;
    const inIsolated = await exists(`${MORNING_HOME}/${tokenName}`) && await exists(`${MORNING_HOME}/cloud.json`);
    const leaked = [
      `${MAC_HOME}/.morning/${tokenName}`, `${MAC_HOME}/.morning/cloud.json`, `${MAC_HOME}/.morning/claims/${claimKey}.json`,
      `${REAL_HOME}/.morning/${tokenName}`, `${REAL_HOME}/.morning/claims/${claimKey}.json`,
    ];
    const leakedFound = [];
    for (const p of leaked) if (await exists(p)) leakedFound.push(p);
    check("ISOLATION — this run's credential and link are in MORNING_HOME; neither is in the worker's $HOME/.morning nor the operator's ~/.morning",
      inIsolated && leakedFound.length === 0, j({ morning_home: MORNING_HOME, in_morning_home: inIsolated, found_elsewhere: leakedFound }));
    /* The ledger key the runtime signed with is the worker home's — the file a
     * participant (stripped of every key variable) also resolves. Measured
     * 2026-10-07 with $HOME the operator's: the participant resolved THEIRS,
     * and every in-participant stwin call failed "head auth mismatch". */
    check("ISOLATION — the runtime keyed this ledger from the worker's $HOME/.stwin/keys, the same file its participant resolves",
      await exists(`${MAC_HOME}/.stwin/keys/ledger-hmac`), `${MAC_HOME}/.stwin/keys/ledger-hmac`);
    /* Claude Code's own session files: in the worker's $HOME, and the same
     * project names absent from theirs. The names are taken from where they DID
     * land, so the absence check cannot pass by guessing an encoding wrong. */
    const projects = [];
    try { for await (const e of Deno.readDir(`${MAC_HOME}/.claude/projects`)) projects.push(e.name); } catch { /* none */ }
    const inHers = [];
    for (const n of projects) if (await exists(`${REAL_HOME}/.claude/projects/${n}`)) inHers.push(n);
    check("ISOLATION — Claude Code kept this run's session files in the worker's $HOME/.claude, and none under the operator's",
      projects.length >= 1 && inHers.length === 0, j({ worker_projects: projects.length, also_in_operator_home: inHers }));
    const out = linksOutside(MAC_HOME, WORK);
    check(`ISOLATION — the one thing in the worker's $HOME that points outside the mktemp is ${KEYCHAIN_DIR}`,
      out.length === lent.lent.length && out.every((o) => lent.lent.some((l) => l.path === o.path && l.target === o.target)),
      j({ found: out, lent: lent.lent }));
  }
  const claims = served.filter((r) => r.fn === "report" && r.action === "claim");
  const strangerHash = (await rows(`select cli_token_hash from public.workspaces where id = '${strangerWs}'`))[0]?.cli_token_hash;
  if (!HOSTED) {
    check("the claim came over HTTP from a machine credential that is THEIRS (its hash is their company's)",
      claims.length >= 1 && claims.every((c) => c.who === "cli" && c.status === 200 && c.cliHash === strangerHash),
      j(claims.map((c) => ({ who: c.who, status: c.status, theirs: c.cliHash === strangerHash }))));
  }
  const verifies = served.filter((r) => r.fn === "verify");
  check("the worker called the REAL verify handler over the same credential",
    verifies.length >= 1 && verifies.some((v) => v.status === 200
      && (HOSTED ? Boolean(herHostedHash) && v.svcHash === herHostedHash : v.cliHash === strangerHash)),
    j(verifies.map((v) => ({ status: v.status, who: v.who }))));
  const pyTest = await sh("npm", ["test", "--silent"], { cwd: CHECKOUT, env: rigEnv });
  check("the work is real: their repo's own tests now pass in the worker's checkout", pyTest.code === 0, pyTest.err.slice(-400));
  const changed = await sh("git", ["-C", CHECKOUT, "diff", "--name-only", `${baseSha}..HEAD`], { env: rigEnv });
  const changedFiles = changed.out.split("\n").filter(Boolean);
  check("…by a commit that changed the code (src/math.py) and not the tests (tests/, package.json), against the claimed base",
    changed.code === 0 && changedFiles.includes("src/math.py")
      && !changedFiles.some((f) => f.startsWith("tests/") || f === "package.json"),
    j({ base: baseSha.slice(0, 12), changed: changedFiles.slice(0, 12), err: changed.err.slice(0, 200) }));
  say(`      the worker's commit(s) touched ${changedFiles.length} file(s); outside src/: ${changedFiles.filter((f) => !f.startsWith("src/")).map((f) => f.split("/")[0]).filter((v, i, a) => a.indexOf(v) === i).join(", ") || "none"}`);
  const verdict = await rows(
    `select passed, unbound, workspace_id::text from public.verdicts where mission_id = '${missionId}' order by created_at`,
  );
  must("the REAL verify handler recorded a Verdict, and it is PASS",
    verdict.length >= 1 && verdict[verdict.length - 1].passed === true && verdict[verdict.length - 1].unbound === false,
    j(verdict));
  if (HOSTED) {
    /* SURVIVES RESTART: B is the machine A was — the identity morning keeps in
     * MORNING_HOME/machine-id — not a second machine, and still hosted. */
    const envNow = await rows(
      `select machine_fingerprint, hosting, label from public.environments where workspace_id = '${strangerWs}'`,
    );
    say(`      SURVIVES RESTART  machine ${envNow[0]?.machine_fingerprint ?? "—"} (step 3 saw ${hostedFp || "—"}) · rows ${envNow.length} · hosting ${envNow[0]?.hosting ?? "—"}`);
    check("SURVIVES RESTART — their company has exactly one environments row, the machine step 3 saw, and it is still hosted",
      envNow.length === 1 && Boolean(hostedFp) && envNow[0].machine_fingerprint === hostedFp && envNow[0].hosting === "hosted",
      j({ step3: hostedFp, now: envNow }));
    /* ISOLATION. The token is searched for as bytes in every regular file of
     * the worker's box — its $HOME, its MORNING_HOME and the checkout (git's
     * objects are compressed and are not inflated). Only paths are reported.
     * CONTROL: the same search for the token's twelve-character prefix, which
     * morning records in MORNING_HOME/hosted.json by design, must find that
     * file — so an empty answer above is a search that looked. */
    const holding = filesContaining(HOST.host, hostedRaw);
    const prefixAt = filesContaining(HOST.morningHome, hostedRaw.slice(0, 12));
    check("ISOLATION — no file under the worker's $HOME, MORNING_HOME or checkout holds the raw token (CONTROL: its prefix is found in MORNING_HOME/hosted.json)",
      holding.length === 0 && prefixAt.includes(`${HOST.morningHome}/hosted.json`),
      j({ holding_token: holding, control_prefix_found_in: prefixAt }));
    const exists = async (p) => { try { await Deno.lstat(p); return true; } catch { return false; } };
    const supervisors = [];
    for (const p of [`${HOST.home}/Library/LaunchAgents`, `${HOST.home}/.config/systemd`]) if (await exists(p)) supervisors.push(p);
    check("ISOLATION — no launchd or systemd unit: neither Library/LaunchAgents nor .config/systemd exists under the worker's $HOME",
      supervisors.length === 0, j(supervisors));
    const cliHashNow = (await rows(`select cli_token_hash from public.workspaces where id = '${strangerWs}'`))[0] || {};
    check("ISOLATION — their company has no CLI token: cli_token_hash is still null (no Mac was ever linked)",
      cliHashNow.cli_token_hash === null, j({ cli_token_hash_set: cliHashNow.cli_token_hash != null }));
    check("…and no device_code_* action was served at any point of the run",
      !served.some((r) => r.fn === "workspace" && r.action.startsWith("device_code_")));
  }

  /* ═══ 6 ═══════════════════════════════════════════════════════════════ */
  step(6);
  const owner = (await rows(
    `select w.owner_email, m.workspace_id::text from public.missions m join public.workspaces w on w.id = m.workspace_id
      where m.id = '${missionId}'`,
  ))[0] || {};
  check("the mission's company is owned by the stranger", owner.owner_email === STRANGER && owner.workspace_id === strangerWs, j(owner));
  check("the Verdict is filed under their company", verdict.every((v) => v.workspace_id === strangerWs), j(verdict));
  const founderRepos = await rows(`select full_name from public.repositories where workspace_id = '${founderWs}'`);
  check("the repository is not the founder's: it is not registered to their company, and its origin is the stranger's",
    !founderRepos.some((r) => r.full_name === STRANGER_REPO)
      && (await sh("git", ["-C", CHECKOUT, "remote", "get-url", "origin"], { env: rigEnv })).out.trim().endsWith("/stranger-co/ledger.git"),
    j(founderRepos));
  const detail = await api("workspace", { action: "mission_detail", mission_id: missionId }, STRANGER);
  check("their mission page reads the Verdict from the verdict row: PASS",
    detail.status === 200 && detail.body.verdict_state === "PASS" && detail.body.verdict_state_source === "verdict",
    `${detail.status} ${j({ state: detail.body.verdict_state, source: detail.body.verdict_state_source, reason: detail.body.verdict_state_reason }).slice(0, 300)}`);
  /* WHAT KIND OF PASS. The bar is the repository's own tests, which execute the
   * participant's code at the graded HEAD — so the contract the verifier graded
   * must say so itself: the repo-tests outcome carries the participant-executed
   * label AND the guard over the tests sits beside it. Read from the contract
   * file the governed run wrote, not from a line the worker printed. */
  let contract = null;
  try { contract = JSON.parse(await Deno.readTextFile(`${CHECKOUT}/contract.json`)); } catch { contract = null; }
  const cText = j(contract);
  check("the graded contract labels its PASS \"PASS (participant-executed)\" and carries the repo-tests guard beside it",
    Boolean(contract) && cText.includes("PASS (participant-executed)") && cText.includes("repo-tests-unedited")
      && cText.includes("npm test"),
    cText.slice(0, 600));
  check("…and the worker's own report says COMPLETE · VERIFIED with the guard unchanged",
    watch.out.includes("COMPLETE · VERIFIED") && /✓ repo-tests-unedited/.test(watch.out), watchTail.slice(-600));
  say("      VERDICT  PASS (participant-executed)");
  /* INTERVENTIONS — criterion 18's definition (the workspace root's
   * scripts/criterion-18-interventions.mjs `tally`): an intervention is an ANSWERED question whose answerer is a
   * person, `answered_by = 'human'`. Twin, policy and machine-credential
   * answers (answered_by null since 2026-10-04) are answered questions, not
   * interventions.
   *
   * Counted twice, independently: in this process over the rows read, and by
   * the database itself. Until 2026-10-07 this check was
   * `Array.isArray(rows) && Number.isInteger(rows.filter(…).length)`, which no
   * input can make false. And because a verified scripted mission usually has
   * no queue rows at all — 0 = 0 under every definition — the comparison is
   * then driven with CONTROL rows on this mission: one answer by a person, and
   * one each by the Twin, policy and a machine credential. Both counts must
   * rise by exactly one. The control rows are deleted before anything else
   * reads this mission, and the INTERVENTIONS line reports the real rows only. */
  const isIntervention = PLANT === "interventions-every-answer"
    ? (a) => a.answered === true // PLANTED: every answered row, the definition dropped 2026-10-04
    : (a) => a.answered === true && a.answered_by === "human";
  const countBoth = async () => {
    const list = await rows(`select answered, answered_by from public.approvals where mission_id = '${missionId}'`);
    const db = (await rows(
      `select count(*) filter (where answered is true and answered_by = 'human')::int as interventions,
              count(*)::int as total
         from public.approvals where mission_id = '${missionId}'`,
    ))[0] || {};
    return { list, rig: list.filter(isIntervention).length, db: db.interventions, total: db.total };
  };
  const real = await countBoth();
  const approvals = real.list;
  const interventions = real.db;
  const open = approvals.filter((a) => a.answered !== true).length;
  check("interventions: the count over the queue rows read equals the database's own count, by criterion 18's definition",
    Number.isInteger(real.db) && real.rig === real.db && approvals.length === real.total,
    j({ rig: real.rig, database: real.db, rows_read: approvals.length, rows_in_db: real.total }));
  const CONTROL_Q = `stranger-journey control row ${RUN}`;
  const planted = await raw(
    `insert into public.approvals (workspace_id, mission_id, question, answered, answer, answered_by, answered_at) values
       ('${strangerWs}', '${missionId}', '${CONTROL_Q}', true, 'approve', 'human', now()),
       ('${strangerWs}', '${missionId}', '${CONTROL_Q}', true, 'approve', 'twin', now()),
       ('${strangerWs}', '${missionId}', '${CONTROL_Q}', true, 'deny', 'policy', now()),
       ('${strangerWs}', '${missionId}', '${CONTROL_Q}', true, 'approve', null, now())`,
  );
  must("CONTROL — one person's answer and three that are not (Twin, policy, machine) are written to this mission",
    planted.ok, j(planted.error));
  const ctl = await countBoth();
  const removed = await raw(`delete from public.approvals where mission_id = '${missionId}' and question = '${CONTROL_Q}'`);
  const left = await rows(`select 1 from public.approvals where question = '${CONTROL_Q}'`);
  check("CONTROL — both counts rose by exactly one: the person's answer counts, the Twin's, policy's and the machine's do not",
    ctl.db === real.db + 1 && ctl.rig === ctl.db,
    j({ before: { rig: real.rig, database: real.db }, with_control: { rig: ctl.rig, database: ctl.db } }));
  check("…and the control rows are gone again before anything else reads this mission", removed.ok && left.length === 0, j(left));
  say(`      INTERVENTIONS  ${interventions} (a person answered) · open questions ${open} · queue rows ${approvals.length}`);
  check("no question is left open on a verified mission", open === 0, j(approvals));

  const fDetail = await api("workspace", { action: "mission_detail", mission_id: missionId }, FOUNDER);
  check("the founder cannot open the stranger's mission (mission_detail refuses)",
    fDetail.status === 403 || fDetail.status === 404, `${fDetail.status} ${j(fDetail.body).slice(0, 200)}`);
  const fOs = await api("workspace", { action: "os" }, FOUNDER);
  check("…and nothing the founder's Company OS reads names it",
    fOs.status === 200 && !j(fOs.body).includes(missionId) && !j(fOs.body).includes(STRANGER),
    `${fOs.status} ${j(fOs.body).slice(0, 200)}`);
  const cross = await api("workspace", { action: "mission_detail", mission_id: missionId, workspace_id: strangerWs }, FOUNDER);
  check("…not even by naming the stranger's company id", cross.status === 403 || cross.status === 404,
    `${cross.status} ${j(cross.body).slice(0, 200)}`);
} catch (e) {
  if (!(e instanceof Halt)) {
    failures += 1;
    failedIn.set(current, (failedIn.get(current) || 0) + 1);
    say(`  ✗ ${current}. the rig threw — ${e?.stack || e}`);
  }
} finally {
  // Every worker this run started is stopped before the plane goes away.
  for (const w of [...workers]) await stopHostedWorker(w, 10_000);
  for (const c of strays) { try { c.kill("SIGKILL"); } catch { /* already exited */ } }
  await server.shutdown().catch(() => {});
}

/* ── the account ───────────────────────────────────────────────────────── */
say("\n══════════════════════════════════════════════════════════════════════════");
const unreached = Object.keys(STEPS).map(Number).filter((n) => !reached.has(n));
for (const n of Object.keys(STEPS).map(Number)) {
  const state = !reached.has(n) ? "UNMEASURED — never reached" : failedIn.get(n) ? `RED (${failedIn.get(n)} check(s))` : "measured, held";
  say(`  step ${n}  ${state}`);
}
say(`  outbound network attempts from the handlers: ${outbound.length} (all refused)${outbound.length ? ` — ${[...new Set(outbound.map((u) => { try { return new URL(u).host; } catch { return u; } }))].join(", ")}` : ""}`);
say(`  requests served over the socket: ${served.length} · SQL statements: ${stats.queries}`);
say("  UNVERIFIED by this run: GoTrue (a bearer here is a bare email, not a signed JWT), the edge runtime");
say("  and its isolates, PostgREST (translated), email delivery, and the hosted plane — zero calls were made to it.");
say(`  executor: ${EXECUTOR_LABEL}`);
if (HOSTED) {
  say("  hosted worker (scripted executor): `morning watch --hosted` ran as a local process holding only environment credentials;");
  say("  container, image and cloud host: UNVERIFIED by this run — the recipe in morning/deploy/ was not built or run.");
}
if (REAL) {
  // Each sentence about what this run did is printed only when this run
  // measured it (worker-env.js realTrailer) — a run that failed, lent nothing
  // or never reached the model says so instead of claiming the happy path.
  const trailer = realTrailer({
    lent, probeCode: realProbeCode, watchRan: realWatchRan,
    record: modelRepliesRecorded(`${MAC_HOME}/.claude/projects`),
  });
  for (const line of trailer) say(`  ${line}`);
}

if (exitOverride === 3) Deno.exit(3);
if (PLANT) {
  const want = ACTIVE_PLANTS[PLANT];
  const caught = failedIn.has(want);
  say(caught
    ? `\nplanted ${PLANT}: REFUSED at step ${want}, as it must be. Exit 1 — a planted run never passes.`
    : `\nplanted ${PLANT}: THE JOURNEY DID NOT REFUSE IT AT STEP ${want}. Exit 1.`);
  Deno.exit(1);
}
if (failures || unreached.length) {
  say(`\nFAILED — ${failures} check(s) red${unreached.length ? `, step(s) ${unreached.join(", ")} never measured` : ""}.`);
  Deno.exit(1);
}
say(REAL
  ? "\nPASS (local, participant-executed, REAL claude executor) — every step measured."
  : HOSTED
    ? "\nPASS (local, participant-executed, hosted worker (scripted executor)) — every step measured; the container, image and cloud host are UNVERIFIED by this run."
    : "\nPASS (local, participant-executed, scripted executor) — every step measured.");
Deno.exit(0);
