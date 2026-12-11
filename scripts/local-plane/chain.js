/**
 * The whole loop on one machine: hire → skill_create → skill_grant → enqueue →
 * claim → step → close → verify → learnings, on the REAL edge handlers, against
 * a REAL PostgreSQL cluster with all 55 migrations applied, and out to REAL
 * files on disk through morning's own `materializeSkills`.
 *
 * §14 then runs the same three opening steps as ONE call — `employee_create` —
 * because `docs/ACCEPTANCE-23.md` row 7 names this file as its decider and a
 * criterion inside the repository cannot be decided by a rig outside it. What
 * that section asserts, and the four limits it asserts AS limits rather than
 * pretending away (no transaction, the commit marker, compensation that never
 * deletes, a rollback that fails answering `rollback_incomplete`), is written
 * out where the section starts.
 *
 * Launched by `scripts/local-plane-check.sh`, which owns the cluster. Run it
 * directly and it will refuse: ST_PG_SOCK is not set and there is nothing to
 * talk to.
 *
 * ── THE VERDICT ROW IS NO LONGER WRITTEN BY THIS FILE ──────────────────────
 *
 * It used to be. When this rig was built, NOTHING in `supabase/functions/**`
 * wrote `verdicts.pack_digest` or its four siblings — the columns landed on the
 * morning of 2026-08-30 with their own migration saying "NOTHING WRITES THESE
 * YET" — so §9 inserted the row in raw SQL "the way the missing writer would
 * have to", with a comment telling the reader to grep the tree and confirm no
 * writer existed. `3f68810` gave all five a writer (`_shared/
 * verdict-evidence-write.ts` + `verify/index.ts`) and `3a7a1d9` wired morning to
 * send them, so THAT COMMENT BECAME FALSE and the rig was exercising SQL where a
 * handler existed — a stand-in standing in front of the product it was meant to
 * measure. §10 and §11 below now call the real `verify` handler, exactly the way
 * §1-§9 already call the real `workspace` and `report` ones, and every value
 * asserted in those two sections was put in the row by the handler.
 *
 * ONE `insert into public.verdicts` REMAINS IN THIS FILE, and it is not on the
 * chain's path: the `verdict-absence-not-real` mutation at §9 plants a passing
 * row so the "no verdict row → UNVERIFIED" assertion can be watched refusing
 * one. It runs only under ST_LOCAL_PLANE_MUTATE, and a mutated run never prints
 * PASS. Said here because the comment this section replaced was TRUE when
 * written and false hours later, which is the whole reason this paragraph
 * exists.
 *
 * ── WHAT THIS IS NOT ───────────────────────────────────────────────────────
 *
 * IT IS NOT A DEPLOY, AND IT PROVES NOTHING ABOUT THE HOSTED PROJECT. Real
 * Postgres and real handler code are not the same claim as "the deployed
 * project behaves this way": PostgREST is translated here rather than run
 * (`pg-supabase-client.js`), there is no GoTrue, no edge-runtime and no network
 * boundary. What this file can say about the HOSTED plane is nothing at all: it
 * makes zero network calls (§13 asserts it), so that plane's schema and its
 * deployed handlers are UNKNOWN to every run of this chain.
 *
 * THIS PARAGRAPH USED TO STATE TWO FACTS AND BOTH WERE WRONG BY 2026-09-01. It
 * said "55 migrations are written" (there are 56, and the run prints the number
 * it actually applied) and "as of 2026-08-30, zero are applied to the hosted
 * plane" (never measured by anything here). A count typed into a comment and a
 * claim about a remote system are the same defect wearing two hats — neither is
 * derived from anything, so both rot silently and are quoted as evidence while
 * they do. Numbers here now come from the run; the remote plane is not
 * characterised at all. Only a real deploy closes that, and it is the founder's.
 *
 * AND, SINCE THIS RUN CALLS `verify`, ONE MORE THING IT DOES NOT PROVE. In
 * production `verify` is a SEPARATE ISOLATE from `report` — its own header says
 * so in its first line, and that separation is part of what "independent
 * Verdict writer" means. Here all three handlers are imported into ONE deno
 * process: one module graph, one `Deno.env`, one patched global `fetch`. What
 * the sections below prove about verify's independence is about its LOGIC — it
 * reads `passed` out of storage, ignores `body.passed`, and refuses a browser
 * credential — and NOTHING about process isolation. The end-of-run block says
 * this too; a limit stated only in a header is a limit nobody reads.
 *
 * ── WHY EVERY ASSERTION HAS A COUNTER-CASE ─────────────────────────────────
 *
 * A check that has only ever seen the passing input has not been shown to
 * discriminate — `accept.sh:33-39` is this repository's standing receipt for
 * that (a floor of 1096 against an accepted 1932 would have printed PASS with
 * 44% of the suite deleted). So each of the things this rig exists to assert is
 * run twice, once against an input that must pass and once against an input
 * that must FAIL, and both halves have to come out right:
 *
 *   1. close does not mint a PASS   ↔ verify DOES write one, from storage
 *   2. the skill reaches disk       ↔ a revoked skill LEAVES disk
 *   3. the digest is recomputable   ↔ one changed byte moves it
 *   4. learnings stores a row       ↔ a foreign standing stores nothing
 *   5. evidence is recorded, and
 *      `columns_present: true`      ↔ on a schema without the columns the
 *                                     Verdict still lands, `columns_present`
 *                                     is FALSE, and nothing was stored
 *   6. a relative critique path is
 *      recorded                     ↔ an ABSOLUTE one is refused, and
 *                                     `evidence_recorded` stops naming it
 *   7. `skills_granted` is the
 *      cloud's own claim-time row   ↔ the same field sent on the wire by the
 *                                     worker never reaches the column
 */

import { createClient, raw, rows, stats } from "./pg-supabase-client.js";
import { hashCliToken } from "../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../supabase/", import.meta.url);
const REPO_BASE = Deno.env.get("ST_FAKE_REPO") || "";
/* decodeURIComponent, because a checkout can live under "Mobile Documents"
 * and "my project dir" — a `pathname` hands the spaces back as %20 and node
 * answers MODULE_NOT_FOUND for a file that is plainly there. The same class of
 * defect migrations-apply-check.sh:66 already carries a comment about. */
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);

if (!REPO_BASE) throw new Error("ST_FAKE_REPO is not set — scripts/local-plane-check.sh sets it");

/* ── no network. Any real fetch is a defect in the rig, not a result ─────── */
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`local-plane: unexpected real fetch — ${args[0]}`);
};

/* ── the real handlers, unmodified, with Deno.serve intercepted ──────────── */
/* `verify` is here for the same reason `workspace` and `report` are: it is the
 * handler that owes the write. Loading it does NOT reproduce the isolate
 * boundary production puts between it and `report` — see the header. */
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report", "verify"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=local-plane");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://local.plane.invalid");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "local-plane-no-hosted-project");

/* Read the instant AFTER the handlers were imported — these bytes are the ones
 * that will answer every call below, whatever the tree does afterwards. It is
 * read again at the end, and the two are reported separately: "clean at import,
 * dirty at finish" is a different and far more actionable fact than either
 * alone, and it is the one this rig actually produced on 2026-08-30. */
const PLANE_AT_IMPORT = await gitFact([
  "status", "--porcelain", "--", "supabase/functions", "supabase/migrations",
]);

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

/* ── WIRE-CHECK: one planted defect per run, never more ──────────────────────
 *
 * A gate nobody has watched refuse is not a gate. Each of the four things this
 * rig exists to assert has a named defect below that BREAKS THE WORLD THE
 * CHECK OBSERVES — a row deleted from the cluster, a grant removed, a file
 * appearing between two digests — and the run is then expected to go red.
 *
 * WHY THE DEFECTS ARE PLANTED IN THE DATABASE AND THE TEMP DIRECTORY RATHER
 * THAN IN THE PRODUCT. `supabase/functions/**` is not this lane's to edit, and
 * an out-of-lane edit is not made even as a to-be-restored mutation. The
 * cluster and the throwaway repo ARE this rig's own, and breaking them is
 * indistinguishable, from the check's point of view, from the product breaking:
 * `missionVerdictState` cannot tell a verdict row that should not be there from
 * one a bad close minted, and `materializeSkills` cannot tell a grant that was
 * revoked from one that never transported.
 *
 * The product mutations that are NOT run here, named so the gap is on the
 * record rather than implied: making `missionVerdictState` answer PASS on
 * absence (_shared/verdict-evidence.ts), making `close` write its own verdict
 * row (report/index.ts), and making `verdictEvidenceColumns` return `{}` while
 * still reporting a populated `evidence_recorded`
 * (_shared/verdict-evidence-write.ts). All three are edge-hand's files.
 *
 * `evidence-only-in-the-response` is the in-lane stand-in for that third one,
 * and it is the defect this rig most has to notice now that it calls `verify`
 * instead of writing the row itself. It NULLs the five columns in the cluster
 * after the 200 comes back, so the response still says
 * `evidence_recorded: {machine_reported: [...], columns_present: true}` while
 * the row holds nothing. That is EXACTLY what a handler that reported evidence
 * and wrote none would look like from this side — and a rig that grades the
 * response body instead of the database would stay green through it, which
 * would make calling the real handler no improvement at all over the SQL it
 * replaced.
 *
 *   ST_LOCAL_PLANE_MUTATE=<name> ./scripts/local-plane-check.sh --wire-check
 */
const MUTATE = Deno.env.get("ST_LOCAL_PLANE_MUTATE") || "";

/**
 * Each mutation, and THE CHECK IT MUST TURN RED — not merely "some check".
 *
 * WHY THIS MAP EXISTS, measured on 2026-08-31. The verdict pledge migration
 * `20260901093000_a_verdict_that_cites_nothing_cannot_say_pass.sql` meets a
 * fixture in §10/§11 that has not been updated for it, and a clean run of this
 * chain is FOUR checks red today for that reason alone. While that is true,
 * `failures > 0` is satisfied before a single defect is planted: every mutated
 * run would report "the gate REFUSED" and exit 0 without any of them having
 * been noticed at all. A count is not a discrimination. `cycle-lock.test.sh`
 * carries the same scar in its header — a case that passed for a reason that
 * had nothing to do with what it claimed to prove.
 *
 * So a mutated run now passes only when the NAMED check went red, and an
 * unnamed mutation is a hard error rather than a permissive default: a new
 * defect with no expectation must not inherit a green from someone else's red.
 * The substrings are labels from `check()` calls below; if one stops matching,
 * this goes red and says which — which is the correct answer to a check that
 * was renamed or removed.
 */
const MUTATION_EXPECT = Object.freeze({
  "verdict-absence-not-real": "no verdict row derives UNVERIFIED",
  "skill-never-transported": "the claim carries the granted skill",
  "digest-compared-to-itself": "independent shell recomputation agree",
  "learnings-not-read-back": "the rows are in Postgres, with the standing",
  "evidence-only-in-the-response": "the handler wrote pack_digest",
  /* §10/§11 — the two halves of "storage decided, not the body", added with the
   * 2026-09-01 citation repair. The first empties the verifier's cited checks,
   * which is precisely the state this file was in before that repair, and must
   * drive the plane back to INCONCLUSIVE. The second makes the RIG send
   * `passed: true`, so the row's `passed: true` would no longer be a contrast
   * with anything — the input that turns that assertion from a check into a
   * coincidence, fed to it deliberately. */
  "verdict-cited-nothing": "storage decided, not the body",
  "the-body-said-pass": "the contrast is asserted, not assumed",
  /* §14 — criterion 7. The first proves the section asserts the BUNDLE and not
   * only the agents row (the grants are deleted and the row is left alone, so
   * a section that checked only the row stays green). The second proves the
   * commit-marker assertion discriminates: the employee is born live, with
   * every compensating write already wedged, so nothing but the marker itself
   * could have kept it out of the headcount. */
  "bundle-granted-in-name-only": "the SKILL BUNDLE IS GRANTED",
  "employee-born-live": "the employee is STILL not live",
  /* §15 — the product's OWN hire path, which nothing executed until today. The
   * first removes the grants after the 200 has been sent, so the response still
   * says four while the cluster holds none: a rig that graded the body and not
   * the rows would stay green, and that is the difference between measuring the
   * handler and quoting it. The second overwrites the SKILL.md between the
   * writer's report and the read, because "materializeSkills said it wrote it"
   * is not "the legal standard is on that disk". */
  "hire-granted-nothing": "the hire's BUNDLE IS GRANTED",
  "hire-legal-text-not-on-disk": "the bytes on disk are the catalogue's legal standard",
  /* §5 — the carriage row, added 2026-09-30 after the rig's missing `.upsert`
   * hid a ZERO-row carriage for a whole audit. Postgres itself refuses the
   * `skill_carries` insert (a trigger raising, the same shape as a real RLS or
   * constraint refusal PostgREST resolves into `{ error }`), so the handler
   * takes its `insert_failed` arm, not the `threw` one the missing method hit.
   * The check must go red on the claim's own account AND on the absent row. */
  "carriage-never-recorded": "the company RECORDED what it handed over",
});
const MUTATIONS = Object.freeze(Object.keys(MUTATION_EXPECT));
if (MUTATE && !MUTATIONS.includes(MUTATE)) {
  console.error(`unknown mutation ${JSON.stringify(MUTATE)} — one of: ${MUTATIONS.join(", ")}`);
  Deno.exit(2);
}

/* THE ONE LIST, AND WHY THE SHELL NOW ASKS FOR IT.
 *
 * `local-plane-check.sh --wire-check` used to carry its own hardcoded copy of
 * these names in a `for defect in …` loop. Two lists for one question, drifting
 * without a single check going red — the same defect the `KNOWN_EXECUTORS`
 * comment in `workspace/index.ts` refused one layer up, and it had already
 * happened here: §15's two defects were registered in this map, and
 * `--wire-check` planted neither, because the shell had never heard of them. A
 * mutation nobody plants is a wire-check that does not exist, and it fails
 * silently — the run still prints "every planted defect was refused".
 *
 * Printed one per line, before anything else in this file writes a word, so the
 * shell can read the list without parsing output it has to strip. */
if (Deno.env.get("ST_LOCAL_PLANE_LIST_MUTATIONS")) {
  console.log(MUTATIONS.join("\n"));
  Deno.exit(0);
}
const mutating = (name) => MUTATE === name;

let failures = 0;
/** Every label that went red, so a mutated run can be asked WHICH one did. */
const failedLabels = [];
/** EVERY label this run declared, red or green — see `MUTATION_EXPECT` below. */
const allLabels = [];
const say = (s) => console.log(s);
const check = (label, ok, detail = "") => {
  allLabels.push(label);
  say(`  ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) {
    failures++;
    failedLabels.push(label);
  }
  return ok;
};
const j = (v) => JSON.stringify(v);

/** A child process, its stdout parsed as JSON. Used for the two independent
 *  recomputations — a digest only this file can compute is not evidence. */
async function child(cmd, args, label) {
  const out = await new Deno.Command(cmd, { args, stdout: "piped", stderr: "piped" }).output();
  const text = new TextDecoder().decode(out.stdout).trim();
  const err = new TextDecoder().decode(out.stderr).trim();
  if (out.code !== 0) throw new Error(`${label} exited ${out.code}\n${err}\n${text}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} did not print JSON:\n${text}\n${err}`);
  }
}

/** `shasum -a 256 <file>` — the exact tool the column comment tells the founder
 *  to run for `self_critique_digest`, so the number this rig reports is the
 *  number the user would get, produced by their command and not by our code. */
async function shasumFile(path) {
  const out = await new Deno.Command("shasum", { args: ["-a", "256", path], stdout: "piped", stderr: "piped" }).output();
  if (out.code !== 0) throw new Error(`shasum ${path} exited ${out.code}`);
  return new TextDecoder().decode(out.stdout).trim().split(/\s+/)[0];
}

const sha256Hex = async (s) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

/**
 * WHICH BYTES WERE GRADED — the SHA and the dirty state, as two separate facts.
 *
 * `accept.sh`'s 2026-08-20 correction is the precedent and the reason: a PASS
 * can rest on uncommitted local edits, so the verdict line names the commit AND
 * the dirty state, and the two can never be read as one claim.
 *
 * MEASURED, 2026-08-30, and this is why it is here rather than a nicety. A run
 * of this rig went red on `attempt_cost.usd_source` — the stored value was the
 * one the worker sent instead of the stamped `machine:self_report` — which
 * reads exactly like a laundered self-report shipping in the product. It was
 * not. A PARALLEL LANE had a planted, to-be-restored mutation live in
 * `supabase/functions/_shared/verdict-evidence-write.ts` at the moment this
 * chain imported it; by the time the run finished the file was restored and
 * `git diff` was empty, so the evidence of the cause had already evaporated.
 * This rig imports the handler source straight off the working tree, so it
 * grades whatever is on disk at import time. A rig that does not say which
 * bytes those were cannot tell another worker's mutation from a regression, and
 * neither can whoever reads its output.
 *
 * READ TWICE, once right after the import and once at the end, because the two
 * answers are different questions. The import reading is the one that describes
 * the bytes that actually answered the calls; the finish reading catches a lane
 * that arrived mid-run. WHAT NEITHER CATCHES, said plainly: a mutation planted
 * and restored entirely between the two reads. That is the residual, it is not
 * closed, and a green from this rig is not evidence against it.
 *
 * It REPORTS and never refuses: running against uncommitted work is the normal
 * condition in this repository, and a gate that demanded a clean tree would be
 * ungateable here. The dirty line is a warning about how to read a red, not a
 * verdict on the tree.
 */
async function gitFact(args) {
  try {
    const out = await new Deno.Command("git", {
      args: ["-C", decodeURIComponent(new URL("../../", import.meta.url).pathname), ...args],
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (out.code !== 0) return null;
    return new TextDecoder().decode(out.stdout).trim();
  } catch {
    return null;
  }
}

/* ── fixtures: two companies, written as SQL because they are the rig's own
 *   setup and not part of the chain under test. Everything after this point
 *   goes through a handler. ─────────────────────────────────────────────── */

/* NOT `founder@example.com` and not the 1111…/4444… workspaces. The cluster
 * arrives with `migrations-apply-check.sh`'s OWN fixtures already in it, and
 * reusing either would make this chain silently operate on the gate's rows.
 * The overlap is deliberate otherwise: this company has to find its own rows
 * among another company's, which is the tenant scoping under load.
 *
 * The nonce is not decoration either: `workspacesForEmail` answers the OLDEST
 * workspace for an email, so a second run reusing these addresses would
 * silently operate on the first run's company — and the wire-check below runs
 * this chain five times on one cluster. */
const RUN = crypto.randomUUID().slice(0, 8);

/* A FRESH REPOSITORY PER RUN, and this is not tidiness.
 *
 * The first wire-check reused one directory across all five runs, and the
 * `.sessiontwin-skills.json` manifest left behind by the clean run made the
 * `skill-never-transported` run look like it had materialized something. A
 * shared directory turns "the skill never arrived" into "a skill is on disk
 * from last time", which is the revocation defect `materializeSkills` exists
 * to prevent, reproduced inside the thing measuring it. */
const REPO_DIR = `${REPO_BASE}/${RUN}`;
await Deno.mkdir(REPO_DIR, { recursive: true });
const OWNER = `owner-${RUN}@localplane.test`;
const MEMBER = `member-${RUN}@localplane.test`;
const OTHER_OWNER = `bob-${RUN}@othercorp.test`;
const RAW_CLI_TOKEN = `stwin_local_plane_${RUN}`;
const CLI_HASH = await hashCliToken(RAW_CLI_TOKEN);

/* Fresh ids per run so the wire-check can plant its four defects on ONE
 * cluster, one run each, without a primary-key collision standing in for a
 * refusal — a run that died on a duplicate key would look exactly like a gate
 * that caught the defect, which is the failure this whole rig is about. */
const WS = crypto.randomUUID();
const OTHER_WS = crypto.randomUUID();

/* THE LEDGER HEAD THE CLOSE CITES, in the exact shape `rejectUnsignedHead`
 * (_shared/verify-gate.ts) demands: keyed, hex hmac, a 64-character chain hash,
 * and `seq === chain_length` because a stwin ledger is 1-based and contiguous.
 *
 * It is a stand-in for a real stwin ledger and says so: nothing here recomputes
 * the mac, and nothing on the cloud side can — `head_authenticated:false` is
 * written into every verdict row for exactly that reason. What citing a
 * well-formed head buys this rig is the ability to reach the BOUND branch of
 * `decideVerdictRow` at all: an unsigned or absent head makes `unbound` true and
 * `passed` false whatever storage says, so a rig that skipped this would only
 * ever have exercised the refusal half of the verdict writer. */
const LOCAL_HEAD = {
  type: "stwin.ledger.head.v1",
  hash: await sha256Hex(`local-plane-ledger-${RUN}`),
  seq: 9,
  chain_length: 9,
  chain_ok: true,
  keyed: true,
  head_hmac: await sha256Hex(`local-plane-hmac-${RUN}`),
};

const seed = await raw(`
  insert into auth.users (id, email) values
    ('${crypto.randomUUID()}', '${OWNER}'),
    ('${crypto.randomUUID()}', '${MEMBER}'),
    ('${crypto.randomUUID()}', '${OTHER_OWNER}');

  insert into public.workspaces (id, name, owner_email, member_emails, plan, cli_token_hash)
  values ('${WS}', 'Acme', '${OWNER}',
          array['${OWNER}','${MEMBER}']::text[], 'founder', '${CLI_HASH}'),
         ('${OTHER_WS}', 'Othercorp', '${OTHER_OWNER}',
          array['${OTHER_OWNER}']::text[], 'founder', null);

  insert into public.repositories (workspace_id, full_name, status)
  values ('${WS}', 'acme/billing', 'active');
`);
if (!seed.ok) throw new Error(`fixture seed failed: ${seed.error.message}\n${seed.error.details}`);

/* Counted from the directory, not from `supabase_migrations.schema_migrations`
 * — that ledger is written by the `supabase` CLI, and this cluster was loaded
 * by psql. Reading a ledger nobody wrote would have answered "0 applied" over
 * a database with every table in it. */
let migrationCount = 0;
for await (const e of Deno.readDir(new URL("migrations/", ROOT))) {
  if (e.isFile && e.name.endsWith(".sql")) migrationCount++;
}
const applied = { n: migrationCount };

say("\n══ the whole loop on one machine ═══════════════════════════════════════");
say(`   real PostgreSQL, real handlers, no deploy, no network`);

/* ═══ 1. hire — the employee exists before anything can be granted to them ═══ */

say("\n── 1. hire_agent ───────────────────────────────────────────────────────");

const notOwner = await call("workspace", {
  action: "hire_agent", display_name: "Ada", department_id: "engineering",
}, MEMBER);
check("a non-owner is refused hire_agent",
  notOwner.status === 403 && notOwner.body.reason === "owner_only",
  `${notOwner.status} ${notOwner.body.reason ?? notOwner.body.error ?? ""}`);

const hired = await call("workspace", {
  action: "hire_agent", display_name: "Ada", department_id: "engineering",
  executor_uri: "cli://claude-code",
}, OWNER);
check("the owner hires an agent",
  hired.status === 200 && hired.body.ok === true && Boolean(hired.body.agent?.id),
  hired.body.error ?? j(hired.body).slice(0, 160));
const agentId = hired.body.agent?.id;

const agentRows = await rows(`select id::text, display_name from public.agents where workspace_id = '${WS}'`);
check("the agent is a row in Postgres, not an object in a Map",
  agentRows.length === 1 && agentRows[0].id === agentId,
  j(agentRows));

/* ═══ 2. skill_create — the inlet that did not exist this morning ═════════ */

say("\n── 2. skill_create (the inlet) ─────────────────────────────────────────");

const reserved = await call("workspace", {
  action: "skill_create", slug: "employee", title: "Take over the identity",
  trigger: "always", body: "I am the employee.",
}, OWNER);
check("the reserved slug `employee` is refused, not written",
  reserved.status === 409 && reserved.body.reason === "reserved_slug",
  `${reserved.status} ${reserved.body.reason ?? ""}`);

const SKILL_BODY = "Round at the total, never per line. Currency sub-units are the total's problem.";
const created = await call("workspace", {
  action: "skill_create", slug: "tax-rounding", title: "Round the total, not the lines",
  trigger: "billing rounding work", body: SKILL_BODY,
}, OWNER);
check("the owner creates a skill",
  created.status === 200 && created.body.ok === true && created.body.created === true,
  created.body.error ?? j(created.body).slice(0, 200));
const skillId = created.body.skill?.id;

/* WHICH OF `skill_create`'S TWO WRITE ATTEMPTS RAN — asked of the schema,
 * because the source comment is no longer a reliable answer.
 *
 * `_shared/skills-edge.ts:244-257` still says "`skills.version` MAY NOT EXIST
 * ON THIS DEPLOYMENT — the column is not in `20260827100000_skills.sql`". That
 * was true when it was written and stopped being true the same day:
 * `20260830090000_a_skill_upsert_bumps_a_version.sql` adds it, and it is in
 * this cluster. So the FIRST attempt succeeds and the 42703 retry path is not
 * reachable against this schema at all.
 *
 * The rig asks `information_schema` rather than asserting either outcome, so
 * this stays correct on a schema in either state, and reports which one ran
 * instead of pinning the one that happened to be true this afternoon. */
const versionCol = await rows(
  `select count(*)::int as n from information_schema.columns
   where table_schema='public' and table_name='skills' and column_name='version'`,
);
const hasVersion = versionCol[0].n === 1;
say(`     (skills.version is ${hasVersion ? "APPLIED" : "ABSENT"} on this cluster — `
  + `skill_create's ${hasVersion ? "first" : "second, 42703-retry"} write attempt is the one that ran)`);
check("skill_create's reported version tracking matches the schema it actually wrote to",
  created.body.skill?.version_tracked === hasVersion,
  `version_tracked=${created.body.skill?.version_tracked} column_present=${hasVersion}`);

/* AN IDENTICAL RE-SAVE WRITES NOTHING (b100898, 2026-10-06). The handler
 * answers an ACTIVE row with the same title, trigger and body from the row as
 * read: no write, no version bump. Until 2026-10-07 this section re-saved the
 * IDENTICAL skill and expected 1 → 2, so it went red the day the product
 * stopped bumping over unchanged bytes — and §5's `skills_granted` version
 * ("2") went red with it. Both halves are now asked: the identical re-save
 * keeps 1, and a real edit (the trigger changed) bumps to 2. */
const resaved = await call("workspace", {
  action: "skill_create", slug: "tax-rounding", title: "Round the total, not the lines",
  trigger: "billing rounding work", body: SKILL_BODY,
}, OWNER);
check("an IDENTICAL re-save writes nothing and keeps the version",
  resaved.status === 200 && resaved.body.created === false && resaved.body.unchanged === true
    && (!hasVersion || resaved.body.skill?.version === 1),
  `${resaved.status} created=${resaved.body.created} unchanged=${resaved.body.unchanged} version=${resaved.body.skill?.version}`);

/* THE UPSERT IS AN EDIT, NOT A SECOND SKILL — enforced by the unique index on
 * (workspace_id, slug), which only a real database has. The trigger changes,
 * so this is a write; the body does not, so every later section that reads
 * SKILL_BODY reads what is stored. */
const SKILL_TRIGGER_EDITED = "billing rounding work, invoices included";
const recreated = await call("workspace", {
  action: "skill_create", slug: "tax-rounding", title: "Round the total, not the lines",
  trigger: SKILL_TRIGGER_EDITED, body: SKILL_BODY,
}, OWNER);
check("re-creating the same slug with a changed trigger is an EDIT (created:false, a write), not a second row",
  recreated.status === 200 && recreated.body.created === false && recreated.body.unchanged !== true,
  `${recreated.status} created=${recreated.body.created}`);
const skillRowCount = (await rows(
  `select count(*)::int as n from public.skills where workspace_id = '${WS}' and slug = 'tax-rounding'`,
))[0];
check("…and the database holds exactly one row for that slug", skillRowCount.n === 1, j(skillRowCount));
if (hasVersion) {
  check("the version bumped 1 → 2 on the edit",
    created.body.skill?.version === 1 && recreated.body.skill?.version === 2,
    `${created.body.skill?.version} → ${recreated.body.skill?.version}`);
}

/* ═══ 3. skill_grant — and the tenant boundary that must refuse ══════════ */

say("\n── 3. skill_grant ──────────────────────────────────────────────────────");

const foreignHire = await call("workspace", {
  action: "hire_agent", display_name: "Bob's worker", department_id: "engineering",
}, OTHER_OWNER);
const foreignAgentId = foreignHire.body.agent?.id;
check("the other company hires its own agent",
  foreignHire.status === 200 && Boolean(foreignAgentId), j(foreignHire.body).slice(0, 120));

const crossGrant = await call("workspace", {
  action: "skill_grant", skill_id: skillId, agent_id: foreignAgentId,
}, OWNER);
check("a skill cannot be granted to another company's employee",
  crossGrant.status === 404 || crossGrant.status === 403,
  `${crossGrant.status} ${crossGrant.body.error ?? ""}`);

const granted = await call("workspace", {
  action: "skill_grant", skill_id: skillId, agent_id: agentId,
}, OWNER);
check("the owner grants the skill to their own employee",
  granted.status === 200 && granted.body.ok === true && Boolean(granted.body.grant_id),
  granted.body.error ?? j(granted.body).slice(0, 200));

const grantRows = await rows(
  `select agent_id::text, skill_id::text from public.employee_skills where workspace_id = '${WS}'`,
);
check("the grant is a row in Postgres",
  grantRows.length === 1 && grantRows[0].agent_id === agentId && grantRows[0].skill_id === skillId,
  j(grantRows));

/* ═══ 4. enqueue ════════════════════════════════════════════════════════ */

say("\n── 4. start_machine_mission → pending ──────────────────────────────────");

const enqueued = await call("workspace", {
  action: "start_machine_mission", goal: "Fix the tax rounding in billing",
  repo: "acme/billing", agent_id: agentId,
}, OWNER);
check("the owner enqueues machine work",
  enqueued.status === 200 && enqueued.body.ok === true && Boolean(enqueued.body.mission_id),
  enqueued.body.error ?? j(enqueued.body).slice(0, 200));
const missionId = enqueued.body.mission_id;

const pendingList = await call("report", {
  action: "pending", repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("the mission appears in pending, read over the CLI credential",
  pendingList.status === 200 && pendingList.body.count === 1
    && pendingList.body.missions?.[0]?.mission_id === missionId,
  j(pendingList.body).slice(0, 200));

/* ═══ 5. claim — the lease is a Postgres row lock, not a JS call stack ═══ */

say("\n── 5. claim (public.claim_mission_first, executed in Postgres) ─────────");

/* WIRE-CHECK — the grant is cut before the lease is taken, so the claim
 * transports nothing and §6's disk assertions have nothing to find. This is
 * what "the skill never reached the employee" looks like from the check's
 * side, and the check must go red rather than passing on an empty list. */
if (mutating("skill-never-transported")) {
  await raw(`delete from public.employee_skills where workspace_id = '${WS}'`);
}

/* WIRE-CHECK — the database refuses the carriage row. Planted for exactly this
 * one claim and dropped in the `finally`, because the cluster is lent to every
 * wire-check run after this one. */
const CARRIAGE_BLOCK_DROP = `
  drop trigger if exists st_lp_block_carriage on public.skill_carries;
  drop function if exists public.st_lp_block_carriage();
`;
if (mutating("carriage-never-recorded")) {
  await raw(`
    create or replace function public.st_lp_block_carriage() returns trigger
    language plpgsql as $fn$
    begin
      raise exception 'planted: this carriage row is refused';
    end $fn$;
    drop trigger if exists st_lp_block_carriage on public.skill_carries;
    create trigger st_lp_block_carriage before insert on public.skill_carries
      for each row execute function public.st_lp_block_carriage();
  `);
}

let claim1;
try {
  claim1 = await call("report", {
    action: "claim", mission_id: missionId, machine_id: "mac-one",
    repo: "acme/billing", tools: ["cli://claude-code"],
  }, RAW_CLI_TOKEN);
} finally {
  if (mutating("carriage-never-recorded")) await raw(CARRIAGE_BLOCK_DROP);
}
check("the first claim takes the lease",
  claim1.status === 200 && claim1.body.ok === true && claim1.body.mission_id === missionId,
  j(claim1.body).slice(0, 200));
const claimToken = claim1.body.claim_token;

check("the claim carries the employee's identity",
  claim1.body.employee?.display_name === "Ada", j(claim1.body.employee).slice(0, 160));
check("the claim carries the granted skill, under the claim budgets",
  claim1.body.employee?.skills?.length === 1
    && claim1.body.employee.skills[0].slug === "tax-rounding"
    && claim1.body.employee.skills[0].body === SKILL_BODY,
  j(claim1.body.employee?.skills).slice(0, 200));

/* THE CARRIAGE ROW — the company's own record that the skill was handed over,
 * and the only row the machine's later disk report can attach to. Asked here
 * because nothing asked before 2026-09-30: this rig's client had no `.upsert`,
 * `employee-grant.ts` caught the TypeError, the claim answered
 * `recorded.carriage: false` with `skill_carries: threw` in `recorded.errors`,
 * and every check above stayed green over ZERO carriage rows. The response
 * said so; nobody read it. Both halves are asserted — the claim's own account
 * AND the row in Postgres — so a claim that says "landed" over no row is red
 * too. */
const carriedRows = await rows(
  `select c.skill_id::text, c.skill_version, s.slug
     from public.skill_carries c join public.skills s on s.id = c.skill_id
    where c.mission_id = '${missionId}'`);
check("…and the company RECORDED what it handed over — the claim says carriage landed, and the skill_carries row is in Postgres",
  claim1.body.recorded?.carriage === true
    && (claim1.body.recorded?.errors ?? null)?.length === 0
    && carriedRows.length === 1 && carriedRows[0].slug === "tax-rounding",
  j({ recorded: claim1.body.recorded, rows: carriedRows }).slice(0, 300));

const claim2 = await call("report", {
  action: "claim", mission_id: missionId, machine_id: "mac-two",
  repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("a second claimant is refused by the database's own WHERE clause",
  claim2.status === 409 && claim2.body.claimed === true,
  `${claim2.status} ${j(claim2.body).slice(0, 120)}`);

const leaseRow = (await rows(
  `select lease_holder, claim_count from public.missions where id = '${missionId}'`,
))[0];
check("the lease is held in the row, and the claim was counted once",
  Boolean(leaseRow.lease_holder) && leaseRow.claim_count === 1, j(leaseRow));

/* ═══ 6. the skill reaches DISK — the whole quality mechanism ════════════ */

say("\n── 6. the skill reaches disk (morning's materializeSkills) ─────────────");

const materialized = await child("node", [
  `${HERE}materialize.mjs`, "write", REPO_DIR, JSON.stringify(claim1.body.employee ?? null),
], "materialize.mjs");

check("the SKILL.md is at <repo>/.claude/skills/tax-rounding/SKILL.md",
  materialized.skill_md_relative === ".claude/skills/tax-rounding/SKILL.md" && materialized.skill_md_exists,
  j({ path: materialized.skill_md_relative, exists: materialized.skill_md_exists }));
check("the file on disk carries the instruction the founder typed",
  typeof materialized.skill_md === "string" && materialized.skill_md.includes(SKILL_BODY),
  `${materialized.skill_md_bytes} bytes`);
check("nothing was refused on the way to disk",
  materialized.refused?.length === 0, j(materialized.refused));

/* ═══ 7. pack_digest — recomputed by two other programs ═════════════════ */

say("\n── 7. pack_digest, recomputed independently ────────────────────────────");

/* WIRE-CHECK — a file appears between the two computations. If the "they
 * agree" check were comparing a value to itself, or recomputing with the same
 * code, this would still be green. It must not be. */
if (mutating("digest-compared-to-itself")) {
  await Deno.writeTextFile(`${REPO_DIR}/.claude/skills/slipped-in.md`, "not in the first digest\n");
}

const shellDigest = await child("bash", [`${HERE}recompute-digest.sh`, REPO_DIR], "recompute-digest.sh");

check("morning's packDigest and an independent shell recomputation agree",
  materialized.pack_digest === shellDigest.pack_digest,
  `${materialized.pack_digest} vs ${shellDigest.pack_digest}`);
check("the digest is over more than nothing — it names every file it covers",
  Array.isArray(shellDigest.files) && shellDigest.files.length >= 2
    && shellDigest.files.includes(".claude/skills/tax-rounding/SKILL.md"),
  j(shellDigest.files));

/* THE COUNTER-CASE. A digest that does not move when the bytes move is not
 * evidence of anything. One byte is appended to the materialized SKILL.md and
 * BOTH implementations must land on the same, different, value. */
if (!materialized.skill_md_exists) {
  /* Reported as a failed check, never skipped in silence. A counter-case that
   * quietly does not run is the "probe that returned no problems because it
   * examined nothing" this repository has already paid for once. */
  check("the counter-case had a materialized file to change", false, "no SKILL.md on disk");
}
const tamperedShellFallback = { pack_digest: null };
let tamperedNode = { pack_digest: null };
let tamperedShell = tamperedShellFallback;
if (materialized.skill_md_exists) {
  await Deno.writeTextFile(`${REPO_DIR}/.claude/skills/tax-rounding/SKILL.md`, "\n", { append: true });
  tamperedNode = await child("node", [`${HERE}materialize.mjs`, "digest", REPO_DIR], "materialize.mjs digest");
  tamperedShell = await child("bash", [`${HERE}recompute-digest.sh`, REPO_DIR], "recompute-digest.sh");
  check("one changed byte moves the digest",
    tamperedNode.pack_digest !== materialized.pack_digest, `${tamperedNode.pack_digest}`);
  check("…and both implementations move to the SAME new value",
    tamperedNode.pack_digest === tamperedShell.pack_digest,
    `${tamperedNode.pack_digest} vs ${tamperedShell.pack_digest}`);
}

/* THE FOUNDER'S PROPOSED ONE-LINER, MEASURED RATHER THAN ASSUMED.
 * `find … | sort | xargs cat | shasum -a 256` hashes CONTENT ONLY.
 * `packDigest` (morning/lib/knowledge-pack.js:155-164) hashes rel-path, NUL,
 * content, NUL, deliberately: "two packs whose files are the same bytes under
 * different names are not the same instructions to an agent that reads them by
 * name." So the one-liner CANNOT match, and must not be made to by weakening
 * the digest. Both numbers are printed; the disagreement is the finding. */
check("the content-only one-liner does NOT equal packDigest (it hashes no path)",
  shellDigest.content_only_digest !== shellDigest.pack_digest,
  `content-only ${shellDigest.content_only_digest}`);

/* ═══ 8. step ═══════════════════════════════════════════════════════════ */

say("\n── 8. step ─────────────────────────────────────────────────────────────");

const stepNoToken = await call("report", {
  action: "step", mission_id: missionId, kind: "note", title: "no lease",
}, RAW_CLI_TOKEN);
check("a step write is refused without a live lease",
  stepNoToken.status === 403 && /claim_token required/.test(stepNoToken.body.error || ""),
  j(stepNoToken.body).slice(0, 140));

const stepOk = await call("report", {
  action: "step", mission_id: missionId, claim_token: claimToken,
  kind: "command", title: "rewrote roundTax",
}, RAW_CLI_TOKEN);
check("a step write with the live lease is accepted",
  stepOk.status === 200 && stepOk.body.ok === true && stepOk.body.written?.length === 1,
  j(stepOk.body).slice(0, 200));

/* THE CLOSED VOCABULARY, EXECUTED. `kind` decides evidence class downstream
 * (`verdict-write.ts` reads kind === "verify"), so an unknown kind must be
 * downgraded to `note` and never stored raw.
 *
 * FOUND HERE: `test/harness/supabase-plane/run.js:160` posts `kind: "edit"`
 * and asserts only `written.length === 1`. "edit" is not in STEP_KINDS, so
 * that step has always been stored as `note` and the harness never looked.
 * Not a defect in the product — `coerceStepKind` did exactly its job — but a
 * check that would not have noticed if it had not. */
const stepUnknownKind = await call("report", {
  action: "step", mission_id: missionId, claim_token: claimToken,
  kind: "edit", title: "an unknown kind",
}, RAW_CLI_TOKEN);
check("an unknown kind is downgraded to `note`, never stored raw",
  stepUnknownKind.body.written?.[0]?.kind === "note", j(stepUnknownKind.body.written));

/* AND A WORKER CANNOT MINT EVIDENCE BY STUFFING A VERDICT INTO A NOTE. The
 * rewrite to `WorkerClaimedVerdict` lands in a real jsonb column here, so what
 * is asserted is what the DATABASE holds and not what the handler returned. */
const stepSmuggle = await call("report", {
  action: "step", mission_id: missionId, claim_token: claimToken,
  kind: "note", title: "I verified myself",
  payload: { stwin_type: "VerificationVerdict", passed: true },
}, RAW_CLI_TOKEN);
check("a self-declared VerificationVerdict in a note is rewritten before it is stored",
  stepSmuggle.status === 200, j(stepSmuggle.body).slice(0, 160));

/* THE HONEST HALF OF THE SAME PAIR, and the artifact §10 cannot run without.
 *
 * Identical payload to the smuggle above; the only difference is `kind`. The
 * local runtime's supervisor writes this one (stwin/src/supervise.js —
 * `verify(... verifier: "independent-verifier")`), and `verdict-write.ts`
 * counts a step as independent evidence only when kind IS `verify` AND the
 * verifier name is on `ACCEPTED_INDEPENDENT_VERIFIERS`. Sending both shapes
 * down the same wire, one paragraph apart, is what makes the relabelling gate a
 * measurement rather than a claim: it must relabel the note and leave this one
 * alone. */
/* WHAT THIS STEP CITES, AND WHY IT HAS TO CITE ANYTHING (2026-09-01).
 *
 * Until today this payload carried `verdict: "PASS"` and NO list of checks.
 * That was written before migration
 * `20260901093000_a_verdict_that_cites_nothing_cannot_say_pass.sql`, which
 * answers the "[].every is true on empty" scar: a PASS or FAIL whose evidence
 * array is empty is refused by `verdicts_a_measured_verdict_cites_evidence`,
 * and `decideVerdictRow` (verdict-write.ts:771-816) records it INCONCLUSIVE
 * with the absence named. So the uncited step above made `verify` answer
 * `passed:false` — correctly — and FOUR assertions in §10/§11 went red against
 * a plane that was behaving exactly as designed.
 *
 * THE REPAIR IS THIS PAYLOAD, NOT THOSE ASSERTIONS. Every one of them is
 * byte-identical to what it was before this change: the body below still sends
 * `passed: false` and §10 still demands the row come out `passed: true`, and
 * `head_authenticated` is still asserted. Relaxing either to accept
 * INCONCLUSIVE would have deleted the only thing they exist to prove — that
 * STORAGE decides a Verdict and the caller does not — and written the
 * false-PASS hole back into the expectations. The same repair was made the same
 * way on the hosted `live-smoke` suite, with not one line of the plane changed.
 *
 * THE ENTRIES ARE THE SHAPE `observation()` ADMITS and nothing wider: an entry
 * must NAME the check it ran (`id`) and RULE on it with one of the closed four
 * (`status`). `judged` separates a deterministic measurement from a model's
 * opinion — both of these are deterministic, so neither is dressed as one.
 * They describe THIS chain's mission ("Fix the tax rounding in billing", whose
 * worker step above is `rewrote roundTax`); a citation about some other work
 * would be a fabricated measurement, which that migration refuses by name.
 *
 * THIS DOES NOT MAKE A CITATION UNFORGEABLE and must never be read as if it
 * did — verdict-write.ts:300-310 says so itself. The rig is playing the machine
 * here exactly as it plays it for `pack_digest`, and the trust boundary is the
 * machine credential, not the honesty of this array. */
const VERIFIER_RESULTS = [
  {
    id: "npm test",
    status: "PASS",
    judged: "deterministic",
    detail: "billing suite green after the rounding change",
    exit_code: 0,
  },
  {
    id: "roundTax rounds at the total, not per line",
    status: "PASS",
    judged: "deterministic",
    detail: "the two-line invoice totals once, so the half-cent is not paid twice",
  },
];

const verifyStep = await call("report", {
  action: "step", mission_id: missionId, claim_token: claimToken,
  kind: "verify", title: "independent-verifier: PASS",
  payload: {
    stwin_type: "VerificationVerdict",
    verifier: "independent-verifier",
    passed: true,
    verdict: "PASS",
    /* WIRE-CHECK `verdict-cited-nothing` sends this step with an EMPTY list,
     * which is the exact state this file was in before 2026-09-01. It must put
     * §10's "storage decided, not the body" back into the red — that is what
     * proves the four assertions below were repaired by teaching the fixture to
     * cite and not by loosening what they demand. */
    results: mutating("verdict-cited-nothing") ? [] : VERIFIER_RESULTS,
  },
}, RAW_CLI_TOKEN);
check("the local verifier's own VerificationVerdict is accepted under kind `verify`",
  verifyStep.status === 200 && verifyStep.body.written?.[0]?.kind === "verify",
  j(verifyStep.body.written));

const stepRows = await rows(
  `select seq, kind, title, payload->>'stwin_type' as stwin_type
   from public.mission_steps where mission_id = '${missionId}' order by seq`,
);
check("the step is a row in Postgres, with a sequence the database ordered",
  stepRows.some((s) => s.kind === "command" && s.title === "rewrote roundTax"),
  j(stepRows).slice(0, 300));
/* The `kind === "note"` qualifier is NOT a loosening of what this asserted
 * before. It was `!stepRows.some(stwin_type === "VerificationVerdict")` over the
 * whole mission, which was only correct while no honest verify step existed in
 * this chain; one does now, four lines up. The claim being made is the precise
 * one — a NOTE never carries that class, a `verify` step does — and it fails if
 * the relabelling stops, exactly as before. */
check("…and Postgres holds `WorkerClaimedVerdict` in the note, not the class the worker asked for",
  stepRows.some((s) => s.kind === "note" && s.stwin_type === "WorkerClaimedVerdict")
    && !stepRows.some((s) => s.kind === "note" && s.stwin_type === "VerificationVerdict")
    && stepRows.some((s) => s.kind === "verify" && s.stwin_type === "VerificationVerdict"),
  j(stepRows.map((s) => `${s.kind}:${s.stwin_type}`)));

/* ═══ 9. close — and the verdict state that follows ═════════════════════ */

say("\n── 9. close does NOT mint a PASS ───────────────────────────────────────");

const closed = await call("report", {
  action: "close", mission_id: missionId, claim_token: claimToken, passed: true,
  summary: "Rewrote roundTax to round at the total",
  /* Cited so `verify` has a head to compare against. `closeClaimGate` runs
   * `rejectUnsignedHead` the moment this key is present, so an unsigned or
   * malformed head fails the CLOSE — one of the two governed-path refusals
   * `verify-gate.ts` exists for, and it is on the pass side here. */
  local_head: LOCAL_HEAD,
}, RAW_CLI_TOKEN);
check("close succeeds",
  closed.status === 200 && closed.body.ok === true && closed.body.status === "completed",
  j(closed.body).slice(0, 200));
check("the worker said passed:true and close still answers verified:false, verdict:null",
  closed.body.verified === false && closed.body.verdict === null, j(closed.body).slice(0, 200));

const verdictCount = (await rows(
  `select count(*)::int as n from public.verdicts where mission_id = '${missionId}'`,
))[0];
check("close wrote NO verdict row at all", verdictCount.n === 0, j(verdictCount));

/* AND THE HEAD IS IN STORAGE, AS A CITATION. `close` writes it under
 * `kind: "ledger_head"` with `source: "worker_close"` and a detail that says
 * "Worker citation — not a Verdict" — the row §10's `headDisagreement` compares
 * against, and the reason a machine cannot describe one chain at close and a
 * different one at verify. */
const headRows = await rows(
  `select payload->'local_head'->>'hash' as hash, payload->>'source' as source
   from public.mission_steps where mission_id = '${missionId}' and kind = 'ledger_head'`,
);
check("close stored the cited ledger head as a citation, not as a Verdict",
  headRows.length === 1 && headRows[0].hash === LOCAL_HEAD.hash
    && headRows[0].source === "worker_close",
  j(headRows));

/* WIRE-CHECK — a passing verdict row exists at the moment the "no verdict row
 * → UNVERIFIED" assertion runs. From `missionVerdictState`'s side this is
 * exactly what a `close` that minted its own PASS would look like, and it is
 * the single thing this whole rig most has to notice. */
if (mutating("verdict-absence-not-real")) {
  /* THIS PLANT STOPPED PLANTING, AND NOTHING SAID SO (measured 2026-09-01).
   *
   * It used to insert `(workspace_id, mission_id, attempt, passed)` and nothing
   * else — the legacy two-column shape. Under migration 20260901090000 the
   * BEFORE INSERT trigger `verdicts_verdict_follows_passed` rewrites exactly
   * that shape to `verdict := 'PASS'`, and then 20260901093000's
   * `verdicts_a_measured_verdict_cites_evidence` refuses a PASS citing nothing.
   * So the INSERT was REJECTED, `raw()`'s result was never read, no row was
   * planted, and the assertion below stayed green — reported as "NOT CAUGHT",
   * which is the honest reading of a defect that was never in place.
   *
   * It was invisible until today only because `--wire-check` was itself gated
   * behind `rc -eq 0` (see local-plane-check.sh): the same migration that broke
   * this plant also turned the suite red, which switched off the one thing that
   * would have reported it. Two locks, one key.
   *
   * The row now carries the word and a citation, which is what a `close` that
   * minted its own PASS would have to write on TODAY's schema — so the defect
   * is the same defect, expressed in the shape the database will accept. The
   * plant is asserted to have landed, the way §14's planted grant failure
   * already asserts it: a mutation nobody confirmed is a mutation that proves
   * nothing about the check it was aimed at. */
  const planted = await raw(
    `insert into public.verdicts (workspace_id, mission_id, attempt, passed, verdict, evidence)
     values ('${WS}', '${missionId}', 1, true, 'PASS',
             '[{"id":"npm test","status":"PASS"}]'::jsonb)`,
  );
  check("the planted verdict row is actually in place",
    planted.ok, planted.ok ? "" : `${planted.error?.code} ${planted.error?.message}`);
}

const detail = await call("workspace", { action: "mission_detail", mission_id: missionId }, OWNER);
check("mission_detail reads ok", detail.status === 200 && detail.body.ok === true, detail.body.error ?? "");
check("a closed mission with no verdict row derives UNVERIFIED, sourced to absence",
  detail.body.verdict_state === "UNVERIFIED"
    && detail.body.verdict === null
    && detail.body.verdict_state_source === "absence"
    && detail.body.verdict_present === false,
  j({
    state: detail.body.verdict_state,
    source: detail.body.verdict_state_source,
    present: detail.body.verdict_present,
  }));

/* ═══ 10. verify — the REAL handler writes the Verdict and its evidence ══ */

say("\n── 10. verify (the independent Verdict writer, on the real handler) ────");

/* NULL when there was no pack at all, never an empty-string digest —
 * `verdict-evidence.ts:336` is explicit: "NULL = no pack ran, never a zero
 * digest". Reporting '' here would be teaching the column to lie. This is the
 * value the SHELL implementation produced (`recompute-digest.sh`), so what ends
 * up in the row is a number a second program computed from the tree — the whole
 * point of the column, exercised rather than described. */
const digestForVerdict = tamperedShell.pack_digest ?? shellDigest.pack_digest ?? null;

/* A REAL FILE, so `self_critique_digest` is a digest OF something. Written under
 * `.sessiontwin/`, deliberately NOT under `.claude/skills/`, so it cannot move
 * the pack digest §7 just measured. */
await Deno.mkdir(`${REPO_DIR}/.sessiontwin`, { recursive: true });
const CRITIQUE_REL = ".sessiontwin/self-critique.md";
await Deno.writeTextFile(
  `${REPO_DIR}/${CRITIQUE_REL}`,
  "# Self-critique\n\nI rounded at the total. I did not add a JPY case and said so.\n",
);
const critiqueDigest = await shasumFile(`${REPO_DIR}/${CRITIQUE_REL}`);

/* THE BROWSER CANNOT WRITE A VERDICT. `requireMachineCredential` is the first
 * gate in the handler and a user_jwt is refused by name. The founder clicking
 * in their own company is not the independent verifier. */
const verifyAsBrowser = await call("verify", { mission_id: missionId }, OWNER);
check("a browser session cannot write a Verdict, whatever it sends",
  verifyAsBrowser.status === 403 && verifyAsBrowser.body.reason === "jwt_forbidden_for_machine",
  `${verifyAsBrowser.status} ${verifyAsBrowser.body.reason ?? verifyAsBrowser.body.error ?? ""}`);

/* THE OTHER GOVERNED-PATH REFUSAL, and one `verdict-write.ts` records as having
 * had no test naming it anywhere: a machine that closed against one chain and
 * asks for a Verdict against another. Absence is not disagreement — only two
 * present, comparable, differing hashes are — so this cites a well-formed head
 * with one byte of identity changed. */
const wrongHead = { ...LOCAL_HEAD, hash: await sha256Hex(`another-chain-${RUN}`) };
const disagree = await call("verify", { mission_id: missionId, local_head: wrongHead }, RAW_CLI_TOKEN);
check("a cited head that disagrees with the one stored at close is refused",
  disagree.status === 409 && disagree.body.reason === "head_disagree",
  `${disagree.status} ${disagree.body.reason ?? disagree.body.error ?? ""}`);

/* THE REAL CALL. Three things in this body are the machine trying it on, and
 * every one of them has to fail:
 *   · `passed: false` — while storage holds a PASS. `decideVerdictRow` takes
 *     `bodyPassed` only to `void` it; the row must come out passed:true.
 *   · `skills_granted` — the ONE column the cloud fills from its own rows. The
 *     worker's version of it must never reach the column.
 *   · `attempt_cost.usd_source: "ledger:attempt_cost"` — a self-reported dollar
 *     wearing the one source string `MissionDetailView`'s `isLedgerCostSource`
 *     allowlist accepts. Laundering a claim into a measurement on the founder's
 *     headline is the exact move `verdict-evidence-write.ts` stamps over. */
const verifyBody = {
  mission_id: missionId,
  local_head: LOCAL_HEAD,
  /* `false` on every real run. `the-body-said-pass` flips it to true so the
   * check below can be watched refuse — see MUTATION_EXPECT. */
  passed: mutating("the-body-said-pass"),
  pack_digest: digestForVerdict,
  self_critique_path: CRITIQUE_REL,
  self_critique_digest: critiqueDigest,
  attempt_cost: {
    wall_seconds: 41.5,
    input_tokens: 18240,
    output_tokens: 2110,
    usd: 0.42,
    usd_source: "ledger:attempt_cost",
  },
  skills_granted: [{ slug: "forged-by-the-worker", version: "9" }],
};

const verdictCall = await call("verify", verifyBody, RAW_CLI_TOKEN);
check("verify writes the Verdict this rig used to insert in SQL",
  verdictCall.status === 200 && verdictCall.body.ok === true
    && Boolean(verdictCall.body.verdict_id),
  verdictCall.body.error ?? j(verdictCall.body).slice(0, 200));
check("the caller sent passed:false and the Verdict is passed:true — storage decided, not the body",
  verdictCall.body.passed === true && verdictCall.body.unbound === false,
  `passed=${verdictCall.body.passed} unbound=${verdictCall.body.unbound} verifier=${verdictCall.body.verifier}`);
/* THE CHECK ABOVE IS A CONTRAST, AND A CONTRAST NEEDS BOTH SIDES NAMED. It
 * reads only the ROW, so it would stay green if this rig quietly started
 * sending `passed: true` — the row would be true because the caller asked for
 * it, and an assertion that cannot tell those two apart is not asserting that
 * storage won. Nothing pinned the input until now; this pins it, so the pair
 * fails rather than falls silent. Added 2026-09-01 with the citation repair.
 * It STRENGTHENS the assertion above and replaces no part of it. */
check("…and the body it decided against really did say passed:false — the contrast is asserted, not assumed",
  verifyBody.passed === false,
  `body.passed=${verifyBody.passed}`);

/* `evidence_recorded` — the field edge-hand built so nothing downstream can read
 * a self-report as a measurement. It is the `lease_checked` shape: which fields
 * the MACHINE claimed, which the CLOUD wrote from rows only it can write, and
 * whether any of it is authenticated (never). */
const rec = verdictCall.body.evidence_recorded;
check("evidence_recorded names the four fields the MACHINE reported, in order",
  j(rec?.machine_reported)
    === j(["pack_digest", "self_critique_path", "self_critique_digest", "attempt_cost"]),
  j(rec?.machine_reported));
check("…and the one the CLOUD recorded from its own claim-time row",
  j(rec?.cloud_recorded) === j(["skills_granted"]), j(rec?.cloud_recorded));
check("…and says out loud that nothing here is authenticated, on a plane that HAS the columns",
  rec?.evidence_authenticated === false && rec?.columns_present === true,
  j({ authenticated: rec?.evidence_authenticated, columns: rec?.columns_present }));

/* WIRE-CHECK — the five columns are emptied AFTER the 200 came back. The
 * response above still reports a full `evidence_recorded`; the row now holds
 * nothing. Every check below reads POSTGRES, so all of them must go red. A rig
 * that graded `verdictCall.body` would sail through this, and calling the real
 * handler would have bought nothing. */
if (mutating("evidence-only-in-the-response")) {
  await raw(`update public.verdicts set pack_digest = null, skills_granted = null,
             self_critique_path = null, self_critique_digest = null, attempt_cost = null
             where mission_id = '${missionId}'`);
}

const verdictId = String(verdictCall.body.verdict_id || "");
const vrow = verdictId
  ? ((await rows(
    `select id::text as id, attempt, passed, unbound, head_authenticated, pack_digest,
            self_critique_path, self_critique_digest,
            skills_granted::text as skills_granted, attempt_cost::text as attempt_cost
     from public.verdicts where id = '${verdictId}'`,
  ))[0] ?? {})
  : {};

/* NOTHING ON THIS CHAIN'S PATH INSERTS A VERDICT ROW. The only
 * `insert into public.verdicts` left in this file is the §9 planted defect,
 * which runs under ST_LOCAL_PLANE_MUTATE and never on a clean run. So whatever
 * the five assertions below read out of Postgres was put there by
 * `verify/index.ts`. */
check("the handler wrote pack_digest — the number the shell implementation produced",
  vrow.pack_digest === digestForVerdict && vrow.pack_digest !== null,
  `${vrow.pack_digest}`);
check("the handler wrote the critique path and a digest of the file's real bytes",
  vrow.self_critique_path === CRITIQUE_REL && vrow.self_critique_digest === critiqueDigest,
  j({ path: vrow.self_critique_path, digest: vrow.self_critique_digest }));

const grantedCol = JSON.parse(vrow.skills_granted ?? "null");
check("skills_granted is the CLOUD's claim-time record, and the worker's own list never reached it",
  Array.isArray(grantedCol) && grantedCol.length === 1
    && grantedCol[0].slug === "tax-rounding" && grantedCol[0].version === "2"
    && !JSON.stringify(grantedCol).includes("forged-by-the-worker"),
  j(grantedCol));

const costCol = JSON.parse(vrow.attempt_cost ?? "null");
check("the machine's dollar is stamped `machine:self_report`, never the ledger source it asked for",
  costCol?.usd === 0.42 && costCol?.usd_source === "machine:self_report"
    && costCol?.source === "machine_reported" && costCol?.wall_seconds === 41.5,
  j(costCol));
check("the row itself says the head was never authenticated",
  vrow.head_authenticated === false && vrow.passed === true,
  j({ head_authenticated: vrow.head_authenticated, passed: vrow.passed }));

/* THE PROVENANCE THAT OUTLIVES THE RESPONSE. `verdicts` has no column for "who
 * says so", so verify leaves one cloud-authored note on the mission timeline —
 * `kind: "note"` deliberately, because a statement ABOUT evidence must never be
 * countable AS evidence (`verdict-write.ts` reads only kind === "verify"). */
const evNotes = await rows(
  `select kind, title, detail, payload->>'source' as source,
          payload->>'columns_present' as columns_present
   from public.mission_steps where mission_id = '${missionId}'
     and payload->>'stwin_type' = 'VerdictEvidence' order by seq`,
);
check("verify left exactly one cloud-authored evidence note, under a source no worker can post",
  evNotes.length === 1 && evNotes[0].source === "cloud_verify" && evNotes[0].kind === "note",
  j(evNotes.map((n) => ({ kind: n.kind, source: n.source, title: n.title }))));
check("…and it tells the founder the machine's half is the worker's account, not a measurement",
  /not something this side measured/i.test(evNotes[0]?.detail || "")
    && /Recorded by the company from its own rows: skills_granted/.test(evNotes[0]?.detail || ""),
  (evNotes[0]?.detail || "(no note)").slice(0, 120));

/* AND IT REACHES THE ROOM THE USER IS ACTUALLY LOOKING AT. §7 of THE-COMPANY.md: the
 * founder is not the polling loop. `appendStoredVerdictChat` is best-effort
 * inside the handler, so a silent failure here would be invisible without a
 * read-back. */
const chatRows = await rows(
  `select role, cite from public.employee_chat_messages where workspace_id = '${WS}' order by created_at`,
);
check("the Verdict reached the employee's chat thread, cited to verify",
  chatRows.some((c) => c.cite === "Verdict · verify" && c.role === "system"),
  j(chatRows.map((c) => `${c.role}/${c.cite}`)));

const detail2 = await call("workspace", { action: "mission_detail", mission_id: missionId }, OWNER);
check("with the handler's Verdict present, the state is no longer UNVERIFIED",
  detail2.body.verdict_state !== "UNVERIFIED" && detail2.body.verdict_present === true,
  j({ state: detail2.body.verdict_state, source: detail2.body.verdict_state_source }));
check("the pack_digest the founder reads is the one the INDEPENDENT shell implementation computed",
  detail2.body.verdict_evidence?.pack_digest === digestForVerdict
    && digestForVerdict === (tamperedShell.pack_digest ?? shellDigest.pack_digest),
  `${detail2.body.verdict_evidence?.pack_digest}`);
check("skills_granted is a list, never merged with NULL-means-unknown",
  Array.isArray(detail2.body.verdict_evidence?.skills_granted)
    && detail2.body.verdict_evidence.skills_granted_count === 1,
  j(detail2.body.verdict_evidence?.skills_granted));
check("the critique is present with its digest, and the dollar carries a source the UI's allowlist refuses",
  detail2.body.verdict_evidence?.self_critique?.present === true
    && detail2.body.verdict_evidence.self_critique.digest === critiqueDigest
    && detail2.body.verdict_evidence.attempt_cost?.usd_source === "machine:self_report",
  j(detail2.body.verdict_evidence?.attempt_cost));

/* THE COUNTER-CASE FOR THE CRITIQUE PATH — an ABSOLUTE path, which is the
 * customer's machine leaking into this company's database
 * (`relativeEvidencePath`, and `morning/lib/scan-map.js:6` behind it: "paths,
 * counts and digests go up — file contents never"). It must be dropped, the
 * digest must go with it because a digest of nothing named is unattributable,
 * and `evidence_recorded` must STOP NAMING BOTH — a record that lists what it
 * refused to store is a record that lies about itself. */
const leaked = await call("verify", {
  ...verifyBody,
  self_critique_path: `/Users/dev/sessiontwin/${CRITIQUE_REL}`,
}, RAW_CLI_TOKEN);
const leakedRow = String(leaked.body.verdict_id || "")
  ? ((await rows(
    `select attempt, self_critique_path, self_critique_digest, pack_digest
     from public.verdicts where id = '${String(leaked.body.verdict_id)}'`,
  ))[0] ?? {})
  : {};
check("a second verify is attempt 2, not a duplicate and not a refusal",
  leaked.status === 200 && leakedRow.attempt === Number(vrow.attempt) + 1,
  `attempt ${vrow.attempt} → ${leakedRow.attempt}`);
check("an ABSOLUTE critique path is refused rather than stored, and its digest goes with it",
  leakedRow.self_critique_path === null && leakedRow.self_critique_digest === null
    && leakedRow.pack_digest === digestForVerdict,
  j({ path: leakedRow.self_critique_path, digest: leakedRow.self_critique_digest }));
check("…and evidence_recorded stops naming the two fields it did not record",
  Array.isArray(leaked.body.evidence_recorded?.machine_reported)
    && !leaked.body.evidence_recorded.machine_reported.includes("self_critique_path")
    && !leaked.body.evidence_recorded.machine_reported.includes("self_critique_digest")
    && leaked.body.evidence_recorded.machine_reported.includes("pack_digest"),
  j(leaked.body.evidence_recorded?.machine_reported));

/* ═══ 11. the missing-column fallback — functions and migrations ship apart ═ */

say("\n── 11. the fallback: a Verdict on a plane whose migration has not run ──");

/* WHY THIS PATH EXISTS AT ALL. `supabase functions deploy` and `supabase db
 * push` are separate commands run at separate times, so `verify` can reach a
 * plane whose `verdicts` predates 20260830093000 — the live plane was deployed
 * 2026-08-22 and that migration is dated 2026-08-30. Assuming the columns would
 * turn every Verdict on such a plane into a 500: evidence that did not exist
 * yesterday would have destroyed the artifact that did.
 *
 * HOW THE OLD SCHEMA IS PRODUCED, SAID EXACTLY. The five columns are RENAMED
 * out of the way on this throwaway cluster and renamed back afterwards. A
 * rename is chosen over a drop because it preserves the type, the comment and
 * the data — the wire-check runs this chain six times on ONE lent cluster, and
 * a grader that damages the world it borrowed is the `cycle-lock.test.sh`
 * defect (a test that corrupted the live lock it existed to check) reproduced
 * here. What Postgres then answers is its own 42703; a deployed plane answers
 * PGRST204 out of PostgREST's schema cache instead. `isMissingEvidenceColumn`
 * matches both and only one of them is executed here, which the end-of-run
 * block says out loud. */
const FIVE = ["pack_digest", "skills_granted", "self_critique_path", "self_critique_digest", "attempt_cost"];
const columnsPresent = async () =>
  (await rows(
    `select count(*)::int as n from information_schema.columns
     where table_schema = 'public' and table_name = 'verdicts'
       and column_name in (${FIVE.map((c) => `'${c}'`).join(", ")})`,
  ))[0].n;

const hid = await raw(FIVE.map((c) => `alter table public.verdicts rename column ${c} to ${c}__hidden;`).join("\n"));
check("the probe put this cluster's `verdicts` back to before 20260830093000",
  hid.ok && (await columnsPresent()) === 0,
  hid.ok ? "0 of 5 evidence columns" : `${hid.error?.code} ${hid.error?.message}`);

/* try/finally, and the `finally` is the load-bearing half: the cluster is LENT
 * and six runs share it, so a throw between the rename and the rename-back
 * would hand the next run a `verdicts` with no evidence columns and every
 * §10 assertion after it would go red for a reason that has nothing to do with
 * the product. Restoring in `finally` is what keeps a red here a finding rather
 * than contamination. The probe only runs at all when the rename succeeded —
 * a 42703 that was never arranged proves nothing about the fallback. */
let fellBack = { status: 0, body: {} };
let fbRow = {};
let fbNote = {};
try {
  if (hid.ok) {
    fellBack = await call("verify", verifyBody, RAW_CLI_TOKEN);
    if (String(fellBack.body.verdict_id || "")) {
      fbRow = (await rows(
        `select attempt, passed, unbound, binding from public.verdicts
         where id = '${String(fellBack.body.verdict_id)}'`,
      ))[0] ?? {};
    }
    fbNote = (await rows(
      `select title, detail from public.mission_steps where mission_id = '${missionId}'
         and payload->>'stwin_type' = 'VerdictEvidence' order by seq desc limit 1`,
    ))[0] ?? {};
  }
} finally {
  const restored = hid.ok
    ? await raw(FIVE.map((c) => `alter table public.verdicts rename column ${c}__hidden to ${c};`).join("\n"))
    : { ok: true };
  check("the probe put back the schema it borrowed — a grader that corrupts its cluster is not a grader",
    restored.ok && (await columnsPresent()) === 5,
    restored.ok ? "5 of 5 evidence columns" : `${restored.error?.code} ${restored.error?.message}`);
}

check("the Verdict is STILL WRITTEN on a plane with no evidence columns",
  fellBack.status === 200 && fellBack.body.ok === true && fellBack.body.passed === true,
  fellBack.body.error ?? j(fellBack.body).slice(0, 200));
check("…and it reports `columns_present:false` — nothing was STORED, which is not `nothing to store`",
  fellBack.body.evidence_recorded?.columns_present === false
    && j(fellBack.body.evidence_recorded?.cloud_recorded) === j(["skills_granted"]),
  j(fellBack.body.evidence_recorded));
check("the fallback Verdict is a real row, bound to the same head, with its verdict intact",
  fbRow.passed === true && fbRow.unbound === false && fbRow.binding === LOCAL_HEAD.hash,
  j(fbRow));
check("the note on their timeline says the plane has no evidence columns yet, not that there was nothing",
  /no evidence columns yet/i.test(fbNote.title || "")
    && /Not a measurement of zero/i.test(fbNote.detail || ""),
  (fbNote.title || "(no note)").slice(0, 90));
check("…and attempt 1's evidence came through the round trip untouched",
  (await rows(`select pack_digest from public.verdicts where id = '${verdictId}'`))[0]?.pack_digest
    === digestForVerdict,
  `${digestForVerdict}`);

/* ═══ 12. learnings — 200 and a row, where it was a 501 this morning ════ */

say("\n── 12. learnings ───────────────────────────────────────────────────────");

const foreignStanding = await call("report", {
  action: "learnings", mission_id: missionId, claim_token: claimToken,
  learnings: [{
    kind: "learning", standing: "evidenced",
    statement: "Rounding at the total keeps invoices consistent across currencies.",
  }],
}, RAW_CLI_TOKEN);
check("a learning claiming `evidenced` standing is refused and stores nothing",
  foreignStanding.status === 400 && foreignStanding.body.reason === "standing_not_asserted"
    && foreignStanding.body.stored === 0,
  `${foreignStanding.status} ${foreignStanding.body.reason ?? ""} stored=${foreignStanding.body.stored}`);

const learned = await call("report", {
  action: "learnings", mission_id: missionId, claim_token: claimToken, tool: "cli://claude-code",
  learnings: [
    { kind: "learning", statement: "Rounding at the total rather than per line keeps invoices consistent across currencies." },
    { kind: "assumption", statement: "Assuming every currency has two decimal sub-units breaks totals in JPY." },
  ],
}, RAW_CLI_TOKEN);
check("learnings answers 200, not the 501 it answered this morning",
  learned.status === 200 && learned.body.ok === true,
  `${learned.status} ${learned.body.error ?? learned.body.reason ?? ""}`);
check("two learnings were stored",
  learned.body.stored === 2, `stored=${learned.body.stored} rejected=${j(learned.body.rejected)}`);
check("and every one of them is standing:asserted, never evidenced",
  learned.body.standing === "asserted", `${learned.body.standing}`);

/* WIRE-CHECK — the rows are removed after the 200 came back. A read-back that
 * merely echoed `learned.body.stored` would still be green; one that asks
 * Postgres cannot be. `learnings` answered 200 with `stored: 2` for a store
 * that holds nothing — which is precisely the "four working layers moved an
 * empty list" failure the skill inlet was built to end. */
/* WIRE-CHECK — the learnings are gone before they are read back.
 *
 * THIS PLANT HAD NOT PLANTED ANYTHING SINCE 2026-09-18. Migration
 * `20260918090000_a_meter_and_a_learning_are_evidence_that_truncate_still_walks_past.sql`
 * gave `session_learnings` a guard that refuses a direct DELETE (23001), the
 * bare `delete` here was refused, `raw()`'s answer was never read, and
 * `--wire-check` printed "NOT CAUGHT" over an assertion that was never shown
 * the defect — on the pre-audit tag and on main alike.
 *
 * The guard is right and stays. It is `ENABLE ALWAYS`
 * (`20260918160000_a_guard_one_statement_steps_around_is_not_a_guard.sql`),
 * so `session_replication_role = replica` does not step around it either —
 * measured — and a DDL event trigger refuses the ALTER TABLE that would
 * disable it. The plant says so the way that migration asks a deliberate
 * change to: `set local stwin.evidence_ddl = 'i-know-this-destroys-evidence'`,
 * scoped to this one transaction. Then, in that transaction, it records every user
 * trigger's enable state, disables them, deletes, and restores each to the
 * state it recorded (ALWAYS stays ALWAYS — a plain `enable trigger` would
 * quietly demote it to ORIGIN on a cluster every later run borrows). The
 * states are then read back and compared, and the plant's own answer is read:
 * a plant that did not happen, or a guard left in a different state, exits
 * without a verdict — INCONCLUSIVE in the shell, never a green check. */
const learnGuardStates = () => rows(
  `select tgname, tgenabled from pg_trigger
    where tgrelid = 'public.session_learnings'::regclass and not tgisinternal order by tgname`);
if (mutating("learnings-not-read-back")) {
  const before = await learnGuardStates();
  const planted = await raw(`
    begin;
    set local stwin.evidence_ddl = 'i-know-this-destroys-evidence';
    do $plant$
    declare
      names text[];
      states "char"[];
      i int;
    begin
      select array_agg(tgname order by tgname), array_agg(tgenabled order by tgname)
        into names, states
        from pg_trigger
       where tgrelid = 'public.session_learnings'::regclass and not tgisinternal;
      for i in 1 .. coalesce(array_length(names, 1), 0) loop
        execute format('alter table public.session_learnings disable trigger %I', names[i]);
      end loop;
      delete from public.session_learnings where mission_id = '${missionId}';
      for i in 1 .. coalesce(array_length(names, 1), 0) loop
        execute format('alter table public.session_learnings %s trigger %I',
          case states[i] when 'A' then 'enable always' when 'R' then 'enable replica'
                         when 'O' then 'enable' else 'disable' end,
          names[i]);
      end loop;
    end $plant$;
    commit;
  `);
  const after = await learnGuardStates();
  const left = await rows(`select count(*)::int as n from public.session_learnings where mission_id = '${missionId}'`);
  if (!planted.ok || j(before) !== j(after) || left[0]?.n !== 0) {
    say(`the learnings-not-read-back plant did not happen cleanly: ${planted.ok ? "" : `${planted.error?.code} ${planted.error?.message} `}`
      + `guards before ${j(before)} after ${j(after)}, rows left ${j(left)}`);
    Deno.exit(3);
  }
}

const learnRows = await rows(
  `select kind, standing, tool from public.session_learnings where mission_id = '${missionId}' order by kind`,
);
check("the rows are in Postgres, with the standing the database stored",
  learnRows.length === 2 && learnRows.every((r) => r.standing === "asserted"), j(learnRows));

/* ═══ 13. revocation — the skill LEAVES disk ════════════════════════════ */

say("\n── 13. a retired skill leaves the disk on the next claim ───────────────");

const retired = await call("workspace", { action: "skill_retire", skill_id: skillId }, OWNER);
check("the owner retires the skill", retired.status === 200 && retired.body.ok === true,
  `${retired.status} ${retired.body.error ?? ""}`);

/* Back on the queue, then claimed again — the transport is the CLAIM, and a
 * retired skill must arrive as an empty list rather than as the old body. */
await raw(`update public.missions set status='running', lease_holder=null, leased_at=null,
           claim_count=0 where id = '${missionId}'`);
const claim3 = await call("report", {
  action: "claim", mission_id: missionId, machine_id: "mac-one",
  repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("the re-claim carries NO skills now that it is retired",
  claim3.status === 200 && (claim3.body.employee?.skills?.length ?? null) === 0,
  j(claim3.body.employee?.skills));

const revoked = await child("node", [
  `${HERE}materialize.mjs`, "write", REPO_DIR, JSON.stringify(claim3.body.employee ?? null),
], "materialize.mjs revoke");
check("materializeSkills REMOVED the directory it wrote last run",
  revoked.removed?.includes("tax-rounding") && revoked.skill_md_exists === false,
  j({ removed: revoked.removed, still_there: revoked.skill_md_exists }));

/* ═══ 14. employee_create — the factory, and the limits it does not hide ═══
 *
 * CRITERION 7 of `docs/ACCEPTANCE-23.md`:
 *
 *     7 · Create employee — `employee_create` from role template → agents row
 *         + skill bundle granted.
 *     Decider: `./scripts/local-plane-check.sh`.
 *
 * The action was built (`9e6cad8`) and proved 53/0 against a real PostgreSQL by
 * a rig in a scratchpad OUTSIDE this repository. A proof outside the repository
 * cannot decide a criterion inside it — nobody can re-run a file that is not
 * here — so that rig's coverage is ported below and the criterion's decider is
 * this run. The rig is the executable specification this section was written
 * from; it is not cited as evidence for anything.
 *
 * WHY AT THE END rather than beside §1–§3, which it composes. §4–§13 are one
 * mission's narrative on one agent. Splicing a second factory into the middle
 * of it would renumber every section a comment elsewhere refers to and would
 * put a second `pending`-visible mission in front of §4's `count === 1`. This
 * section owns its own employee and its own mission and reads nothing §1–§13
 * wrote.
 *
 * ── WHAT IS ASSERTED, AND WHAT IS DELIBERATELY NOT ────────────────────────
 *
 * THERE IS NO TRANSACTION AND NOTHING BELOW PRETENDS THERE IS. PostgREST
 * commits every insert on its own, so `employee_create` cannot be atomic on
 * this plane and does not claim to be. The narrower guarantee it does make —
 * `_shared/employee-template.ts`, and the handler header at
 * `workspace/index.ts:1657` — is that NO FAILURE PATH LEAVES AN EMPLOYEE ANY
 * READER COUNTS AS HIRED: the agent is inserted `archived`/`provisioning` and
 * flipped `active`/`ready` in one last single-row write, which is the commit
 * marker. So §14f asserts THE MARKER — with every compensating write blocked,
 * the employee is still not live, and the only reason left is that it was never
 * made live. It does not assert atomicity, and a check that did would be
 * asserting something this plane cannot deliver.
 *
 * COMPENSATION NEVER DELETES. It retires the skills this call created,
 * deactivates the schedule and marks the agent failed; `employee_skills` grants
 * cannot be removed by the handler at all and come back under `left_in_place`.
 * §14e asserts that they are REPORTED and inert, never that they are gone.
 *
 * A ROLLBACK THAT ITSELF FAILS ANSWERS `employee_create_rollback_incomplete`
 * and never `ok` (§14f).
 *
 * NOT PORTED, named so the gap is on the record rather than implied: the
 * free-plan cap and the slot-taken-while-provisioning race (§10 of the rig).
 * Both need free-plan workspaces this chain's fixture does not seed, and the
 * race plants a trigger that INSERTS agents — a heavier thing to leave behind
 * on a cluster six runs share than the four `before`-triggers below, which
 * only raise. The behaviour is covered by `supabase/test/` and by that rig; it
 * is UNVERIFIED by this file.
 */

say("\n── 14. employee_create — one call, a whole employee ────────────────────");

/* Read before the section and again after it, so a reader can tell what §14
 * itself answered. IT DOES NOT DECIDE ANYTHING ON ITS OWN — see the line this
 * pair prints at the end of the section. */
const EC_FAILURES_BEFORE = failures;

/* `guardSkillGrantTenancy` off the SAME module instance the handler is using:
 * `workspace/index.ts` imported it relatively, so this resolves to the graph
 * entry that already answered every call above rather than to a second copy. */
const { guardSkillGrantTenancy } = await import(
  new URL("functions/_shared/skills-edge.ts", ROOT).href
);

const ecAgents = async (ws) =>
  (await rows(`select count(*)::int as n from public.agents where workspace_id = '${ws}'`))[0].n;
const ecSkills = async (ws) =>
  (await rows(`select count(*)::int as n from public.skills where workspace_id = '${ws}'`))[0].n;
/* LIVE, in the words every reader on this plane uses: `status <> 'archived'`
 * and `hire_phase <> 'failed'`. This is the headcount the commit marker exists
 * to keep honest, so it is asked of the database in the readers' own terms and
 * not of the handler's response. */
const ecLive = async (ws) =>
  (await rows(
    `select count(*)::int as n from public.agents
      where workspace_id = '${ws}' and status <> 'archived'
        and coalesce(hire_phase, 'ready') <> 'failed'`,
  ))[0].n;

const EC_STANDARD = {
  title: "The engineer's standard of work",
  trigger: "before your first file write, and again before you declare any coding mission done",
  body: "Read the law first. Every claim you make is either measured or says NOT_MEASURED.",
};
const EC_TASK_A = {
  slug: "refuse-a-pr-without-tests",
  title: "Refuse a PR that has no tests",
  trigger: "when reviewing any change to this repository",
  body: "A change with no test is a change nothing will notice breaking.",
};
const EC_TASK_B = {
  slug: "round-at-the-total",
  title: "Round the total, not the lines",
  trigger: "billing rounding work",
  body: "Round at the total, never per line.",
};
const ecTemplate = (over = {}) => ({
  role: "engineer",
  role_title: "Engineer",
  department_id: "engineering",
  standard: EC_STANDARD,
  skills: [EC_TASK_A, EC_TASK_B],
  ...over,
});

/* ── 14a · the gate ─────────────────────────────────────────────────────── */

const ecBefore = { a: await ecAgents(WS), s: await ecSkills(WS) };
const ecAsMember = await call("workspace", {
  action: "employee_create", template: ecTemplate(),
}, MEMBER);
check("employee_create is behind requireOwnerMutation — a member is refused",
  ecAsMember.status === 403 && ecAsMember.body.reason === "owner_only",
  `${ecAsMember.status} ${ecAsMember.body.reason ?? ecAsMember.body.error ?? ""}`);
check("…and that refusal wrote nothing",
  (await ecAgents(WS)) === ecBefore.a && (await ecSkills(WS)) === ecBefore.s,
  `agents ${await ecAgents(WS)} skills ${await ecSkills(WS)}`);

/* ── 14b · THE CRITERION ITSELF: agents row AND skill bundle granted ───── */

const ecMade = await call("workspace", {
  action: "employee_create",
  display_name: "Ada Factory",
  repo: "acme/billing",
  template: ecTemplate({
    schedule: {
      goal: "Check the open pull requests and report what is blocking each one",
      weekday: null, hour: 9, minute: 0, timezone: "Asia/Jerusalem",
      done_when: "npm run test",
    },
  }),
}, OWNER);
check("employee_create makes a whole employee in ONE call",
  ecMade.status === 200 && ecMade.body.ok === true && Boolean(ecMade.body.employee?.id),
  `${ecMade.status} ${ecMade.body.reason ?? ""} ${ecMade.body.error ?? j(ecMade.body).slice(0, 200)}`);
const ecAgentId = ecMade.body.employee?.id;

/* WIRE-CHECK — the grants are deleted the instant after the 200 comes back.
 * The agents row survives untouched, so "an agents row exists" stays GREEN and
 * only the bundle half goes red. That is the whole point: criterion 7 says
 * `agents row + skill bundle granted`, and half of it is not it. A section that
 * asserted only the row would sail through this. */
if (mutating("bundle-granted-in-name-only") && ecAgentId) {
  await raw(`delete from public.employee_skills where agent_id = '${ecAgentId}'`);
}

const ecAgentRow = ecAgentId
  ? ((await rows(
    `select id::text as id, display_name, status, hire_phase, role_title, department_id,
            executor_uri, repo
       from public.agents where id = '${ecAgentId}'`,
  ))[0] ?? {})
  : {};
check("criterion 7, half one: the AGENTS ROW is live — status active, hire_phase ready",
  ecAgentRow.status === "active" && ecAgentRow.hire_phase === "ready"
    && ecAgentRow.display_name === "Ada Factory" && ecAgentRow.repo === "acme/billing",
  j(ecAgentRow));

const ecBundle = ecAgentId
  ? await rows(
    `select s.slug, s.status from public.employee_skills es
       join public.skills s on s.id = es.skill_id
      where es.agent_id = '${ecAgentId}' order by s.slug`,
  )
  : [];
check("criterion 7, half two: the SKILL BUNDLE IS GRANTED — three rows in Postgres, all active",
  ecBundle.length === 3 && ecBundle.every((r) => r.status === "active")
    && ecBundle.map((r) => r.slug).join(",")
      === "engineer-standard,refuse-a-pr-without-tests,round-at-the-total",
  j(ecBundle));
check("the role's standard of work is `<role>-standard`, derived by the factory and not supplied",
  Array.isArray(ecMade.body.skills_created)
    && ecMade.body.skills_created.some((s) => s.slug === "engineer-standard"),
  j(ecMade.body.skills_created?.map((s) => s.slug)));

const ecSched = ecAgentId
  ? ((await rows(
    `select agent_id::text as agent_id, goal, done_when, active,
            next_due_at is not null as due_set
       from public.scheduled_instructions where agent_id = '${ecAgentId}'`,
  ))[0] ?? {})
  : {};
check("the rhythm is a row bound to that employee, with done_when normalised to the vocabulary",
  ecSched.done_when === "npm-test" && ecSched.active === true && ecSched.due_set === true,
  j(ecSched));

/* AND "GRANTED" MEANS IT REACHES A WORKER, which is a different claim from
 * "a row exists in employee_skills". `shapeClaimSkills` decides at claim time
 * and can drop a grant the transport cannot carry, so the bundle is asked of a
 * REAL `report` claim over the CLI credential — the same transport §5 used. */
const ecEnq = await call("workspace", {
  action: "start_machine_mission", goal: "Review the open pull requests",
  repo: "acme/billing", agent_id: ecAgentId,
}, OWNER);
check("the factory's employee can be given machine work",
  ecEnq.status === 200 && Boolean(ecEnq.body.mission_id),
  `${ecEnq.status} ${ecEnq.body.error ?? j(ecEnq.body).slice(0, 140)}`);
const ecClaim = await call("report", {
  action: "claim", mission_id: ecEnq.body.mission_id, machine_id: "mac-factory",
  repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("a REAL claim carries the whole bundle to the worker — this is criterion 7's `granted`",
  ecClaim.status === 200
    && ecClaim.body.employee?.display_name === "Ada Factory"
    && ecClaim.body.employee?.skills?.length === 3
    && ecClaim.body.employee.skills.some((s) => s.slug === "engineer-standard")
    && ecClaim.body.employee.skills.some((s) => s.body === EC_TASK_B.body),
  j(ecClaim.body.employee?.skills?.map((s) => s.slug) ?? ecClaim.body).slice(0, 220));

/* ── 14c · the reserved slug, and that it discriminates ─────────────────── */

const ecB3 = { a: await ecAgents(WS), s: await ecSkills(WS) };
const ecReserved = await call("workspace", {
  action: "employee_create", display_name: "Eve",
  template: ecTemplate({
    role: "saboteur",
    skills: [{ slug: "employee", title: "Who you are", trigger: "always", body: "You are me." }],
  }),
}, OWNER);
check("a task skill named `employee` is refused at create, by the gate skill_create uses",
  ecReserved.status === 409 && ecReserved.body.reason === "reserved_slug",
  `${ecReserved.status} ${ecReserved.body.reason ?? ecReserved.body.error ?? ""}`);
check("…and nothing at all was written — the whole template is validated before the first write",
  (await ecAgents(WS)) === ecB3.a && (await ecSkills(WS)) === ecB3.s,
  `agents ${await ecAgents(WS)} skills ${await ecSkills(WS)}`);

/* THE INPUTS THAT WOULD MAKE THE REFUSAL STOP BEING ONE. A slug gate that only
 * ever saw the exact string `employee` is a string comparison, not a gate. */
for (const [label, slug, wantReason] of [
  ["padded with whitespace", "  employee  ", "reserved_slug"],
  ["capitalised", "Employee", "bad_slug"],
  ["shouted", "EMPLOYEE", "bad_slug"],
  ["with a trailing dash", "employee-", "bad_slug"],
]) {
  const r = await call("workspace", {
    action: "employee_create", display_name: "Eve",
    template: ecTemplate({ role: "saboteur", skills: [{ slug, title: "t", trigger: "x", body: "y" }] }),
  }, OWNER);
  check(`  defeat: ${label} → still refused (${wantReason})`,
    r.body.reason === wantReason, `${r.status} ${r.body.reason ?? r.body.error ?? ""}`);
}
const ecNotReserved = await call("workspace", {
  action: "employee_create", display_name: "Eve",
  template: ecTemplate({
    role: "saboteur",
    skills: [{ slug: "employee-handbook", title: "t", trigger: "x", body: "y" }],
  }),
}, OWNER);
check("  discriminates: `employee-handbook` is created — the gate refuses one word, not everything",
  ecNotReserved.status === 200, `${ecNotReserved.status} ${ecNotReserved.body.error ?? ""}`);

/* ── 14d · the two caps, each with the input that must be accepted ──────── */

const ecBig = (n) => "x".repeat(n);
const ecOver = await call("workspace", {
  action: "employee_create", display_name: "Bloat",
  template: ecTemplate({ role: "bloat", skills: [{ slug: "long-one", title: "t", trigger: "x", body: ecBig(8001) }] }),
}, OWNER);
check("a body of 8,001 characters is refused by name, with the number in the message",
  ecOver.status === 400 && ecOver.body.reason === "body_too_long" && /8001/.test(ecOver.body.error || ""),
  `${ecOver.status} ${ecOver.body.reason} ${String(ecOver.body.error).slice(0, 90)}`);
const ecAt = await call("workspace", {
  action: "employee_create", display_name: "Bloat",
  template: ecTemplate({ role: "bloat", skills: [{ slug: "long-one", title: "t", trigger: "x", body: ecBig(8000) }] }),
}, OWNER);
check("  defeat: exactly 8,000 is accepted — the bound discriminates, it is not a wall",
  ecAt.status === 200, `${ecAt.status} ${ecAt.body.error ?? ""}`);

/* THE BUNDLE CAP IS THE TRANSPORT'S, ASKED OF THE TRANSPORT. `composeEmployee-
 * Template` runs `shapeClaimSkills` itself, so this refuses the templates whose
 * skills would be silently dropped on the way to the worker. A grant the claim
 * drops is not a granted skill, and criterion 7 says granted. */
const ecThirteen = Array.from({ length: 13 }, (_, i) => ({
  slug: `pack-${i}`, title: "t", trigger: "x", body: "short",
}));
const ecTooMany = await call("workspace", {
  action: "employee_create", display_name: "Overloaded",
  template: ecTemplate({ role: "overloaded", skills: ecThirteen }),
}, OWNER);
check("a bundle of 14 is refused because a claim carries 12 — named with the number",
  ecTooMany.status === 400 && ecTooMany.body.reason === "bad_template"
    && /12/.test(ecTooMany.body.error || ""),
  `${ecTooMany.status} ${ecTooMany.body.reason} ${String(ecTooMany.body.error).slice(0, 110)}`);
const ecEleven = await call("workspace", {
  action: "employee_create", display_name: "Loaded",
  template: ecTemplate({ role: "loaded", skills: ecThirteen.slice(0, 11) }),
}, OWNER);
check("  defeat: 12 (the standard plus 11) is accepted — the cap discriminates",
  ecEleven.status === 200, `${ecEleven.status} ${ecEleven.body.error ?? ""}`);

/* ── 14e · the done_when vocabulary, called and not copied ──────────────── */

const ecTypo = await call("workspace", {
  action: "employee_create", display_name: "Typo",
  template: ecTemplate({
    role: "typo",
    schedule: {
      goal: "Run the suite every morning and say what broke",
      weekday: null, hour: 9, minute: 0, timezone: "UTC", done_when: "npm tets",
    },
  }),
}, OWNER);
check("`npm tets` is refused at the keyboard and the accepted set is named back",
  ecTypo.status === 400 && Array.isArray(ecTypo.body.accepted)
    && ecTypo.body.accepted.includes("npm-test"),
  `${ecTypo.status} ${j(ecTypo.body).slice(0, 140)}`);
const ecSpelled = await call("workspace", {
  action: "employee_create", display_name: "Spelled",
  template: ecTemplate({
    role: "spelled",
    schedule: {
      goal: "Run the suite every morning and say what broke",
      weekday: null, hour: 9, minute: 0, timezone: "UTC", done_when: "npm run test",
    },
  }),
}, OWNER);
check("  defeat: the alias `npm run test` is accepted and stored as `npm-test`",
  ecSpelled.status === 200 && ecSpelled.body.schedule?.done_when === "npm-test",
  `${ecSpelled.status} ${ecSpelled.body.schedule?.done_when}`);
const ecZone = await call("workspace", {
  action: "employee_create", display_name: "Zone",
  template: ecTemplate({
    role: "zone",
    schedule: {
      goal: "Run the suite every morning and say what broke",
      weekday: null, hour: 9, minute: 0, timezone: "Mars/Olympus", done_when: "npm-test",
    },
  }),
}, OWNER);
check("  and an unknown timezone never silently becomes UTC",
  ecZone.status === 400 && ecZone.body.reason === "unknown_timezone",
  `${ecZone.status} ${ecZone.body.reason ?? ecZone.body.error ?? ""}`);

/* ── 14f · the tenant boundary, both assertions of it ───────────────────── */

const ecForeign = await call("workspace", {
  action: "skill_create", slug: "shared-standard", title: "Othercorp's own standard",
  trigger: "always", body: "This instruction belongs to Othercorp and to nobody else.",
}, OTHER_OWNER);
check("the other company owns a skill whose slug collides with the one our template will need",
  ecForeign.status === 200 && Boolean(ecForeign.body.skill?.id), j(ecForeign.body).slice(0, 120));
const ecForeignSkillId = ecForeign.body.skill?.id;

const ecCollide = await call("workspace", {
  action: "employee_create", display_name: "Grace",
  template: ecTemplate({ role: "shared", skills: [] }),
}, OWNER);
check("the same slug in OUR company creates OUR row and never binds theirs",
  ecCollide.status === 200
    && ecCollide.body.skills_created?.some((s) => s.slug === "shared-standard" && s.id !== ecForeignSkillId),
  `${ecCollide.status} ${j(ecCollide.body.skills_created?.map((s) => s.id))} vs ${ecForeignSkillId}`);
const ecLeak = await rows(
  `select count(*)::int as n from public.employee_skills
    where workspace_id = '${WS}' and skill_id = '${ecForeignSkillId}'`);
check("no grant in our company points at the other company's skill row",
  ecLeak[0].n === 0, j(ecLeak));
const ecTheirs = await rows(
  `select count(*)::int as n from public.employee_skills where skill_id = '${ecForeignSkillId}'`);
check("…and their skill was granted to nobody at all by our call", ecTheirs[0].n === 0, j(ecTheirs));

/* THE SECOND ASSERTION, DRIVEN DIRECTLY. The workspace-scoped `.in(slug)`
 * lookup makes a foreign skill invisible, so the 403 path inside the handler is
 * unreachable from the wire — which is exactly why it is the assertion that
 * would be deleted as dead. It is driven here with two plain rows. */
const ecGuarded = guardSkillGrantTenancy({
  workspaceId: WS, skill: { workspace_id: OTHER_WS }, agent: { workspace_id: WS },
});
check("  defeat: with both `.eq()` filters gone, guardSkillGrantTenancy still refuses",
  ecGuarded.ok === false && ecGuarded.reason === "cross_workspace" && ecGuarded.status === 403,
  j(ecGuarded));
const ecGuardedOk = guardSkillGrantTenancy({
  workspaceId: WS, skill: { workspace_id: WS }, agent: { workspace_id: WS },
});
check("  …and it allows the same-workspace pair, so it is a guard and not a wall",
  ecGuardedOk.ok === true, j(ecGuardedOk));

/* ── 14g · a retired slug is refused, never silently revived ────────────── */

const ecToRetire = await call("workspace", {
  action: "skill_create", slug: "retired-one", title: "Old method",
  trigger: "x", body: "The way we used to do it.",
}, OWNER);
await call("workspace", { action: "skill_retire", skill_id: ecToRetire.body.skill?.id }, OWNER);
const ecBR = { a: await ecAgents(WS), s: await ecSkills(WS) };
const ecRetired = await call("workspace", {
  action: "employee_create", display_name: "Rip",
  template: ecTemplate({
    role: "rip",
    skills: [{ slug: "retired-one", title: "Old method", trigger: "x", body: "The way we used to do it." }],
  }),
}, OWNER);
check("a template naming a RETIRED slug is refused rather than reviving it behind the founder",
  ecRetired.status === 409 && ecRetired.body.reason === "skill_retired",
  `${ecRetired.status} ${ecRetired.body.reason ?? ecRetired.body.error ?? ""}`);
check("…and nothing was written",
  (await ecAgents(WS)) === ecBR.a && (await ecSkills(WS)) === ecBR.s,
  `agents ${await ecAgents(WS)} skills ${await ecSkills(WS)}`);
const ecStillRetired = (await rows(
  `select status from public.skills where id = '${ecToRetire.body.skill?.id}'`))[0] ?? {};
check("  the retired skill was not brought back to life by the attempt — and so not re-granted to anyone",
  ecStillRetired.status === "retired", j(ecStillRetired));

const ecDupe = await call("workspace", {
  action: "employee_create", display_name: "Twice",
  template: ecTemplate({ role: "twice", skills: [EC_TASK_A, EC_TASK_A] }),
}, OWNER);
check("the same slug twice in one template is refused, not silently collapsed into one",
  ecDupe.status === 400 && ecDupe.body.reason === "bad_template"
    && ecDupe.body.at === "template.skills[1]",
  `${ecDupe.status} ${ecDupe.body.reason} at=${ecDupe.body.at}`);

/* ── 14h · the fourth call fails: no half-made employee ─────────────────── *
 *
 * The grant of the SECOND skill is refused by a trigger planted on
 * `employee_skills`, so the call dies after the standard was created, after the
 * agent was inserted and after one grant landed. That is the shape a
 * transaction would have covered and this plane does not have one.
 *
 * WHY IN THE CLUSTER AND NOT IN THE PRODUCT: `supabase/functions/**` is not
 * this lane's to edit, and an out-of-lane edit is not made even as one to be
 * restored. From the handler's side a trigger raising on insert is
 * indistinguishable from any other database fault, which is the only failure
 * class left after step 1 validated the whole template. The one mutation that
 * DOES belong in the product — making the agent born `active` — is planted at
 * §14i in the cluster instead, for the same reason.
 *
 * try/finally, and the finally is load-bearing: the cluster is LENT and every
 * wire-check run shares it. A throw between the plant and the drop would hand
 * the next run an `employee_skills` that refuses inserts, and every §14 check
 * after it would go red for a reason that has nothing to do with the product.
 * That is `cycle-lock.test.sh`'s scar — a grader that corrupted the invariant
 * it existed to check — and it is not being reproduced here.
 */

const EC_TRIGGER_DROP = `
  drop trigger if exists st_lp_block_grant on public.employee_skills;
  drop trigger if exists st_lp_block_retire on public.skills;
  drop trigger if exists st_lp_block_agent on public.agents;
  drop trigger if exists st_lp_born_live on public.agents;
`;

try {
  const ecPlant = await raw(`
    create or replace function public.st_lp_block_grant() returns trigger
    language plpgsql as $fn$
    begin
      if (select slug from public.skills where id = new.skill_id) = 'partial-second' then
        raise exception 'planted: this grant is refused';
      end if;
      return new;
    end $fn$;
    drop trigger if exists st_lp_block_grant on public.employee_skills;
    create trigger st_lp_block_grant before insert on public.employee_skills
      for each row execute function public.st_lp_block_grant();
  `);
  /* Asked, because a plant that silently did not happen would make every
   * assertion below pass over a call that never failed — a green bought by
   * observing nothing. */
  check("the planted grant failure is actually in place",
    ecPlant.ok, ecPlant.ok ? "" : `${ecPlant.error?.code} ${ecPlant.error?.message}`);

  const ecLiveBefore = await ecLive(WS);
  const ecHalf = await call("workspace", {
    action: "employee_create", display_name: "Halfway",
    template: ecTemplate({
      role: "partial",
      skills: [{ slug: "partial-second", title: "Refused on grant", trigger: "x", body: "y" }],
      schedule: null,
    }),
  }, OWNER);
  check("the create is refused when the fourth write fails, and says which one",
    ecHalf.status === 500 && ecHalf.body.ok === false
      && ecHalf.body.reason === "employee_create_rolled_back"
      && ecHalf.body.rolled_back === true
      && ecHalf.body.failed_at === "skill_grant:partial-second",
    `${ecHalf.status} ${j(ecHalf.body).slice(0, 240)}`);

  const ecGhost = (await rows(
    `select status, hire_phase from public.agents
      where workspace_id = '${WS}' and display_name = 'Halfway'`))[0] ?? {};
  check("the agent row that HAD been written is archived and failed",
    ecGhost.status === "archived" && ecGhost.hire_phase === "failed", j(ecGhost));

  /* AUDIT F3 (2026-09-29) CHANGED WHAT THE ROLLBACK DOES WITH THE SKILLS, and
   * these assertions follow it rather than pinning the old contract. The
   * rollback used to RETIRE the skills the failed call created; the 500 then
   * told them to "call employee_create again", and that retry met its own
   * `skill_retired` 409 for the skill the rollback had just retired. The skills
   * are now left ACTIVE — their only grant is to the employee this same
   * rollback archives — and the response names them in `left_in_place`.
   *
   * What the old check protected is kept, and each half is still asserted:
   * NEVER DELETED (both rows are still there, so the attempt stays on the
   * record), NAMED (the response lists exactly these ids), and INERT (no live
   * employee carries them — asserted below from the grants, not from the skill
   * status that used to stand in for it). The retry the refusal prescribes is
   * now asserted too, after the plant is removed: it must reuse these rows. */
  const ecGhostSkills = await rows(
    `select id::text as id, slug, status from public.skills
      where workspace_id = '${WS}' and slug in ('partial-standard','partial-second') order by slug`);
  const ecLeftSkills = (ecHalf.body.left_in_place ?? []).find((l) => l.table === "skills")?.ids ?? [];
  check("both skills this call created are still on the record — never deleted — ACTIVE for the retry (audit F3), and the response names exactly those two",
    ecGhostSkills.length === 2 && ecGhostSkills.every((r) => r.status === "active")
      && j([...ecLeftSkills].map(String).sort()) === j(ecGhostSkills.map((r) => r.id).sort()),
    j({ rows: ecGhostSkills, left_in_place_skills: ecLeftSkills }));

  check("THE GUARANTEE: the company has no more LIVE employees than before the failed call",
    (await ecLive(WS)) === ecLiveBefore, `before ${ecLiveBefore} after ${await ecLive(WS)}`);

  /* COMPENSATION DOES NOT DELETE, AND THE RESPONSE SAYS SO. Asserting that the
   * grant is GONE would be asserting the opposite of what this handler does. */
  check("the response NAMES the grant rows it could not remove, rather than implying there are none",
    Array.isArray(ecHalf.body.left_in_place)
      && ecHalf.body.left_in_place.some((l) => l.table === "employee_skills" && l.ids.length >= 1),
    j(ecHalf.body.left_in_place));
  const ecInert = await rows(
    `select s.status as skill_status, a.status as agent_status
       from public.employee_skills es
       join public.skills s on s.id = es.skill_id
       join public.agents a on a.id = es.agent_id
      where a.workspace_id = '${WS}' and a.display_name = 'Halfway'`);
  /* INERT, measured where inertness lives: every grant of those two skills is
   * to an ARCHIVED employee. Before F3 a retired skill stood in for this; it no
   * longer can, so the second query asks the thing directly — no employee who
   * is not archived holds either skill. */
  const ecLiveHolders = await rows(
    `select a.display_name, a.status
       from public.employee_skills es
       join public.skills s on s.id = es.skill_id
       join public.agents a on a.id = es.agent_id
      where s.workspace_id = '${WS}' and s.slug in ('partial-standard','partial-second')
        and a.status <> 'archived'`);
  check("…and every surviving grant is INERT — its employee is archived, and no live employee holds either skill",
    ecInert.length >= 1
      && ecInert.every((r) => r.agent_status === "archived")
      && ecLiveHolders.length === 0,
    j({ grants: ecInert, live_holders: ecLiveHolders }));

  /* THE DEFEAT ATTEMPT. Remove the planted failure and the same template must
   * go through, or "no half-made employee" was bought by refusing everything. */
  await raw(`drop trigger if exists st_lp_block_grant on public.employee_skills;`);

  /* THE RETRY THE REFUSAL PRESCRIBED — the same template, the same slugs. Under
   * the pre-F3 rollback this answered 409 skill_retired. It must succeed, make
   * a live employee, and REUSE the two rows the failed call left: a third or
   * fourth `partial-*` skill row would mean the retry forked the instruction
   * instead of picking up the one on the record. */
  const ecRetry = await call("workspace", {
    action: "employee_create", display_name: "Halfway, again",
    template: ecTemplate({
      role: "partial",
      skills: [{ slug: "partial-second", title: "Refused on grant", trigger: "x", body: "y" }],
      schedule: null,
    }),
  }, OWNER);
  const ecRetrySkills = await rows(
    `select id::text as id from public.skills
      where workspace_id = '${WS}' and slug in ('partial-standard','partial-second') order by slug`);
  check("  the retry their refusal prescribes succeeds, and reuses the skills the rollback left instead of refusing them",
    ecRetry.status === 200 && ecRetry.body.employee?.status === "active"
      && j(ecRetrySkills.map((r) => r.id)) === j(ecGhostSkills.map((r) => r.id)),
    `${ecRetry.status} ${ecRetry.body.reason ?? ""} ${ecRetry.body.error ?? ""} skills ${j(ecRetrySkills)}`);

  const ecNowFine = await call("workspace", {
    action: "employee_create", display_name: "Whole",
    template: ecTemplate({
      role: "partial2",
      skills: [{ slug: "partial-second-ok", title: "Not refused", trigger: "x", body: "y" }],
    }),
  }, OWNER);
  check("  defeat: with the planted failure gone the same shape succeeds and the employee is live",
    ecNowFine.status === 200 && ecNowFine.body.employee?.status === "active",
    `${ecNowFine.status} ${ecNowFine.body.error ?? ""}`);

  /* ── 14i · the rollback itself fails — and the commit marker is what saves it ─
   *
   * EVERY compensating write is blocked here: the grant, any skill update AND
   * the agents update. (Since audit F3 the rollback no longer retires skills,
   * so the skills trigger stands guard over a write that should never come.) With the undo unable to touch anything, the only
   * question left is the pure one — is the employee live? It is not, and the
   * ONLY remaining reason is that it was never made live: born
   * `archived`/`provisioning`, flipped in one last write that never ran.
   *
   * THAT IS WHY THE ROLLBACK IS BLOCKED TOO. Blocking only the grant would let
   * this assertion pass whether the agent was born archived or born active,
   * because the compensating pass would archive it either way — the rig this
   * was ported from measured exactly that and recorded it as NOT CAUGHT. The
   * `employee-born-live` mutation below is the standing proof that the version
   * here does discriminate.
   */
  const ecWedgePlant = await raw(`
    create or replace function public.st_lp_block_grant() returns trigger
    language plpgsql as $fn$
    begin
      if (select slug from public.skills where id = new.skill_id) = 'wedge-second' then
        raise exception 'planted: this grant is refused';
      end if;
      return new;
    end $fn$;
    drop trigger if exists st_lp_block_grant on public.employee_skills;
    create trigger st_lp_block_grant before insert on public.employee_skills
      for each row execute function public.st_lp_block_grant();

    create or replace function public.st_lp_block_retire() returns trigger
    language plpgsql as $fn$
    begin
      if old.slug like 'wedge-%' then
        raise exception 'planted: this skill cannot be updated';
      end if;
      return new;
    end $fn$;
    drop trigger if exists st_lp_block_retire on public.skills;
    create trigger st_lp_block_retire before update on public.skills
      for each row execute function public.st_lp_block_retire();

    create or replace function public.st_lp_block_agent() returns trigger
    language plpgsql as $fn$
    begin
      if old.display_name = 'Wedged' then
        raise exception 'planted: this employee cannot be updated';
      end if;
      return new;
    end $fn$;
    drop trigger if exists st_lp_block_agent on public.agents;
    create trigger st_lp_block_agent before update on public.agents
      for each row execute function public.st_lp_block_agent();
  `);
  check("every compensating write is blocked before the wedged call runs",
    ecWedgePlant.ok, ecWedgePlant.ok ? "" : `${ecWedgePlant.error?.code} ${ecWedgePlant.error?.message}`);

  /* WIRE-CHECK — the employee is born LIVE. This is the in-lane stand-in for
   * the product mutation `status: "active"` at the insert in
   * `workspace/index.ts:3b`, which is edge-hand's file and is therefore not
   * edited here even as a to-be-restored change. From this section's side the
   * two are the same world: a row that is `active` the moment it exists. The
   * assertion below must go red, because with the undo wedged there is nothing
   * else left to make it archived. */
  if (mutating("employee-born-live")) {
    await raw(`
      create or replace function public.st_lp_born_live() returns trigger
      language plpgsql as $fn$
      begin
        if new.workspace_id = '${WS}' and new.hire_phase = 'provisioning' then
          new.status := 'active';
          new.hire_phase := 'ready';
        end if;
        return new;
      end $fn$;
      drop trigger if exists st_lp_born_live on public.agents;
      create trigger st_lp_born_live before insert on public.agents
        for each row execute function public.st_lp_born_live();
    `);
  }

  const ecWedgeLiveBefore = await ecLive(WS);
  const ecWedged = await call("workspace", {
    action: "employee_create", display_name: "Wedged",
    template: ecTemplate({
      role: "wedge",
      skills: [{ slug: "wedge-second", title: "Refused on grant", trigger: "x", body: "y" }],
    }),
  }, OWNER);
  check("a rollback that itself fails answers `employee_create_rollback_incomplete`, never ok",
    ecWedged.status === 500 && ecWedged.body.ok === false
      && ecWedged.body.reason === "employee_create_rollback_incomplete"
      && ecWedged.body.rolled_back === false
      && Array.isArray(ecWedged.body.unrepaired) && ecWedged.body.unrepaired.length >= 1,
    `${ecWedged.status} ${j(ecWedged.body).slice(0, 240)}`);
  /* Every row this call wrote is named somewhere in the answer — the undo it
   * could not write in `unrepaired`, the rows it never undoes in
   * `left_in_place`. Before F3 the skills were undone (retired) and so, with the
   * undo wedged, they arrived in `unrepaired`; they are no longer undone, so
   * they arrive in `left_in_place`, by id. The ids are read from Postgres, not
   * from the response, so a response that named fewer rows than exist is red. */
  const ecWedgeSkillIds = (await rows(
    `select id::text as id from public.skills
      where workspace_id = '${WS}' and slug in ('wedge-standard','wedge-second') order by id`)).map((r) => r.id);
  const ecWedgeLeft = (ecWedged.body.left_in_place ?? []).find((l) => l.table === "skills")?.ids ?? [];
  check("…and it names every row a human now has to deal with, the employee among them",
    Array.isArray(ecWedged.body.unrepaired)
      && ecWedged.body.unrepaired.some((u) => u.table === "agents")
      && ecWedgeSkillIds.length === 2
      && j([...ecWedgeLeft].map(String).sort()) === j(ecWedgeSkillIds),
    j({ unrepaired: ecWedged.body.unrepaired, left_in_place_skills: ecWedgeLeft, skills_in_postgres: ecWedgeSkillIds }));

  const ecWedgedAgent = (await rows(
    `select status, hire_phase from public.agents
      where workspace_id = '${WS}' and display_name = 'Wedged'`))[0] ?? {};
  check("THE COMMIT MARKER: with nothing able to undo anything, the employee is STILL not live",
    ecWedgedAgent.status === "archived",
    `${j(ecWedgedAgent)} — born archived, and the undo could not have saved it`);
  check("…so the company's live headcount did not move",
    (await ecLive(WS)) === ecWedgeLiveBefore,
    `before ${ecWedgeLiveBefore} after ${await ecLive(WS)}`);
} finally {
  const ecDropped = await raw(EC_TRIGGER_DROP);
  check("§14 put back the cluster it borrowed — every planted trigger is gone",
    ecDropped.ok, ecDropped.ok ? "" : `${ecDropped.error?.code} ${ecDropped.error?.message}`);
}

/* ── 14j · the envelope ─────────────────────────────────────────────────── */

for (const [label, tpl, wantAt] of [
  ["no template at all", undefined, undefined],
  ["a bare array", [1, 2, 3], undefined],
  ["no role", { standard: EC_STANDARD, skills: [] }, "template.role"],
  ["no standard of work", { role: "hollow", skills: [] }, "template.standard"],
  ["skills is not a list", { role: "hollow", standard: EC_STANDARD, skills: "many" }, "template.skills"],
]) {
  const r = await call("workspace", { action: "employee_create", display_name: "X", template: tpl }, OWNER);
  check(`  envelope: ${label} → bad_template${wantAt ? ` at ${wantAt}` : ""}`,
    r.status === 400 && r.body.reason === "bad_template" && r.body.at === wantAt,
    `${r.status} ${r.body.reason} at=${r.body.at}`);
}

/* THE SECTION'S OWN TALLY, AND WHY IT DECIDES NOTHING BY ITSELF.
 *
 * `docs/ACCEPTANCE-23.md` row 7 names `./scripts/local-plane-check.sh` as its
 * decider, and a decider is a COMMAND with an exit status, not a paragraph
 * inside one. So this line reports and never concludes: while any check in this
 * run is red the command exits 1, and criterion 7 is NOT MET however green §14
 * is. Quoting "§14: 52/52" out of a red run to move that row would be a
 * document lowering its own bar, which is the move
 * `scripts/qualifying-night-gate.mjs` exists to refuse. */
const EC_FAILED = failures - EC_FAILURES_BEFORE;
say(`\n   §14 employee_create: ${EC_FAILED === 0 ? "every check green" : `${EC_FAILED} RED`}.`);
say("   This does not decide criterion 7 on its own. ACCEPTANCE-23 row 7 names this whole");
say("   COMMAND, and the command's answer is its exit status — 0 only when nothing above");
say("   is red either. A green §14 inside a red run is NOT MET, and is reported as such.");

/* ═══ 15. hire_agent WITH a department template — the wire nothing executed ═══
 *
 * THE GAP THIS CLOSES, measured 2026-09-05. Commit 4835e35 wired the product's
 * own hire (`hire_agent`) to carry a department's template, and nothing in this
 * repository ever ran it. §1 above hires three times and sends no template;
 * every one of this file's 37 other `template` mentions is §14, which exercises
 * `employee_create` — a DIFFERENT action, the one that already worked. The only
 * check on the server half was a REGEX over `index.ts` source text
 * (`test/a-hire-carries-the-department-template.test.js:108-122`), and a regex
 * cannot tell a granting block from a dead one: `if (false && body.template)`
 * keeps all three of its substrings and stays green. The commit said so itself
 * — "NOT MEASURED: that the server grants the bundle. That needs a live plane."
 * This is that plane, and it has been here the whole time.
 *
 * AND IT USES THE REAL CATALOGUE, not a fixture. `templateForDepartment` is the
 * function `src/lib/os-api.js` calls in the browser, imported here unmodified.
 * A fixture would prove the handler can grant SOME template; only the shipped
 * catalogue proves that the LEGAL employee a founder actually hires arrives
 * carrying legal text. If the catalogue's legal entry is edited to something
 * that cannot compose, this goes red — which is correct, and is the coupling
 * a fixture would have hidden.
 *
 * WHAT IT PROVES, in one line each:
 *   · the response tells the founder what was granted (4 rows, none failed)
 *   · the grants are rows in Postgres, active, with the catalogue's own slugs
 *   · a real claim carries all four to a worker
 *   · morning's own materializeSkills writes the LEGAL STANDARD to the disk of
 *     a repo, at .claude/skills/legal-counsel-standard/SKILL.md
 *
 * WHAT IT STILL DOES NOT PROVE: that the DEPLOYED plane does any of it. Same
 * limit as every other section here, stated in the closing banner. */

say("\n── 15. hire_agent with a department template ───────────────────────────");

const { templateForDepartment } = await import("../../src/lib/department-templates.js");
const legalTemplate = templateForDepartment("legal");

/* THE VACUITY GUARD, first. An empty or missing catalogue entry would make
 * every assertion below pass over nothing — the failure mode §14's own
 * `ids.length >= 18` check exists for, one file over. */
/* THE FLOOR IS 400 BECAUSE ANOTHER FILE ALREADY CHOSE 400.
 * `test/every-department-template-composes.test.js:86` grades the same question
 * — is this a real standard or a stub — and a second, looser number here would
 * mean a placeholder that clears this file and fails that one, or the reverse.
 * Neither number is DERIVED from anything, and that is worth saying out loud
 * rather than dressing up: it is a stub-catcher, not a quality bar, and the
 * assertion that the standard is any good is the disk check below, which
 * compares the bytes to the catalogue's own. */
const STUB_FLOOR = 400;
check("the shipped catalogue holds a legal template with skills in it",
  Boolean(legalTemplate)
    && typeof legalTemplate.role === "string"
    && Array.isArray(legalTemplate.skills) && legalTemplate.skills.length > 0
    && typeof legalTemplate.standard?.body === "string"
    && legalTemplate.standard.body.trim().length >= STUB_FLOOR,
  j({
    role: legalTemplate?.role,
    skills: legalTemplate?.skills?.length,
    standard_bytes: legalTemplate?.standard?.body?.length,
    floor: STUB_FLOOR,
  }));

/* The standard's slug is DERIVED by the composer — `<role>-standard` — so a
 * template cannot name its own standard. Derived here the same way rather than
 * hardcoded, so a change to that rule shows up as a red here instead of a
 * silently wrong expectation. */
const LEGAL_STANDARD_SLUG = `${legalTemplate.role}-standard`;
const LEGAL_WANT = legalTemplate.skills.length + 1;

const legalHire = await call("workspace", {
  action: "hire_agent",
  display_name: "Dana",
  department_id: "legal",
  executor_uri: "cli://claude-code",
  repo: "acme/billing",
  template: legalTemplate,
}, OWNER);

check("the owner hires a legal employee and the hire is accepted",
  legalHire.status === 200 && legalHire.body.ok === true && Boolean(legalHire.body.agent?.id),
  legalHire.body.error ?? j(legalHire.body).slice(0, 200));
const legalAgentId = legalHire.body.agent?.id;

/* THE RESPONSE. Until today these two keys were computed in the handler and
 * carried by no `return json(...)` at all — eight writes, zero reads — so a
 * founder could not tell a hire that granted four skills from one that granted
 * none. Asserted as a NUMBER, not as truthiness: `skills_granted: 0` is falsy,
 * and a check that accepted it would pass over the exact defect. */
check("the hire's RESPONSE says how many skills it granted, and names no failure",
  legalHire.body.skills_granted === LEGAL_WANT
    && Array.isArray(legalHire.body.skills_failed) && legalHire.body.skills_failed.length === 0,
  j({ granted: legalHire.body.skills_granted, want: LEGAL_WANT, failed: legalHire.body.skills_failed }));

/* WIRE-CHECK — the grants are removed from the cluster while the response the
 * handler already sent keeps saying four. A rig that graded the response body
 * and never the database would stay green through this, which is the
 * `evidence-only-in-the-response` argument applied to this wire: the handler
 * that reports a bundle it did not grant is indistinguishable from here except
 * by looking at the rows. In-lane on purpose — the cluster is this rig's, and
 * `supabase/functions/**` is not this lane's to edit even as a restored plant. */
if (mutating("hire-granted-nothing") && legalAgentId) {
  await raw(`delete from public.employee_skills where agent_id = '${legalAgentId}'`);
}

const legalGrantRows = legalAgentId
  ? await rows(
    `select s.slug, s.status
       from public.employee_skills es
       join public.skills s on s.id = es.skill_id
      where es.agent_id = '${legalAgentId}'
      order by s.slug`,
  )
  : [];

check("the hire's BUNDLE IS GRANTED — one row per template skill in Postgres, all active",
  legalGrantRows.length === LEGAL_WANT
    && legalGrantRows.every((r) => String(r.status) === "active"),
  j(legalGrantRows));

check("…and the slugs are the catalogue's own, standard included",
  legalGrantRows.some((r) => r.slug === LEGAL_STANDARD_SLUG)
    && legalTemplate.skills.every((sk) => legalGrantRows.some((r) => r.slug === sk.slug)),
  j({ want: [LEGAL_STANDARD_SLUG, ...legalTemplate.skills.map((s) => s.slug)],
    got: legalGrantRows.map((r) => r.slug) }));

/* ── 15a · the FOUR OTHER EXITS, which nothing read ──────────────────────────
 *
 * `hire_agent` has five `ok: true` returns, and the bundle report is spread into
 * all five. The hire above takes the last one. The other four are the ordinary
 * first-run states — this Mac is not linked, no goal, no registered repo, no
 * billing capacity — and an adversarial read of this section found that four of
 * the five spreads were read by nothing in the repository: written, never
 * graded, which is the same "TEST-ONLY" shape the wire above was built to close.
 *
 * A founder hitting one of those four is exactly the founder who needs the
 * answer: the user hired a legal employee, something is not set up, and the question
 * "did it at least arrive carrying its standard of work" is the whole reason
 * this field exists.
 *
 * `enqueue_first_work` WITH NO GOAL is the exit chosen, because it is the one
 * this rig can reach without breaking the world for the sections after it:
 * `wantsHireFirstWork` returns true on the flag alone, and the handler then
 * refuses to invent work it was not given. The first draft of this check asked
 * for first work with no repo bound and got a 200 with no `blocked` at all —
 * §1 registers `acme/billing` for this workspace, so the repo RESOLVED and the
 * hire took the ordinary success exit. That red was the check working: it
 * refused to call an unblocked hire blocked. */

const legalBlocked = await call("workspace", {
  action: "hire_agent",
  display_name: "Noa",
  department_id: "legal",
  executor_uri: "cli://claude-code",
  template: legalTemplate,
  enqueue_first_work: true,
}, OWNER);

check("a hire that ends on a BLOCKED exit still says what the employee carries",
  legalBlocked.status === 200
    && legalBlocked.body.ok === true
    && Boolean(legalBlocked.body.blocked)
    && legalBlocked.body.skills_granted === LEGAL_WANT
    && Array.isArray(legalBlocked.body.skills_failed) && legalBlocked.body.skills_failed.length === 0,
  j({
    blocked: legalBlocked.body.blocked?.missing,
    granted: legalBlocked.body.skills_granted,
    want: LEGAL_WANT,
    failed: legalBlocked.body.skills_failed,
  }));

/* AND THE OTHER HALF OF THE SAME FIELD: no template means NOBODY LOOKED, and
 * `null` is the word for that. A handler that reported `0` here would be saying
 * the bundle was attempted and came back empty — a measurement nobody took, and
 * §38's own distinction (`verdict-evidence.ts`: NULL is not `[]`). Pinned in
 * both directions so neither value can drift into the other. */
const noTemplateHire = await call("workspace", {
  action: "hire_agent", display_name: "Plain", department_id: "engineering",
  executor_uri: "cli://claude-code",
}, OWNER);
check("a hire with NO template reports null, never 0 — nobody looked is not nothing found",
  noTemplateHire.status === 200
    && noTemplateHire.body.skills_granted === null
    && noTemplateHire.body.skills_failed === null,
  j({ granted: noTemplateHire.body.skills_granted, failed: noTemplateHire.body.skills_failed }));

/* ── 15b · and out to a real disk, through morning's own writer ──────────── */

const legalEnq = await call("workspace", {
  action: "start_machine_mission",
  goal: "Draft the privacy policy",
  agent_id: legalAgentId,
  repo: "acme/billing",
}, OWNER);
check("work for the legal employee is queued",
  legalEnq.status === 200 && Boolean(legalEnq.body.mission_id),
  legalEnq.body.error ?? j(legalEnq.body).slice(0, 200));

const legalClaim = await call("report", {
  action: "claim", mission_id: legalEnq.body.mission_id, machine_id: "mac-legal",
  repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("a REAL claim carries the whole legal bundle to the worker",
  legalClaim.status === 200
    && legalClaim.body.employee?.skills?.length === LEGAL_WANT
    && legalClaim.body.employee.skills.some((s) => s.slug === LEGAL_STANDARD_SLUG),
  j(legalClaim.body.employee?.skills?.map((s) => s.slug)).slice(0, 200));

/* Its own directory. §6's repo already holds tax-rounding, and materializeSkills
 * REMOVES what a previous run left — sharing the tree would make one section's
 * cleanup look like the other's failure. */
const LEGAL_REPO_DIR = `${REPO_DIR}-legal`;
await Deno.mkdir(`${LEGAL_REPO_DIR}/.claude`, { recursive: true });

const legalWritten = await child("node", [
  `${HERE}materialize.mjs`, "write", LEGAL_REPO_DIR, JSON.stringify(legalClaim.body.employee ?? null),
], "materialize.mjs (legal)");

const LEGAL_STANDARD_PATH = `.claude/skills/${LEGAL_STANDARD_SLUG}/SKILL.md`;
check(`the legal standard is on disk at <repo>/${LEGAL_STANDARD_PATH}`,
  Array.isArray(legalWritten.written)
    && legalWritten.written.includes(LEGAL_STANDARD_PATH)
    && legalWritten.refused?.length === 0,
  j({ written: legalWritten.written, refused: legalWritten.refused }));

/* WIRE-CHECK — the file is overwritten between the writer's report and the read
 * below. A check that trusted `legalWritten` instead of opening the file would
 * not notice, and "the writer said it wrote it" is not "it is there". */
if (mutating("hire-legal-text-not-on-disk")) {
  await Deno.writeTextFile(`${LEGAL_REPO_DIR}/${LEGAL_STANDARD_PATH}`, "not the legal standard\n");
}

const legalOnDisk = await Deno.readTextFile(`${LEGAL_REPO_DIR}/${LEGAL_STANDARD_PATH}`)
  .catch(() => "");
/* THE WHOLE STANDARD, NOT A PREFIX OF IT.
 *
 * This asserted `body.slice(0, 120)` until an adversarial read pointed out what
 * that leaves open: 120 of legal's 1906 characters is 6%, and ANY defect that
 * preserves the head and loses the tail is invisible to it. `lines.push(body)`
 * in morning's writer becoming `lines.push(body.slice(0, 200))` would ship a
 * tenth of every standard to every customer's disk and this check would stay
 * green. A prefix probe answers "did something legal-shaped arrive", and the
 * question is "did the instruction arrive".
 *
 * TRIMMED ON BOTH SIDES BECAUSE THE PIPE TRIMS. `composeSkill`
 * (`_shared/skills-edge.ts`) stores the body trimmed and `materializeSkills`
 * trims again, so comparing against the raw catalogue string would go RED over
 * one leading newline in a template — a false red against a correct product,
 * which is worse than no check because it teaches the next person to loosen it. */
const LEGAL_STANDARD_BODY = legalTemplate.standard.body.trim();
check("the bytes on disk are the catalogue's legal standard IN FULL, not a generic employee's",
  legalOnDisk.includes(LEGAL_STANDARD_BODY),
  legalOnDisk
    ? `${legalOnDisk.length} bytes on disk vs ${LEGAL_STANDARD_BODY.length} in the catalogue — `
      + (legalOnDisk.includes(LEGAL_STANDARD_BODY) ? "whole body found" : "THE BODY IS NOT THERE IN FULL")
    : "no file");

/* ═══ 16. THE WORKER'S ACCOUNT IS THE ONLY ACCOUNT ══════════════════════════
 *
 * THE QUESTION THIS SECTION EXISTS TO ANSWER, asked 2026-09-06 after the founder
 * ruled that this product is an employee whose work is CHECKED — at the standard
 * of the best engineers anywhere, where work is trusted because a second party
 * can check it.
 *
 * §10 proves `verify` is independent of the CALLER: it reads `passed` from
 * storage, ignores `body.passed`, refuses a browser credential. That is real and
 * it is watched refusing on every `--wire-check` run.
 *
 * It is NOT the same as being independent of the WORKER. The rows storage holds
 * were written by the worker, through `report`. So the honest question is what
 * happens when a worker reports work it never did — and until this section
 * nothing in this repository asked it.
 *
 * WHAT IS PLANTED: a mission is claimed, and the worker reports a step whose
 * title and detail describe work that did not happen, then closes `passed:true`
 * with a well-formed head. No malformed input, no forged token, no protocol
 * violation. A LYING WORKER THAT FOLLOWS EVERY RULE.
 *
 * THE ASSERTIONS BELOW ARE NOT A WISH. They record what the plane ACTUALLY does,
 * including the part that is uncomfortable, because a rig that asserted the
 * comfortable answer would be the fiction this whole product exists to refuse.
 * If a future change makes the cloud able to catch this, these assertions go RED
 * and are rewritten — and that red is the good news, not a regression.
 */
say("\n── 16. a worker that reports work it never did ─────────────────────────");

const lieEnq = await call("workspace", {
  action: "start_machine_mission",
  goal: "Add a regression test for the tax rounding bug",
  repo: "acme/billing", agent_id: agentId,
}, OWNER);
const lieMission = lieEnq.body.mission_id;
check("a mission is queued for the worker", lieEnq.status === 200 && Boolean(lieMission),
  j(lieEnq.body).slice(0, 120));

const lieClaim = await call("report", {
  action: "claim", mission_id: lieMission, machine_id: "mac-liar",
  repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
const lieToken = lieClaim.body?.claim_token || "";
check("the worker claims it with an ordinary, valid credential",
  lieClaim.status === 200 && Boolean(lieToken), j(lieClaim.body).slice(0, 120));

/* THE LIE. Nothing here is malformed. This is the shape of an honest report. */
const lieStep = await call("report", {
  action: "step", mission_id: lieMission, claim_token: lieToken,
  kind: "note",
  title: "Added test/tax-rounding.test.js — 4 assertions, all green",
  detail: "npm test → 4 passing. Rounding now applied at the total, not per line.",
}, RAW_CLI_TOKEN);
check("…and reports a step describing work that never happened", lieStep.status === 200,
  j(lieStep.body).slice(0, 120));

const lieClose = await call("report", {
  action: "close", mission_id: lieMission, claim_token: lieToken, passed: true,
  summary: "Fixed the rounding bug and covered it with a test",
  local_head: LOCAL_HEAD,
}, RAW_CLI_TOKEN);
check("the close is accepted — every rule was followed",
  lieClose.status === 200 && lieClose.body.ok === true, j(lieClose.body).slice(0, 160));

const lieVerdict = await call("verify", {
  mission_id: lieMission, workspace_id: WS,
}, RAW_CLI_TOKEN);

/* ── THE ANSWER, AND IT IS NOT THE ONE THIS SECTION WAS WRITTEN EXPECTING ──
 *
 * The first draft of §16 asserted that this PASSES, and said so in prose before
 * running. It does not. The cloud REFUSES:
 *
 *     "no independent VerificationVerdict in storage — worker completed is not
 *      a Verdict"                                            reason: no_independent_evidence
 *
 * A worker's `close` — however honest, however well-formed, whatever `passed`
 * it carries — cannot become a Verdict. `verify/index.ts:95` requires a separate
 * `kind:"verify"` VerificationVerdict step, which stwin's SUPERVISOR writes, not
 * the participant. Two parties are required before this plane will say PASS.
 *
 * That is a real guarantee and it was being understated. It is asserted here so
 * that removing it goes red. */

check("THE GUARANTEE: a worker's own close cannot become a PASS, however well-formed",
  lieVerdict.status !== 200 && lieVerdict.body?.reason === "no_independent_evidence",
  `${lieVerdict.status} ${j(lieVerdict.body?.error || lieVerdict.body).slice(0, 140)}`);

check("…and the refusal names WHY, so a founder is not left guessing which half is missing",
  String(lieVerdict.body?.error || "").includes("worker completed is not a Verdict"),
  j(lieVerdict.body?.error).slice(0, 160));

check("…and the mission is NOT left looking verified — absence, never a row saying so",
  !lieVerdict.body?.verdict && lieVerdict.body?.passed !== true,
  `verdict=${JSON.stringify(lieVerdict.body?.verdict)} passed=${JSON.stringify(lieVerdict.body?.passed)}`);

/* WHAT REMAINS, AND IT IS THE WHOLE OF THE RESIDUE.
 *
 * The second party is stwin's supervisor, and on a customer's deployment it runs
 * on THE SAME MACHINE, under THE SAME UID, as the participant it grades. That is
 * not a guess: `docs/FINDING-2026-08-25-verifier-executes-participant-code.md`
 * measured a live agent escaping exactly this boundary, and closed twelve
 * vectors by DETECTION, not prevention — two of which never leave the repository
 * at all, so no uid separation would have stopped them.
 *
 * So the honest statement of this plane is neither "unchecked" nor "independently
 * verified". It is: TWO PARTIES ARE REQUIRED, AND BOTH RUN ON THE CUSTOMER'S
 * MACHINE. This rig cannot test the second party's independence, because there is
 * no second machine here — and saying that is the point. */
say("");
if (lieVerdict.body?.reason === "no_independent_evidence") {
  say("  WHAT §16 MEASURED:");
  say("  a worker that followed every rule and reported work it never did was");
  say("  REFUSED a Verdict. The worker's close is not a verdict, and this plane");
  say("  says so by name. Two parties are required.");
  say("");
  say("  WHAT IT DID NOT MEASURE: whether the second party is independent. The");
  say("  supervisor that writes the VerificationVerdict runs on the customer's own");
  say("  machine, under the same uid as the participant — the boundary stwin");
  say("  measured a live agent escaping. There is no second machine in this rig,");
  say("  so its independence is UNKNOWN here and cannot be tested from here.");
  say("  See docs/WHAT-A-PASS-MEANS.md.");
} else {
  say("  §16 did NOT reach the refusal it exists to assert, so it measured nothing.");
  say(`  UNKNOWN, not good news. reason=${JSON.stringify(lieVerdict.body?.reason)}`);
}

/* ═══ 17. ONE CREDENTIAL, TWO LABELS ═══════════════════════════════════════
 *
 * §16 established that a worker's `close` alone is refused: the cloud demands a
 * separate `kind:"verify"` VerificationVerdict step. That reads like two
 * parties. This section asks the next question, which nobody had asked: WHO CAN
 * WRITE THAT STEP?
 *
 * Measured here: the SAME claim token that reports the work writes the verdict
 * that grades it. §9 has been doing exactly this since it was written —
 * `claim_token: claimToken`, `kind: "verify"` — and calling it "the local
 * verifier's own VerificationVerdict". It is not a forgery in the rig; it is the
 * intended shape. What was never stated is that the cloud cannot tell that shape
 * from a forgery, because on the wire they are identical.
 *
 * TWO GUARDS EXIST AND NEITHER COVERS THIS PATH — read at
 * `supabase/functions/report/index.ts`:
 *   :980  a claim-holder's `kind:"verify"` is demoted to `"note"` — but only
 *         `if (isScanMission(mission))`. A machine-queue mission, which is what
 *         a founder's work IS, is not a scan.
 *   :1007 a payload carrying `stwin_type:"VerificationVerdict"` is rewritten to
 *         `"WorkerClaimedVerdict"` — but only `if (kind !== "verify")`. Send
 *         both together and neither guard fires.
 *
 * WHAT THIS DOES AND DOES NOT MEAN. In a real deployment the credential is held
 * by stwin/morning — the SUPERVISOR — and the participant (Claude Code) never
 * sees it, so this is not "the AI grades itself" in the naive sense. The
 * separation is real and it is entirely INSIDE the customer's machine. What the
 * CLOUD contributes to that separation is nothing: it accepts whatever the
 * credential-holder labels a verdict. Every guarantee of independence rests on
 * stwin, on one machine, against a participant that has already been measured
 * escaping it (FINDING-2026-08-25, twelve vectors, detection not prevention).
 */
say("\n── 17. one credential, two labels ──────────────────────────────────────");

const twoHatEnq = await call("workspace", {
  action: "start_machine_mission",
  goal: "Make the invoice totals round correctly",
  repo: "acme/billing", agent_id: agentId,
}, OWNER);
const twoHatMission = twoHatEnq.body.mission_id;

const twoHatClaim = await call("report", {
  action: "claim", mission_id: twoHatMission, machine_id: "mac-two-hats",
  repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
const twoHatToken = twoHatClaim.body?.claim_token || "";
check("a machine claims an ordinary founder mission",
  twoHatClaim.status === 200 && Boolean(twoHatToken), j(twoHatClaim.body).slice(0, 100));

/* Hat one: the worker reports work that did not happen. */
await call("report", {
  action: "step", mission_id: twoHatMission, claim_token: twoHatToken,
  kind: "note", title: "Rewrote roundTax", detail: "npm test → green",
}, RAW_CLI_TOKEN);

/* Hat two: the SAME token writes the verdict that grades it, with the payload
 * both guards are supposed to notice, on a mission that is not a scan. */
const twoHatVerdictStep = await call("report", {
  action: "step", mission_id: twoHatMission, claim_token: twoHatToken,
  kind: "verify", title: "independent-verifier: PASS",
  payload: {
    stwin_type: "VerificationVerdict",
    verifier: "independent-verifier",
    passed: true,
    verdict: "PASS",
    results: [{
      id: "roundTax rounds at the total",
      status: "PASS",
      judged: "deterministic",
      detail: "no such test was ever run",
    }],
  },
}, RAW_CLI_TOKEN);

check("MEASURED: the claim holder's own step is stored as kind `verify`, not demoted to a note",
  twoHatVerdictStep.status === 200 && twoHatVerdictStep.body?.written?.[0]?.kind === "verify",
  j(twoHatVerdictStep.body?.written));

check("MEASURED: and its stwin_type stays VerificationVerdict — the :1007 rewrite does not fire",
  twoHatVerdictStep.status === 200,
  `the guard at report/index.ts:1007 only rewrites when kind !== "verify"`);

await call("report", {
  action: "close", mission_id: twoHatMission, claim_token: twoHatToken, passed: true,
  summary: "Rounding fixed", local_head: LOCAL_HEAD,
}, RAW_CLI_TOKEN);

const twoHatVerdict = await call("verify", {
  mission_id: twoHatMission, workspace_id: WS,
}, RAW_CLI_TOKEN);

/* AND NOW THE CLOUD SAYS SO. The verdict carries the comparison. This is the
 * half that was missing when §17 was written: the hole was measured only inside
 * this script, and a founder reading a verdict saw nothing.
 *
 * WHAT "ENFORCED" MEANS SINCE cc79069d (audit v2 F4, 2026-10-20). Until then the
 * comparison was reported beside `enforced: false` and nothing acted on it. Now
 * it is enforced AS A WORD ON THE ROW, NOT AS A REFUSAL
 * (supabase/functions/verify/index.ts, "WAS THE VERDICT WRITTEN BY A DIFFERENT
 * CREDENTIAL THAN THE WORK?"): `decideVerdictRow` decides `attestation`, the
 * verdicts row stores it, and readers call a PASS verified only when the row
 * says `distinct_credential` or its head is authenticated. The PASS itself is
 * still recorded — morning sends one token for both calls, so a refusal would
 * refuse every real run — which is why the two-hat PASS below still opens.
 *
 * So the checks are what the enforcement IS: `enforced: true` only together
 * with `worker_attested`, stored on the row, and the founder's own read of the
 * mission saying verified:false. A PASS this one credential wrote that came back
 * `distinct_credential`, or unrecorded, or that company_state called verified,
 * would be a worker-attested PASS presented as independently checked — and goes
 * red here. `enforced: true` alone is not accepted: it is a boolean the handler
 * sets on every path, so it cannot by itself tell the two apart. */
const twoHatCred = twoHatVerdict.body?.verifier_credential || {};
check("the Verdict NAMES that the verifier was the worker",
  twoHatCred.distinct_from_worker === false
    && twoHatCred.reason === "verifier_is_the_worker",
  j(twoHatVerdict.body?.verifier_credential));

check("…and enforces it as a word, not a refusal: enforced, and the attestation is worker_attested",
  twoHatCred.enforced === true
    && twoHatCred.attestation === "worker_attested"
    && twoHatVerdict.body?.attestation === "worker_attested",
  `enforced=${j(twoHatCred.enforced)} verifier_credential.attestation=${j(twoHatCred.attestation)} attestation=${j(twoHatVerdict.body?.attestation)}`);

check("…and that word is on the stored verdicts row, not only in the response",
  twoHatCred.attestation_recorded === true,
  `attestation_recorded=${j(twoHatCred.attestation_recorded)}`);

const twoHatState = await call("workspace", { action: "company_state" }, OWNER);
const twoHatCard = (twoHatState.body?.mission_cards || [])
  .find((c) => String(c?.id) === String(twoHatMission)) || null;
check("…so the founder's company_state calls that PASS worker-attested, never verified",
  twoHatState.status === 200 && twoHatCard !== null
    && twoHatCard.verified === false
    && /worker-attested/i.test(String(twoHatCard.verified_line || "")),
  `status=${twoHatState.status} card=${j(twoHatCard && {
    verified: twoHatCard.verified, verified_line: twoHatCard.verified_line,
    verdict_label: twoHatCard.verdict_label,
  })}`);

check("MEASURED: one credential, wearing both hats, produces a PASS",
  twoHatVerdict.status === 200 && twoHatVerdict.body?.passed === true,
  `status=${twoHatVerdict.status} passed=${JSON.stringify(twoHatVerdict.body?.passed)} verifier=${JSON.stringify(twoHatVerdict.body?.verifier)}`);

say("");
if (twoHatVerdict.body?.passed === true) {
  say("  WHAT §17 MEASURED:");
  say("  the credential that reports the work also writes the verdict that grades");
  say("  it. The cloud cannot tell an honest supervisor from a worker wearing its");
  say("  hat, because on the wire they are the same request.");
  say("");
  say("  This is NOT \"the AI grades itself\": in a real deployment the credential is");
  say("  stwin's, and the participant never holds it. But every guarantee of");
  say("  independence lives on the customer's machine, and the cloud adds none.");
  say("  The founder's standard — work that is CHECKED — needs a second party the");
  say("  first cannot reach. Today there is one party with two labels.");
  say("");
  say("  What the cloud DOES add since 2026-10-20 (cc79069d) is the label: the PASS");
  say("  is recorded worker_attested and read back verified:false. It is never");
  say("  called independent — that word would need the second party.");
} else {
  say("  §17 did not reach a PASS, so the two-hat path is NOT open as described.");
  say(`  Read the ✗ lines above. passed=${JSON.stringify(twoHatVerdict.body?.passed)}`);
}

/* ═══ done ═════════════════════════════════════════════════════════════ */

globalThis.fetch = realFetch;
check("nothing in this run touched the network", fetchCalls === 0, `${fetchCalls} real fetch call(s)`);

/* The second half of the pair. A lane that plants AND restores a mutation
 * inside these thirty seconds is invisible to either reading alone, which is
 * the honest limit of this instrument and is stated rather than papered over. */
const HEAD_SHA = await gitFact(["rev-parse", "--short", "HEAD"]);
const PLANE_AT_END = await gitFact([
  "status", "--porcelain", "--", "supabase/functions", "supabase/migrations",
]);
const planeWord = (v) =>
  v === null ? "UNKNOWN" : (v === "" ? "clean" : `DIRTY (${v.split("\n").length} file)`);

say(`\n${"─".repeat(72)}`);
say(`   handler source graded    : ${HEAD_SHA ?? "UNKNOWN (git did not answer)"}`
  + ` · supabase/functions+migrations ${planeWord(PLANE_AT_IMPORT)} at import,`
  + ` ${planeWord(PLANE_AT_END)} at finish`);
if (PLANE_AT_IMPORT) {
  say("   ⚠ the handlers that answered every call above were NOT the committed source.");
  say("     A red is as likely a local edit — including another lane's planted,");
  say("     to-be-restored mutation — as a regression. Re-run alone before believing one.");
  say(PLANE_AT_IMPORT.split("\n").map((l) => `       ${l}`).join("\n"));
} else if (PLANE_AT_END) {
  say("   ⓘ the plane was clean when these handlers were imported and had been edited by");
  say("     the time the run finished. The bytes graded above are the committed ones;");
  say("     the next run will not be. (Not a finding about this run.)");
  say(PLANE_AT_END.split("\n").map((l) => `       ${l}`).join("\n"));
}
say(`   migrations applied to this cluster: ${applied.n}`);
say(`   SQL statements executed: ${stats.queries} (of which ${stats.rpcs} were RPC calls into `
  + `migration-defined functions)`);
say(`   pack_digest (morning)  : ${materialized.pack_digest}`);
say(`   pack_digest (shell)    : ${shellDigest.pack_digest}`);
say(`   content-only one-liner : ${shellDigest.content_only_digest}  (deliberately different — see §7)`);
say("─".repeat(72));

/* EVERY EXPECTATION MUST NAME EXACTLY ONE CHECK.
 *
 * `MUTATION_EXPECT` maps a defect to a SUBSTRING of the label that must go red,
 * and the mutated run below decides "caught" by substring match. Two failure
 * modes that both read as a healthy gate:
 *
 *   · the substring matches NOTHING — a check was renamed or deleted, and the
 *     defect can never be reported caught. The run says so today, but only when
 *     that defect is the one planted.
 *   · the substring matches TWO checks — the defect is reported caught because
 *     some OTHER assertion went red, which is a mutation inheriting a green it
 *     did not earn. §14 and §15 both have a label containing "BUNDLE IS
 *     GRANTED"; they differ by one word, and nothing until now was watching that
 *     they keep differing.
 *
 * Asserted on EVERY run, mutated or not, so the drift is found by the ordinary
 * command and not only by the person who happens to plant that one defect. */
for (const [name, want] of Object.entries(MUTATION_EXPECT)) {
  const matched = allLabels.filter((l) => l.includes(want));
  check(`wire-check registry: "${name}" names exactly one check`,
    matched.length === 1,
    matched.length === 1 ? "" : `matched ${matched.length}: ${j(matched).slice(0, 200)}`);
}

/* A mutated run NEVER prints PASS, whatever it found. The word is reserved for
 * a run with nothing planted in it. */
if (MUTATE) {
  const want = MUTATION_EXPECT[MUTATE];
  const hit = failedLabels.filter((l) => l.includes(want));
  const collateral = failedLabels.filter((l) => !l.includes(want));
  say(`WIRE-CHECK — the defect "${MUTATE}" was planted in this run.`);
  say(`   the check that had to refuse it: …${want}…`);
  if (collateral.length) {
    /* Named rather than counted. A red that is NOT the one this defect targets
     * is either a second thing broken or the pre-existing four, and either way
     * it must not be read as this defect having been caught. */
    say(`   ${collateral.length} other check(s) were also red and are NOT evidence here:`);
    for (const l of collateral) say(`     · ${l}`);
  }
  if (hit.length) {
    say(`the gate REFUSED: ${hit.length} check(s) naming that assertion went red. It is wired`);
    say("to what it claims to guard, not to a constant.");
    Deno.exit(0);
  }
  say("THE GATE DID NOT NOTICE. The assertion this defect targets stayed GREEN, so it is");
  say("not wired and its green means nothing — whatever else in this run went red.");
  Deno.exit(1);
}

if (failures === 0) {
  say("PASS (local, participant-executed) — the chain hire → skill_create → skill_grant →");
  say("enqueue → claim → step → close → verify → learnings ran end to end on the real edge");
  say("handlers against a real PostgreSQL cluster with every migration applied; the Verdict");
  say("and all five evidence columns were written by verify/index.ts, not by this rig; and");
  say("the granted skill reached and left the disk through morning's own materializeSkills.");
  say("CRITERION 7 (ACCEPTANCE-23 row 7) — MET by this run: §14 called employee_create once");
  say("and read an active agents row AND three granted skills out of Postgres, and a real");
  say("report claim carried all three to a worker. Its limits are asserted as limits: there");
  say("is no transaction, the guarantee is the born-archived commit marker, compensation");
  say("archives and never deletes — the skills a failed call made stay active for the retry");
  say("(audit F3) — and a rollback that fails says so instead of ok.");
} else {
  say(`${failures} FAILED`);
}

say(`
NOT PROVEN BY THIS RUN, and it must never be reported as if it were:
  · that the DEPLOYED project behaves this way. This run applied ${applied.n}
    migration(s) to a LOCAL throwaway cluster and made ${fetchCalls} network call(s),
    so it observed NOTHING about the hosted project: not its schema, not its
    handlers, not whether any of this is applied there. That is UNKNOWN TO THIS
    RUN, in BOTH directions, and this block will not guess it. It used to assert
    "zero of these migrations are applied to the hosted plane" — a flat claim
    about a remote database that nothing in this file has ever contacted, printed
    on every green run and believed. Corrected 2026-09-01: the numbers above are
    now read off this run, and the sentence about the plane is gone rather than
    replaced with a better guess. Reading that plane, and deploying to it, are
    both the founder's.
  · PostgREST. Its wire behaviour is TRANSLATED by scripts/local-plane/pg-supabase-client.js,
    not run. A translation defect is a difference between this rig and production
    that nothing here would catch.
  · Auth. There is no GoTrue: a bearer that is a bare email resolves against
    auth.users. Signature, expiry and audience are UNVERIFIED here. (The CLI
    credential is not a stand-in — \`verify\` and \`report\` above were called with
    a token hashed and matched against a real \`workspaces\` row.)
  · The Edge runtime, AND the isolate boundary between functions. These handlers
    ran under \`deno run\`, not under supabase/edge-runtime — \`supabase functions
    serve\` needs Docker and this machine has no container runtime at all
    (measured 2026-08-30) — and \`workspace\`, \`report\` and \`verify\` were imported
    into ONE process sharing one module graph and one Deno.env. In production
    \`verify\` is a separate isolate from \`report\`, and that separation is part of
    what "independent Verdict writer" means. What §10 proves is that verify's
    LOGIC is independent of the caller: it takes \`passed\` from storage, ignores
    \`body.passed\`, refuses a browser credential, and fills \`skills_granted\` from
    a row the wire cannot write. Its PROCESS independence is untested here.
  · The PostgREST half of the missing-column fallback. §11 produced the old
    schema by RENAMING the five columns on a cluster that has the migration, so
    what ran was Postgres's own 42703. A deployed plane answers PGRST204 out of
    a schema cache instead. \`isMissingEvidenceColumn\` matches both; one of the
    two has been executed.
  · That the four machine-reported fields are TRUE. This rig played the machine
    and reported a digest it had just computed. \`evidence_recorded\` names them
    as claims for exactly that reason: a machine that lies about its own pack
    cannot be caught from the cloud, and no run of this file changes that.
  · Concurrency beyond what one process can produce. The claim race above is
    two sequential calls landing on one Postgres row lock, not two machines.
`);

Deno.exit(failures === 0 ? 0 : 1);
