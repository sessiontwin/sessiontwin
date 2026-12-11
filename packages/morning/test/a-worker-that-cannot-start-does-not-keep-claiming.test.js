/**
 * THE BRAKE — a worker that cannot start any mission must not claim one.
 *
 * MEASURED LIVE ON THIS MACHINE, 2026-08-31/09-01. A harness `LIVE smoke`
 * mission was left EXECUTING in `.stwin/events.jsonl` (2026-08-31 23:43),
 * never archived — EXECUTING is not a `TERMINAL_LEDGER_PHASES` phase.
 * `sessiontwin`'s own worker heartbeat: `{"phase":"start","ok":false,
 * "consecutive_errors":24,"cycles":24}` — 24 cycles, 24 consecutive errors,
 * never once succeeding. Its log:
 *
 *   ◆ Claimed eee0b955 — Advance objective: Ship People Chat on Supabase
 *   ✗ start: repo already holds a different mission ("Advance objective: LIVE
 *     smoke advance cold-start 1788208999273", EXECUTING) — refusing to
 *     report this mission's outcome from another mission's ledger
 *
 * `ensureStartedLocked`'s refusal there is CORRECT and this file never
 * touches it: reporting one mission's outcome from another mission's ledger
 * would be worse than refusing. The defect is that the refusal fired AFTER a
 * REAL objective had already been claimed off the queue — so every cycle
 * burned a different real objective ("Ship People Chat on Supabase" three
 * times, "D1 Cursor worker on no-spaces checkout", "fleet proof on the fixed
 * policy", "HONESTY-GAP PROVE4") for a failure the local filesystem already
 * knew about before the claim was ever made.
 *
 * THE PROPERTY THIS FILE PROVES: `localLedgerOccupant` (lib/run.js) is asked
 * BEFORE `cloudPending`/`cloudClaim` on the "new work" path, so a wedged repo
 * makes NO cloud call at all — not "claims then releases", never touches the
 * queue. The observable is the fake cloud's own request log, not morning's
 * self-report.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";

// Mirrors package.json's `test` script so this file also behaves under a bare
// `node --test` (never used to grade — see the header of crash-matrix.test.js).
process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

function stwinBin() {
  return join(ROOT, "node_modules", "stwin", "bin", "stwin.js");
}

/** A git repo with a contract and a policy — the state `morning watch` starts from. */
function seedRepo(prefix = "morning-brake-") {
  const repo = tempDir(prefix);
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  // `--done-when false` because stwin refuses to write a contract that is
  // already satisfied, and `true` is.
  execFileSync(process.execPath, [stwinBin(), "init", "--done-when", "false"], {
    cwd: repo,
    env: { ...process.env, STWIN_REPO: repo },
    stdio: "ignore",
  });
  return repo;
}

describe("a worker that cannot start any mission must not claim one", () => {
  let home;
  let prevHome;
  let cloud;

  before(async () => {
    prevHome = process.env.HOME;
    home = tempDir("morning-brake-home-");
    process.env.HOME = home;
    cloud = await startFakeCloud();
  });

  after(async () => {
    await cloud.close();
    process.env.HOME = prevHome;
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("THE BRAKE: a repo whose ledger is wedged by a foreign mission claims NOTHING off the queue", async () => {
    const repo = seedRepo();
    const { ensureStarted } = await import(`../lib/run.js?t=brake-1-${Date.now()}`);
    const { saveCloudConfig } = await import(`../lib/cloud.js?t=brake-1-${Date.now()}`);
    const { watchOnce } = await import(`../lib/watch.js?t=brake-1-${Date.now()}`);

    // The harness mission, wedged EXECUTING — the exact shape measured live.
    const wedge = ensureStarted(repo, "LIVE smoke advance cold-start 1788208999273");
    assert.equal(wedge.ok, true, JSON.stringify(wedge));

    saveCloudConfig({ workspace_id: "ws-brake", api_base: cloud.apiBase, token: cloud.token });
    // A REAL objective sitting in the queue — the thing the brake must leave alone.
    cloud.addMission({ id: "m-real-objective", goal: "Ship People Chat on Supabase" });

    const out = await watchOnce({ repo, demo: true, cloud: true });

    assert.equal(out.ok, false);
    assert.equal(out.phase, "start", JSON.stringify(out));
    assert.match(String(out.error || ""), /refusing to claim new work/);
    assert.match(String(out.error || ""), /LIVE smoke advance cold-start/);
    assert.ok(out.blocked?.do, "a refusal must name the way out — rule 7");

    // THE OBSERVABLE: the queue was never even asked. Not "claimed then
    // released" (which is what the live defect did) — never touched at all.
    assert.equal(
      cloud.log.filter((c) => c.action === "pending").length, 0,
      "the queue must never be polled while the local ledger is occupied",
    );
    assert.equal(
      cloud.log.filter((c) => c.action === "claim").length, 0,
      "no claim call may be made — that is the burn this brake exists to stop",
    );
    assert.equal(cloud.mission("m-real-objective").lease_holder, null, "the real objective is untouched");
    assert.equal(cloud.mission("m-real-objective").status, "running", "still queued, never consumed");
  });

  it("running the brake twice does not archive or rewrite the wedged ledger a second time", async () => {
    // Constraint from the mission brief: a library may sweep TERMINAL ledgers
    // (the same behaviour `ensureStartedLocked` already had), but it must
    // never clear or rewrite an EXECUTING one — that is an operator action.
    const repo = seedRepo("morning-brake-idempotent-");
    const { ensureStarted } = await import(`../lib/run.js?t=brake-2-${Date.now()}`);
    const { readLocalEvents } = await import(`../lib/ledger.js?t=brake-2-${Date.now()}`);
    const { saveCloudConfig } = await import(`../lib/cloud.js?t=brake-2-${Date.now()}`);
    const { watchOnce } = await import(`../lib/watch.js?t=brake-2-${Date.now()}`);

    const wedge = ensureStarted(repo, "a wedge nobody archived");
    assert.equal(wedge.ok, true);
    saveCloudConfig({ workspace_id: "ws-brake-idem", api_base: cloud.apiBase, token: cloud.token });
    cloud.addMission({ id: "m-idem", goal: "must stay queued" });

    const before = readLocalEvents(repo).filter((e) => e?.type === "MissionCreated").length;
    assert.equal(before, 1);

    await watchOnce({ repo, demo: true, cloud: true });
    await watchOnce({ repo, demo: true, cloud: true });

    const after = readLocalEvents(repo).filter((e) => e?.type === "MissionCreated").length;
    assert.equal(after, 1, "the wedged mission is left exactly where it is — this brake never clears it");
  });

  it("CONTROL: a free repo (no wedge) still polls the queue — the brake does not fire on healthy ground", async () => {
    // Rule 4: if the brake fires unconditionally, it is pinning a constant.
    const repo = seedRepo("morning-brake-free-");
    const { saveCloudConfig } = await import(`../lib/cloud.js?t=brake-3-${Date.now()}`);
    const { watchOnce } = await import(`../lib/watch.js?t=brake-3-${Date.now()}`);

    saveCloudConfig({ workspace_id: "ws-brake-free", api_base: cloud.apiBase, token: cloud.token });
    cloud.addMission({ id: "m-claimable", goal: "a mission a free repo may claim", executor: "cli://script" });

    const out = await watchOnce({ repo, demo: true, cloud: true });

    assert.notEqual(out.phase, "start", `the brake must not fire on a free repo: ${JSON.stringify(out)}`);
    assert.equal(
      cloud.log.filter((c) => c.action === "pending").length >= 1, true,
      "a free repo must still poll the queue",
    );
  });
});
