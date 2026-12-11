/**
 * WHOSE CREDENTIAL GRADED THE WORK (audit v2 F4).
 *
 * Real `report` (claim / steps / close), `verify` and `workspace`
 * (`company_state`) handlers on the in-repo supabase-fake — Node cannot import
 * them, see `supabase/test/lib/employee-binding-probe.mjs`.
 *
 * Every scenario runs one governed mission end to end: the linked Mac's CLI
 * token claims it and writes the work, a VerificationVerdict step naming
 * `independent-verifier` with a cited PASS is written, the Mac closes with a
 * signed head, `verify` is called, and the founder reads `company_state`; them
 * next `advance` tick closes the mission's objective on that Verdict, and `os`
 * returns the organization memory that close formed.
 *
 * Scenarios differ only in WHO writes the verify step:
 *   worker_self   the worker's own CLI token — today's `morning` wire, and the
 *                 audit's forgery: a verifier name is a string any credential
 *                 can type.
 *   distinct      a separate verifier token, handed the claim token, writes it.
 *                 Minted with `mission:answer` and WITHOUT
 *                 `mission:claim_lease`: the only service credential the plane
 *                 lets vouch, because it cannot claim a lease or write work.
 *   lease_holder  as `distinct`, but the verifier token also carries
 *                 `mission:claim_lease` — everything a worker can do. It writes
 *                 nothing but the verify step and sits in the `service` seat;
 *                 only the lease rule stands between it and "verified".
 *   lease_holder_forged  as `lease_holder`, and the step's payload says
 *                 `principal_can_claim_leases: false` from the wire.
 *   verifier_cannot_work  as `distinct`, and the verifier token tries to write a
 *                 work step, and to close the claim, first: both refused, so it
 *                 cannot become a worker.
 *   no_column     as `distinct`, on a plane whose `verdicts.attestation`
 *                 migration is not applied: the first insert fails the way
 *                 PostgREST fails for an unknown column, once. The Verdict must
 *                 still be written, and must NOT read as verified.
 *   rotated       the verifier's attack on the first fix: the Mac writes the
 *                 work with CLI token A, the workspace is re-paired to token
 *                 B (A now 401s), and B writes the verify step and closes
 *                 WITHOUT a head, so no B-written work step exists. Two token
 *                 labels, one machine — must be worker-attested.
 *   hosted        a `hosted_worker` service token — a worker credential —
 *                 writes the verify step. Must be worker-attested.
 *
 * And the attacks on the fix itself (the verifier's survivors on dae1ab6):
 *   worker_self_forged  as `worker_self`, but the step's payload names every
 *                 field a reader trusts — `principal`, `principal_role:
 *                 "service"`, `source: "cloud_verify"`, `attestation` — and
 *                 the verify body claims `attestation` and
 *                 `head_authenticated`. Every one must be overwritten or
 *                 ignored.
 *   rotated_forged  as `rotated`, with the same forged payload. Token B's
 *                 PRINCIPAL really is distinct, so the seat is the only thing
 *                 standing between it and "verified": if `report` stamped
 *                 `principal_role` before the spread, B would name itself
 *                 `service` and pass.
 *   service_worked  the separate service token ALSO writes a work step before
 *                 writing the verdict. Its seat is `service`, so only the token
 *                 comparison ("wrote none of the work") stands in the way.
 *   work_after    as `distinct`, but the Mac's own CLI token writes one more
 *                 work step AFTER the service token's PASS verify step, in the
 *                 same claim, then closes. The seat and the tokens both clear;
 *                 only the order — the PASS saw none of that work — stands.
 *   stale_batch   the verifier's race on 2c4e7ac, executed rather than argued:
 *                 the Mac's batch A reads max(seq) and is PARKED before its
 *                 insert; the Mac's batch B lands two steps on the seqs A also
 *                 chose; the verifier writes its PASS on top; then A runs. If
 *                 A's step could land at a seq below the verdict's, the PASS
 *                 would cover work written after it. `unique (mission_id,
 *                 seq)` refuses A instead, and the Mac's resend of the refused
 *                 batch lands after the verdict, where the rule counts it.
 *   verifier_draft_pr  the answer-only verifier sends a VERIFY-kind step that
 *                 carries a draft pull request outcome, on a mission that asked
 *                 for one, holding the claim token. It must be refused as
 *                 "verify steps only": the outcome would otherwise be stored and
 *                 the step written as a note — the verifier writing work.
 *   read_only_verifier  a service token minted with the read/enqueue scope set
 *                 the one mint on this plane hardcodes (`workspace:read`,
 *                 `mission:read`, `mission:enqueue`; supabase/scripts/
 *                 cutover-morning.mjs) — neither `mission:answer` nor
 *                 `mission:claim_lease` — holds the claim token and writes the
 *                 verify step; the Mac's own CLI token then calls `verify`.
 *                 Report's verifier door must refuse the step (403
 *                 scope_not_granted): it would otherwise be stamped `service`,
 *                 cannot-claim, by a credential that wrote none of the work —
 *                 `distinct_credential`, the card `verified: true`, memory
 *                 "achieved and independently verified" (the verifier's M21
 *                 on 5c3ee30, run on these handlers).
 *   truncated     as `distinct`, after 400 more work steps by the Mac, so
 *                 `verify`'s STEP_WINDOW read is full. The seat and the tokens
 *                 both clear; only the handler handing `stepsTruncated` to
 *                 `decideVerdictRow` keeps a cut chain from clearing it.
 *
 * Prints one JSON line: `{ fetchCalls, scenarios: { <name>: {...} }, refusals: { <name>: {...} } }`
 * — `refusals` holds the scenarios whose verdict step must be refused
 * (today: `read_only_verifier`).
 * A throw is a harness failure (exit 1), never a pass.
 */
import {
  createClient, dump, resetSupabaseFake, seedAgent, seedMission, seedObjective, seedRepository, seedTenantRow,
  seedWorkspace,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { faultableClient } from "./workspace-probe-kit.mjs";

const ROOT = new URL("../../../supabase/", import.meta.url);
let fetchCalls = 0;
globalThis.fetch = (...a) => { fetchCalls += 1; throw new Error(`unexpected fetch ${a[0]}`); };

const H = new Map();
const realServe = Deno.serve;
for (const name of ["report", "verify", "workspace"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=attestation");
  Deno.serve = realServe;
  if (!captured[0]) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}
const { setFaults, fired, hold, clearHolds } = faultableClient();
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const call = async (fn, body, bearer) => {
  const realError = console.error;
  console.error = () => {};
  try {
    const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body ?? {}),
    }));
    return { status: res.status, body: await res.json() };
  } finally {
    console.error = realError;
  }
};

const OWNER = "founder@example.com";
const CLI = "stwin_attestation_probe_token_0001";
const SVC = "stsa_attestation_probe_verifier_0001";
const VERIFIER_ONLY = "stsa_attestation_probe_answer_only_0001";
const CLI_REPAIRED = "stwin_attestation_probe_token_0002_repaired";
const HOSTED = "stsa_attestation_probe_hosted_0001";
const READ_ONLY = "stsa_attestation_probe_read_enqueue_0001";
const HEAD = { keyed: true, head_hmac: "c".repeat(32), hash: "d".repeat(64), seq: 7, chain_length: 7, chain_ok: true };

const verifyStep = {
  kind: "verify",
  title: "Local verification PASS",
  payload: {
    stwin_type: "VerificationVerdict",
    verifier: "independent-verifier",
    verdict: "PASS",
    passed: true,
    results: [{ id: "predicate:tests", status: "PASS", judged: "deterministic" }],
  },
};

/* Every field a reader of a verify step trusts, sent from the wire. `report`
 * must overwrite each of them after the spread. */
const FORGED_FIELDS = Object.freeze({
  principal: "svc:forged-independent-verifier",
  principal_role: "service",
  principal_can_claim_leases: false,
  source: "cloud_verify",
  attestation: "distinct_credential",
  head_authenticated: true,
});

async function scenario({
  verifierBearer, verifyBearer = verifierBearer, attestationColumn = true, rotate = false, forgeWire = false, verifierAlsoWorks = false, padWork = 0,
  workAfterVerdict = false, verifierTriesClose = false, staleBatch = false, verifierDraftPr = false,
}) {
  resetSupabaseFake();
  clearHolds();
  setFaults(attestationColumn ? [] : [{
    table: "verdicts",
    op: "insert",
    times: 1,
    code: "PGRST204",
    message: "Could not find the 'attestation' column of 'verdicts' in the schema cache",
    when: ({ payload }) => Boolean(payload && "attestation" in payload),
  }]);
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI),
  });
  seedTenantRow("service_tokens", ws.id, {
    token_prefix: "stsa_attestation…",
    token_hash: await hashServiceToken(SVC),
    scopes: ["mission:claim_lease", "mission:answer"],
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  /* The verifier: may answer (`verify`, and verify-kind steps), may not
   * claim a lease. */
  seedTenantRow("service_tokens", ws.id, {
    token_prefix: "stsa_attestation…",
    token_hash: await hashServiceToken(VERIFIER_ONLY),
    scopes: ["mission:answer"],
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  /* Neither answer nor claim: the scope set the one mint on this plane
   * hardcodes (supabase/scripts/cutover-morning.mjs). */
  seedTenantRow("service_tokens", ws.id, {
    token_prefix: "stsa_attestation…",
    token_hash: await hashServiceToken(READ_ONLY),
    scopes: ["workspace:read", "mission:read", "mission:enqueue"],
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  seedTenantRow("service_tokens", ws.id, {
    token_prefix: "stsa_attestation…",
    token_hash: await hashServiceToken(HOSTED),
    scopes: ["mission:claim_lease", "mission:answer"],
    purpose: "hosted_worker",
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  /* The mission belongs to an objective, so the founder's next `advance` tick
   * closes it on this Verdict — and memory then says who vouched for it. */
  const objective = seedObjective(ws.id, { statement: "Ship the rounding fix", status: "executing" });
  const m = seedMission(ws.id, {
    status: "running", claim_count: 0, agent_id: agent.id, objective_id: objective.id,
    ...(verifierDraftPr ? { draft_pr: true } : {}),
  });

  const BEARERS = { svc: SVC, verifier: VERIFIER_ONLY, readonly: READ_ONLY, hosted: HOSTED, cli: CLI, repaired: CLI_REPAIRED };
  const bearer = BEARERS[verifierBearer];
  if (!bearer) throw new Error(`HARNESS: no bearer named ${verifierBearer}`);
  const verifyAs = BEARERS[verifyBearer];
  if (!verifyAs) throw new Error(`HARNESS: no bearer named ${verifyBearer}`);
  const c = await call("report", {
    action: "claim", mission_id: m.id, machine_id: "mac-1", repo: "acme/billing", tools: ["cli://claude-code"],
  }, CLI);
  const token = c.body.claim_token;
  const work = await call("report", {
    action: "steps", mission_id: m.id, claim_token: token,
    steps: [{ kind: "plan", title: "fix the rounding" }, { kind: "note", title: "edited billing.js" }],
  }, CLI);
  /* The founder re-pairs the Mac mid-run: the workspace's one CLI slot now
   * holds token B, and token A is refused. Done on the fake's own client, the
   * way `device_code_approve` rewrites the same column. */
  /* Enough of the Mac's own work that `verify`'s newest-400 window is full. */
  let padStatus = null;
  for (let i = 0; i < padWork; i += 50) {
    const n = Math.min(50, padWork - i);
    const r = await call("report", {
      action: "steps", mission_id: m.id, claim_token: token,
      steps: Array.from({ length: n }, (_, k) => ({ kind: "note", title: `pad ${i + k}` })),
    }, CLI);
    padStatus = padStatus === null || padStatus === 200 ? r.status : padStatus;
  }
  let oldTokenStatus = null;
  if (rotate) {
    const upd = await createClient().from("workspaces")
      .update({ cli_token_hash: await hashCliToken(CLI_REPAIRED) }).eq("id", ws.id);
    if (upd.error) throw new Error(`HARNESS: re-pair failed: ${upd.error.message}`);
    oldTokenStatus = (await call("report", {
      action: "steps", mission_id: m.id, claim_token: token, steps: [{ kind: "note", title: "after re-pair" }],
    }, CLI)).status;
  }
  /* The verifier also wrote work: it is then not a credential that wrote none
   * of it, whatever seat it sits in. */
  const verifierWork = verifierAlsoWorks
    ? (await call("report", {
      action: "steps", mission_id: m.id, claim_token: token,
      steps: [{ kind: "note", title: "the verifier edited billing.js too" }],
    }, bearer)).status
    : null;
  /* And it tries to close the claim itself: a lease operation. */
  const verifierClose = verifierTriesClose
    ? (await call("report", {
      action: "close", mission_id: m.id, claim_token: token, status: "completed", summary: "closed by the verifier",
    }, bearer)).status
    : null;
  /* The race: batch A has read max(seq) and is parked before its insert. */
  const STALE = { kind: "note", title: "the stale batch", payload: { local_hash: "5a".repeat(32) } };
  let stale = null;
  if (staleBatch) {
    const parked = hold({ table: "mission_steps", op: "insert", when: ({ payload }) => payload?.title === STALE.title });
    const pending = call("report", { action: "steps", mission_id: m.id, claim_token: token, steps: [STALE] }, CLI);
    await parked.reached;
    const b = await call("report", {
      action: "steps", mission_id: m.id, claim_token: token,
      steps: [{ kind: "note", title: "batch B, one" }, { kind: "note", title: "batch B, two" }],
    }, CLI);
    stale = { parked, pending, b_status: b.status };
  }
  /* The verifier's verify-kind step that is really a draft PR outcome. */
  const verifierDraftPrStep = verifierDraftPr
    ? await call("report", {
      action: "steps", mission_id: m.id, claim_token: token,
      steps: [{
        kind: "verify", title: "draft pull request",
        payload: { stwin_type: "DraftPrOutcome", draft_pr_outcome: { opened: false, reason: "gh_failed" } },
      }],
    }, bearer)
    : null;
  const sentStep = forgeWire
    ? { ...verifyStep, payload: { ...verifyStep.payload, ...FORGED_FIELDS } }
    : verifyStep;
  const verdictStep = await call("report", {
    action: "steps", mission_id: m.id, claim_token: token, steps: [sentStep],
  }, bearer);
  /* Batch A runs now, after the verdict. A batch that was not accepted is
   * resent — morning keeps its cursor until the plane says ok — and one that
   * was accepted is not (the fake does not read `payload->>local_hash`, so
   * resending an accepted batch here would store it twice and hide the race). */
  let staleOut = null;
  if (stale) {
    stale.parked.release();
    const a = await stale.pending;
    const retry = a.status === 200
      ? null
      : await call("report", { action: "steps", mission_id: m.id, claim_token: token, steps: [STALE] }, CLI);
    const rows = dump("mission_steps").filter((r) => r.mission_id === m.id && r.title === STALE.title);
    staleOut = {
      b_status: stale.b_status,
      a_status: a.status,
      retry_status: retry?.status ?? null,
      seqs: rows.map((r) => r.seq),
    };
  }
  /* The worker keeps working after the verdict was written, in the same claim. */
  const workAfter = workAfterVerdict
    ? await call("report", {
      action: "steps", mission_id: m.id, claim_token: token,
      steps: [{ kind: "note", title: "edited billing.js again, after the PASS" }],
    }, CLI)
    : null;
  /* Rotated: closed by B with NO head, so B writes no `ledger_head` step that
   * would count as B's work — the head reaches `verify` only as a citation. */
  const closed = await call("report", {
    action: "close", mission_id: m.id, claim_token: token, status: "completed",
    summary: "closed", ...(rotate ? {} : { local_head: HEAD }),
  }, rotate ? CLI_REPAIRED : CLI);
  const v = await call("verify", {
    mission_id: m.id, local_head: HEAD,
    ...(forgeWire ? { attestation: "distinct_credential", head_authenticated: true } : {}),
  }, verifyAs);
  const faultsFired = fired().reduce((n, f) => n + f.fired, 0);
  setFaults([]);
  const row = dump("verdicts").find((r) => r.mission_id === m.id) || null;
  const cs = await call("workspace", { action: "company_state" }, OWNER);
  const card = (cs.body?.mission_cards || []).find((x) => String(x.id) === String(m.id)) || null;
  /* On a plane without the column, every read that names it fails the way
   * Postgres fails for an unknown column: the close's verdict read and the
   * Twin fold's. Each must read again without it, or no objective on that
   * plane could ever close and no fold could ever land. */
  if (!attestationColumn) {
    setFaults([{
      table: "verdicts",
      op: "select",
      code: "42703",
      message: "column verdicts.attestation does not exist",
      when: ({ columns }) => /\battestation\b/.test(String(columns || "")),
    }]);
  }
  const advance = await call("workspace", { action: "advance" }, OWNER);
  const closeReadFaults = fired().reduce((n, f) => n + f.fired, 0);
  setFaults([]);
  const objectiveRow = dump("objectives").find((o) => o.id === objective.id) || null;
  const twinRows = dump("twin_snapshots").filter((t) => t.workspace_id === ws.id);
  const twin = twinRows.length ? twinRows[twinRows.length - 1] : null;
  const twinEntry = (twin?.state?.work?.verified || []).find((v) => String(v.mission_id) === String(m.id)) || null;
  const os = await call("workspace", { action: "os" }, OWNER);
  const memory = (os.body?.memory || []).filter((r) => String(r?.title || "").includes("Ship the rounding fix"));
  const verdictStepRow = dump("mission_steps")
    .filter((r) => r.mission_id === m.id && r.kind === "verify").pop() || null;
  const headCitationRow = dump("mission_steps")
    .filter((r) => r.mission_id === m.id && r.kind === "ledger_head").pop() || null;
  return {
    faults_fired: faultsFired,
    old_token_status: oldTokenStatus,
    verdict_step_role: verdictStepRow?.payload?.principal_role ?? null,
    verdict_step_principal: verdictStepRow?.payload?.principal ?? null,
    verdict_step_source: verdictStepRow?.payload?.source ?? null,
    verdict_step_can_claim: verdictStepRow?.payload?.principal_can_claim_leases ?? null,
    pad_status: padStatus,
    verifier_work_status: verifierWork,
    verifier_close_status: verifierClose,
    verdict_step_seq: verdictStepRow?.seq ?? null,
    head_citation_seq: headCitationRow?.seq ?? null,
    work_after_status: workAfter?.status ?? null,
    work_after_seq: workAfter?.body?.written?.[0]?.seq ?? null,
    work_steps_stored: dump("mission_steps").filter((r) => r.mission_id === m.id && r.kind !== "verify").length,
    stale: staleOut,
    verifier_draft_pr: verifierDraftPrStep
      ? {
        status: verifierDraftPrStep.status,
        reason: verifierDraftPrStep.body?.reason ?? null,
        outcome_stored: dump("missions").find((r) => r.id === m.id)?.draft_pr_outcome ?? null,
        steps_titled: dump("mission_steps").filter((r) => r.mission_id === m.id && r.title === "draft pull request").length,
      }
      : null,
    claim_status: c.status,
    work_status: work.status,
    verdict_step_status: verdictStep.status,
    verdict_step_reason: verdictStep.body?.reason ?? null,
    verify_steps_stored: dump("mission_steps").filter((r) => r.mission_id === m.id && r.kind === "verify").length,
    close_status: closed.status,
    verify: {
      status: v.status,
      passed: v.body.passed ?? null,
      verdict: v.body.verdict ?? null,
      attestation: v.body.attestation ?? null,
      verifier_credential: v.body.verifier_credential ?? null,
      error: v.body.error ?? null,
    },
    verdict_row: row
      ? {
        verdict: row.verdict ?? null, passed: row.passed ?? null, attestation: row.attestation ?? null,
        head_authenticated: row.head_authenticated ?? null,
      }
      : null,
    advance_status: advance.status,
    attestation_read_faults_fired: attestationColumn ? null : closeReadFaults,
    objective: objectiveRow
      ? {
        status: objectiveRow.status ?? null,
        outcome_summary: objectiveRow.outcome_summary ?? null,
        attestation: objectiveRow.outcome_evidence?.attestation ?? null,
        verdict_ids: objectiveRow.outcome_evidence?.verdict_ids ?? null,
      }
      : null,
    twin_folded: Boolean(twin),
    twin_fold_version: twin?.fold_version ?? null,
    twin_entry: twinEntry
      ? { verdict: twinEntry.verdict ?? null, attestation: twinEntry.attestation ?? null }
      : null,
    os_status: os.status,
    memory_loaded: Array.isArray(os.body?.memory),
    memory: memory.map((r) => ({ type: r.type ?? null, title: r.title ?? null, confident: r.confident ?? null })),
    company_state_status: cs.status,
    company_present: Boolean(cs.body?.company),
    card: card
      ? {
        verified: card.verified ?? null,
        verdict_label: card.verdict_label ?? null,
        verified_line: card.verified_line ?? null,
        verdict_state: card.verdict_state ?? null,
      }
      : null,
  };
}

const scenarios = {
  worker_self: await scenario({ verifierBearer: "cli" }),
  distinct: await scenario({ verifierBearer: "verifier" }),
  lease_holder: await scenario({ verifierBearer: "svc" }),
  lease_holder_forged: await scenario({ verifierBearer: "svc", forgeWire: true }),
  verifier_cannot_work: await scenario({ verifierBearer: "verifier", verifierAlsoWorks: true, verifierTriesClose: true }),
  no_column: await scenario({ verifierBearer: "verifier", attestationColumn: false }),
  rotated: await scenario({ verifierBearer: "repaired", rotate: true }),
  hosted: await scenario({ verifierBearer: "hosted" }),
  worker_self_forged: await scenario({ verifierBearer: "cli", forgeWire: true }),
  rotated_forged: await scenario({ verifierBearer: "repaired", rotate: true, forgeWire: true }),
  service_worked: await scenario({ verifierBearer: "svc", verifierAlsoWorks: true }),
  truncated: await scenario({ verifierBearer: "verifier", padWork: 400 }),
  work_after: await scenario({ verifierBearer: "verifier", workAfterVerdict: true }),
  stale_batch: await scenario({ verifierBearer: "verifier", staleBatch: true }),
  verifier_draft_pr: await scenario({ verifierBearer: "verifier", verifierDraftPr: true }),
};
/* Scenarios whose verdict step must be REFUSED. Kept apart from `scenarios`,
 * every one of which is a verdict step the plane accepts and an objective it
 * closes — the harness check over that map asserts exactly that. */
const refusals = {
  read_only_verifier: await scenario({ verifierBearer: "readonly", verifyBearer: "cli" }),
};

console.log(JSON.stringify({ fetchCalls, scenarios, refusals }));
