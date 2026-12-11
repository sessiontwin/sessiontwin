/**
 * THE DRAFT PR OUTCOME REACHES THE PLANE — driven through the REAL
 * `workspace/index.ts` and `report/index.ts` handlers, `Deno.serve`
 * intercepted exactly as `draft-pr-opt-in-probe.mjs` does.
 *
 * `missions.draft_pr_outcome` (20261007150000) is what the worker reported
 * happened to the draft pull request the user asked for. It arrives as ONE step
 * marked `stwin_type: "DraftPrOutcome"` on the `steps` path. This probe asks:
 *
 *   store     — the three shapes are stored on the row and the step is a note;
 *   malformed — every shape the page must never render (http, another host,
 *               an issues link, a query, a sentence for a reason, an extra
 *               key, two outcomes in a batch) is a 400 and writes nothing;
 *   notAsked  — a mission the user did not ask on: 409, nothing written;
 *   tenancy   — company B's CLI token, a wrong claim token, no claim token,
 *               A's owner's browser session, and a closed mission all write
 *               nothing;
 *   detail    — A's owner (and A's member) read it back on mission_detail;
 *               B reads nothing; an unasked row says nothing whatever the
 *               column holds.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed. A throw is a harness failure (exit 1), which the calling
 * test reads as a failure, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/draft-pr-outcome-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedMission, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { digestClaimToken } from "../../../supabase/functions/_shared/claim.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`draft-pr-outcome-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=draft-pr-outcome-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const realError = console.error;
const realLog = console.log;
const quiet = async (fn) => {
  console.error = () => {};
  console.log = () => {};
  try { return await fn(); } finally { console.error = realError; console.log = realLog; }
};

const call = (fn, body, bearer) => quiet(async () => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: parsed, text };
});

/* ── two companies, one non-owner member ──────────────────────────────────── */

resetSupabaseFake();
const OWNER_A = "founder-a@example.com";
const MEMBER_A = "teammate-a@example.com";
const OWNER_B = "founder-b@example.com";
const CLI_A = "stwin_draft_pr_outcome_probe_a_0001";
const CLI_B = "stwin_draft_pr_outcome_probe_b_0001";

const wsA = seedWorkspace({
  owner_email: OWNER_A, member_emails: [OWNER_A, MEMBER_A], plan: "founder", cli_token_hash: await hashCliToken(CLI_A),
});
const wsB = seedWorkspace({
  owner_email: OWNER_B, member_emails: [OWNER_B], plan: "founder", cli_token_hash: await hashCliToken(CLI_B),
});
seedRepository(wsA.id, "acme/app");
seedRepository(wsB.id, "bravo/app");

const missionRow = (id) => dump("missions").find((m) => m.id === id) || null;
const stepsOf = (id) => dump("mission_steps").filter((s) => s.mission_id === id);
const outcomeOf = (id) => {
  const row = missionRow(id);
  return row && Object.prototype.hasOwnProperty.call(row, "draft_pr_outcome") ? row.draft_pr_outcome : "(absent)";
};

/** Queue one mission in A (asked or not) and claim it with A's CLI token. */
async function claimedMission(asked, goal) {
  const started = await call("workspace", {
    action: "start_machine_mission", workspace_id: wsA.id, goal, repo: "acme/app", ...(asked ? { draft_pr: true } : {}),
  }, OWNER_A);
  if (started.status !== 200) throw new Error(`HARNESS: start failed ${started.status} ${started.text}`);
  const id = started.body.mission_id;
  const claimed = await call("report", {
    action: "claim", mission_id: id, machine_id: "mac-outcome", repo: "acme/app", tools: ["cli://claude-code"],
  }, CLI_A);
  if (claimed.status !== 200 || !claimed.body?.claim_token) throw new Error(`HARNESS: claim failed ${claimed.status} ${claimed.text}`);
  return { id, token: claimed.body.claim_token, draft_pr: claimed.body.draft_pr };
}

const outcomeStep = (outcome, over = {}) => ({
  kind: "note",
  title: "draft pull request outcome",
  detail: "",
  payload: { stwin_type: "DraftPrOutcome", draft_pr_outcome: outcome },
  ...over,
});
const steps = (bearer, missionId, token, items) => call("report", {
  action: "steps", mission_id: missionId, ...(token ? { claim_token: token } : {}), steps: items,
}, bearer);

const PR_URL = "https://github.com/acme/app/pull/42";
const out = {};

/* ── store: the three shapes land on the row ─────────────────────────────── */

{
  const opened = await claimedMission(true, "opened with an address");
  const openedNoUrl = await claimedMission(true, "opened, no address");
  const refused = await claimedMission(true, "refused, no remote");
  const prFailed = await claimedMission(true, "pr create failed");
  const asVerify = await claimedMission(true, "sent as kind verify");

  const r1 = await steps(CLI_A, opened.id, opened.token, [outcomeStep({ opened: true, url: PR_URL })]);
  const r2 = await steps(CLI_A, openedNoUrl.id, openedNoUrl.token, [outcomeStep({ opened: true, url: null })]);
  const r3 = await steps(CLI_A, refused.id, refused.token, [outcomeStep({ opened: false, reason: "no_remote" })]);
  const r4 = await steps(CLI_A, prFailed.id, prFailed.token, [outcomeStep({ opened: false, reason: "pr_create_failed" })]);
  const r5 = await steps(CLI_A, asVerify.id, asVerify.token, [outcomeStep({ opened: false, reason: "gh_not_authenticated" }, { kind: "verify" })]);
  const shape = (r, m) => ({
    status: r.status,
    recorded: r.body?.draft_pr_outcome_recorded ?? null,
    written: Array.isArray(r.body?.written) ? r.body.written.length : null,
    stored: outcomeOf(m.id),
    stepKinds: stepsOf(m.id).map((s) => s.kind),
    claimSaidAsked: m.draft_pr,
    text: r.text.slice(0, 300),
  });
  out.store = {
    opened: shape(r1, opened),
    openedNoUrl: shape(r2, openedNoUrl),
    refused: shape(r3, refused),
    prFailed: shape(r4, prFailed),
    asVerify: shape(r5, asVerify),
  };
  out.ids = { opened: opened.id, refused: refused.id };
}

/* ── malformed: refused, and nothing written ─────────────────────────────── */

{
  const m = await claimedMission(true, "malformed outcomes");
  const MALFORMED = {
    "http, not https": { opened: true, url: "http://github.com/acme/app/pull/1" },
    "a look-alike host": { opened: true, url: "https://github.com.evil.example/acme/app/pull/1" },
    "github.com in the path of another host": { opened: true, url: "https://evil.example/github.com/acme/app/pull/1" },
    "an issues link": { opened: true, url: "https://github.com/acme/app/issues/1" },
    "a query string": { opened: true, url: "https://github.com/acme/app/pull/1?x=1" },
    "a fragment": { opened: true, url: "https://github.com/acme/app/pull/1#x" },
    "a trailing slash": { opened: true, url: "https://github.com/acme/app/pull/1/" },
    "pull 0": { opened: true, url: "https://github.com/acme/app/pull/0" },
    "javascript:": { opened: true, url: "javascript:alert(1)" },
    "a leading space": { opened: true, url: ` ${PR_URL}` },
    "a trailing newline": { opened: true, url: `${PR_URL}\n` },
    "a number for url": { opened: true, url: 42 },
    "opened true with no url key": { opened: true },
    "opened true with a reason": { opened: true, url: PR_URL, reason: "no_remote" },
    "opened as the string true": { opened: "true", url: PR_URL },
    "a sentence for a reason": { opened: false, reason: "the push failed" },
    "an unknown reason word": { opened: false, reason: "network_down" },
    "opened false with a url": { opened: false, reason: "push_failed", url: PR_URL },
    "null": null,
    "an array": [true, PR_URL],
    "a string": PR_URL,
  };
  const malformed = {};
  for (const [label, value] of Object.entries(MALFORMED)) {
    const stepsBefore = stepsOf(m.id).length;
    const r = await steps(CLI_A, m.id, m.token, [{ kind: "note", title: "an ordinary step" }, outcomeStep(value)]);
    malformed[label] = {
      status: r.status,
      reason: r.body?.reason ?? null,
      stored: outcomeOf(m.id),
      stepsAdded: stepsOf(m.id).length - stepsBefore,
    };
  }
  {
    const stepsBefore = stepsOf(m.id).length;
    const r = await steps(CLI_A, m.id, m.token, [
      outcomeStep({ opened: true, url: PR_URL }),
      outcomeStep({ opened: false, reason: "no_remote" }),
    ]);
    malformed["two outcomes in one batch"] = {
      status: r.status, reason: r.body?.reason ?? null, stored: outcomeOf(m.id), stepsAdded: stepsOf(m.id).length - stepsBefore,
    };
  }
  /* CONTROL: the same mission, the same token, a well-formed outcome — so the
   * refusals above are about the shape, not a broken lease. */
  const control = await steps(CLI_A, m.id, m.token, [outcomeStep({ opened: false, reason: "push_failed" })]);
  out.malformed = { cases: malformed, control: { status: control.status, stored: outcomeOf(m.id) } };
}

/* ── notAsked: a mission the user did not ask on ──────────────────────────────── */

{
  const m = await claimedMission(false, "nobody asked for a pull request");
  const stepsBefore = stepsOf(m.id).length;
  const r = await steps(CLI_A, m.id, m.token, [outcomeStep({ opened: true, url: PR_URL })]);
  const stepsAfterRefusal = stepsOf(m.id).length - stepsBefore;
  /* CONTROL: an ordinary step on the same mission is still written. */
  const ordinary = await steps(CLI_A, m.id, m.token, [{ kind: "note", title: "ordinary" }]);
  out.notAsked = {
    status: r.status, reason: r.body?.reason ?? null, stored: outcomeOf(m.id),
    stepsAfterRefusal,
    ordinaryStatus: ordinary.status, claimSaidAsked: m.draft_pr, id: m.id,
  };
}

/* ── tenancy: nobody but this mission's worker writes it ─────────────────── */

{
  const m = await claimedMission(true, "tenancy");
  const good = { opened: true, url: PR_URL };
  const bCli = await steps(CLI_B, m.id, m.token, [outcomeStep(good)]);
  const wrongToken = await steps(CLI_A, m.id, "not-the-claim-token-0000000000000000", [outcomeStep(good)]);
  const noToken = await steps(CLI_A, m.id, null, [outcomeStep(good)]);
  const ownerJwt = await steps(OWNER_A, m.id, m.token, [outcomeStep(good)]);
  const afterAll = { stored: outcomeOf(m.id), steps: stepsOf(m.id).length };

  /* `dump` hands back copies, so rows in a state the handlers cannot reach
   * in a test's lifetime are SEEDED: a closed mission that asked, and a
   * locally started one (kind null — `report` start) that asked. The second
   * is not machine_queue, so the steps handler's own lease gate does not
   * cover it: only the outcome's token check stands between it and a write. */
  const CLOSED_TOKEN = "claim-token-of-a-closed-mission-0001";
  const closed = seedMission(wsA.id, {
    repo: "acme/app", status: "completed", draft_pr: true, lease_holder: null,
  });
  const onClosed = await steps(CLI_A, closed.id, CLOSED_TOKEN, [outcomeStep(good)]);

  const LOCAL_TOKEN = "claim-token-of-a-local-start-0001";
  const local = seedMission(wsA.id, {
    repo: "acme/app", kind: null, draft_pr: true, lease_holder: await digestClaimToken(LOCAL_TOKEN),
  });
  const localNoToken = await steps(CLI_A, local.id, null, [outcomeStep(good)]);
  const localWrongToken = await steps(CLI_A, local.id, "not-the-local-token-000000000000", [outcomeStep(good)]);
  const localAfterRefusals = { stored: outcomeOf(local.id), steps: stepsOf(local.id).length };
  const localRight = await steps(CLI_A, local.id, LOCAL_TOKEN, [outcomeStep({ opened: false, reason: "gh_missing" })]);

  out.tenancy = {
    bCli: { status: bCli.status, text: bCli.text.slice(0, 200) },
    wrongToken: { status: wrongToken.status, text: wrongToken.text.slice(0, 200) },
    noToken: { status: noToken.status, text: noToken.text.slice(0, 200) },
    ownerJwt: { status: ownerJwt.status, text: ownerJwt.text.slice(0, 200) },
    afterAll,
    onClosed: { status: onClosed.status, stored: outcomeOf(closed.id), steps: stepsOf(closed.id).length },
    local: {
      noToken: { status: localNoToken.status, text: localNoToken.text.slice(0, 200) },
      wrongToken: { status: localWrongToken.status, text: localWrongToken.text.slice(0, 200) },
      afterRefusals: localAfterRefusals,
      right: { status: localRight.status, stored: outcomeOf(local.id) },
    },
  };
}

/* ── detail: read within the workspace, and nowhere else ─────────────────── */

{
  const id = out.ids.opened;
  const detail = (bearer, workspaceId, missionId) => call("workspace", { action: "mission_detail", workspace_id: workspaceId, mission_id: missionId }, bearer);
  const own = await detail(OWNER_A, wsA.id, id);
  const member = await detail(MEMBER_A, wsA.id, id);
  const refusedOwn = await detail(OWNER_A, wsA.id, out.ids.refused);
  const bAtA = await detail(OWNER_B, wsA.id, id);
  const bOwnWs = await detail(OWNER_B, wsB.id, id);
  const bCli = await detail(CLI_B, wsB.id, id);
  /* A stray value on a row that did not ask (the CHECK forbids it; the fake
   * has no CHECK) — the read must still say nothing. */
  const stray = seedMission(wsA.id, {
    repo: "acme/app", status: "completed", draft_pr: false, draft_pr_outcome: { opened: true, url: PR_URL },
  });
  const unasked = await detail(OWNER_A, wsA.id, stray.id);
  const pick = (r) => ({
    status: r.status,
    draft_pr: r.body?.draft_pr,
    draft_pr_outcome: r.body?.draft_pr_outcome,
    leaksUrl: r.text.includes("github.com/acme/app/pull"),
  });
  out.detail = {
    own: pick(own), member: pick(member), refusedOwn: pick(refusedOwn),
    bAtA: pick(bAtA), bOwnWs: pick(bOwnWs), bCli: pick(bCli), unasked: pick(unasked),
  };
}

out.fetchCalls = fetchCalls;
console.log(JSON.stringify(out));
