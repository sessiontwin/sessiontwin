/**
 * A COMPANY WITH NO MACHINE LINKED IS NOT TOLD IT HAS ONE.
 *
 * A stranger signs up, registers a repository, and types an instruction
 * before the user has connected their Mac. `founder_instruct` answered
 * "Instruction queued on the linked machine." and `start_machine_mission`
 * "Keep the linked Execution Worker running" — about a machine that does not
 * exist (§38). `claim_mission_first` answers only a workspace CLI token, and
 * an unlinked company has none.
 *
 * WHAT THIS FILE ASSERTS: the success copy names "the linked machine" only
 * when one is linked — the same `cli_linked` answer `hire_agent` reads before
 * queuing first work — and otherwise says no machine is linked and how to
 * connect one. That is ALL it asserts. It does not assert anything about runs.
 *
 * WHAT IS STILL TRUE, AND NOT GUARDED HERE: an unlinked company that presses
 * any of the three doors is answered 200, a run is reserved and a mission is
 * queued that nothing can claim — its free runs are spent. The CONTROL arm
 * below counts three runs for three doors on a LINKED company; the unlinked
 * arm's runs are deliberately not pinned either way.
 *
 * Why the refusal (409 machine_not_connected before the policy gate and the
 * run reserve) is not landed: planted into the real handler one door at a
 * time on 2026-10-08, each door's refusal turns an existing suite red that
 * this lane may not edit —
 *   · start_machine_mission: the-money-path-walks-from-an-invite-to-a-paid-
 *     fourth-run ("runs one to three are queued", the 402 on the fourth),
 *     a-founder-can-stop-a-mission-without-a-service-role-write,
 *     an-archived-machine-is-not-offered-work, a-retired-employee-takes-no-work;
 *   · founder_instruct: a-retired-employee-takes-no-work ("founder_instruct:
 *     an active employee still gets the work");
 *   · start_repo_scan: scan-now-scans-the-repository-it-names (the same-day
 *     dedupe and the rescan-after-close arms).
 * Every one of those seeds a company with no cli_token_hash and expects its
 * work to be queued. Whether an unlinked company may spend runs is a product
 * decision, recorded for the founder rather than settled by editing graders.
 *
 * Measured on the REAL handler under Deno with `Deno.serve` intercepted,
 * against `test/harness/supabase-plane/supabase-fake.js`, on the rows it
 * wrote. `denoAvailable: false` means nothing ran: NOT_MEASURED.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const kit = await import(BASE + "test/harness/supabase-plane/workspace-probe-kit.mjs");
const { resetSupabaseFake, seedWorkspace, seedRepository, seedTenantRow, dump } = fake;
const handler = await kit.loadWorkspaceHandler("unlinked-not-told-linked");
const call = kit.workspaceCaller(handler);
const OWNER = "stranger@example.com";
const REPO = "acme/web";

const DOORS = [
  { action: "founder_instruct", instruction: "Fix the signup button", repo: REPO },
  { action: "start_machine_mission", goal: "Fix the signup button", repo: REPO },
  { action: "start_repo_scan", repo: REPO },
];

async function scenario(linked) {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_used: 0, runs_limit: 3,
    ...(linked ? { cli_token_hash: "x".repeat(64) } : {}),
  });
  seedRepository(ws.id, REPO);
  if (linked) {
    seedTenantRow("environments", ws.id, {
      label: "mac", tools: ["claude-code"], archived_at: null,
      last_seen_at: new Date().toISOString(), machine_fingerprint: "mac.local:" + REPO,
    });
  }
  const answers = [];
  for (const door of DOORS) {
    const res = await call(door, OWNER);
    answers.push({
      action: door.action, status: res.status, reason: res.body.reason || null,
      answer: res.body.answer || null, next: res.body.next || null,
    });
  }
  return {
    answers,
    runsUsed: Number((dump("workspaces")[0] || {}).runs_used || 0),
    missions: dump("missions").length,
  };
}

const R = { unlinked: await scenario(false), linked: await scenario(true) };
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "unlinked-not-told-linked-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
  });
  it("both companies answered all three doors", () => {
    assert.equal(R?.unlinked?.answers?.length, 3);
    assert.equal(R?.linked?.answers?.length, 3);
  });
});

describe("a company with no machine linked is not told its work is on one", () => {
  it("founder_instruct does not say 'the linked machine'", () => {
    const a = R.unlinked.answers[0];
    assert.equal(a.status, 200, JSON.stringify(a));
    assert.doesNotMatch(
      String(a.answer || "") + " " + String(a.next || ""), /linked machine/i,
      "the user was told their instruction was queued on a machine that does not exist: " + JSON.stringify(a),
    );
  });

  it("and says no machine is linked, with the remedy", () => {
    const a = R.unlinked.answers[0];
    assert.match(String(a.answer || ""), /No machine is linked yet/, JSON.stringify(a));
    assert.match(String(a.next || ""), /^Connect this machine/, JSON.stringify(a));
  });

  it("start_machine_mission does not tell them to keep a linked worker running", () => {
    const a = R.unlinked.answers[1];
    assert.equal(a.status, 200, JSON.stringify(a));
    assert.doesNotMatch(String(a.next || ""), /linked (Execution Worker|machine)/i, JSON.stringify(a));
    assert.match(String(a.next || ""), /^Connect this machine/, JSON.stringify(a));
  });

  it.todo(
    "NOT GUARDED: an unlinked company still spends a run per door. The 409 "
    + "machine_not_connected refusal contradicts the money-path walk and four other "
    + "existing suites (see the header); a founder decision, not this lane's edit",
  );
});

describe("CONTROL — a linked, online company", () => {
  it("founder_instruct is told where it runs", () => {
    const a = R.linked.answers[0];
    assert.equal(a.status, 200, JSON.stringify(a));
    assert.match(String(a.answer || ""), /on the linked machine/, JSON.stringify(a));
  });
  it("start_machine_mission keeps its linked-worker next step", () => {
    assert.match(String(R.linked.answers[1].next || ""), /linked Execution Worker/);
  });
  it("all three doors enqueue: three runs, three missions", () => {
    for (const a of R.linked.answers) assert.equal(a.status, 200, JSON.stringify(a));
    assert.equal(R.linked.runsUsed, 3, JSON.stringify(R.linked));
    assert.equal(R.linked.missions, 3);
  });
});
