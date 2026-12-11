/**
 * G-4, the mirror direction. `resolveClaimedDoneWhen`/`done-when.ts`'s gate
 * closes NETWORK → MACHINE: a string that arrived over the wire never becomes
 * a command this machine runs. This file closes MACHINE → CLOUD, which is a
 * different edge with the same shape.
 *
 * `morning run --repo <path> --goal "…" --done-when "<bespoke shell
 * predicate>"` is an operator typing at THIS machine's own terminal —
 * provenance "local", never gated by `resolveClaimedDoneWhen` (that function
 * only runs when `provenance !== "local"`, `lib/run.js:1441`). The bespoke
 * predicate is exactly as authorised as it always was, and `ensureInit`
 * writes it into `contract.json` verbatim, unfiltered — that must not change.
 *
 * What DID have to change: `runMission`'s `cloudStart` call (`lib/run.js`,
 * the `else` branch under `wantCloud` — reached only for a fresh, non-claimed
 * local mission) used to forward `effectiveDoneWhen` raw. The cloud's own
 * gate (`sessiontwin/supabase/functions/_shared/done-when.ts`'s
 * `resolveDoneWhen`) accepts ONLY its closed vocabulary and 400s everything
 * else — its own refusal text names the fix: "omit done_when and let the
 * machine run its own local (operator-authorised) predicate". Before this
 * change, a bespoke local predicate made `cloudStart` fail, `missionId`
 * stayed null, and `if (missionId)` (`lib/run.js:~1846`) skipped
 * sync/close/verify entirely — a real, locally-completed mission left NO
 * mission row and NO verdict row on the hosted plane.
 *
 * THE MECHANISM UNDER TEST, END TO END: `runMission` really reaches
 * `cloudStart` (via a real `ensureInit`/`ensureStarted` on a real git
 * fixture, not a stub), the fake cloud's `start` handler captures the exact
 * wire body, and the run is stopped immediately afterward with a pre-aborted
 * `AbortSignal` — `stwinAsync` (`lib/stwin.js:56-59`) checks `signal.aborted`
 * BEFORE spawning anything, so no real participant (Claude Code CLI or
 * otherwise) is ever launched. `cloudStart`'s POST has already completed by
 * the time that check runs, so the abort changes nothing this file asserts.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { runMission } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
let prevHome;

before(async () => {
  applyParticipantEnv();
  cloud = await startFakeCloud();
});

after(async () => {
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

/** Run a fresh, non-claimed local mission far enough to hit `cloudStart`,
 * then stop before any participant is spawned. Returns the fake cloud's
 * captured `start` bodies (there should be exactly one) and the contract. */
async function runLocalMissionAndCaptureStart({ name, doneWhen }) {
  const machine = newFixtureMachine(name);
  prevHome = process.env.HOME;
  process.env.HOME = machine.home;
  saveCloudConfig({ workspace_id: `ws-${name}`, api_base: cloud.apiBase, token: cloud.token });

  const starts = [];
  cloud.onAction("start", (body) => { starts.push(body); return null; }); // fall through to real handling

  const ac = new AbortController();
  ac.abort(); // stwinAsync sees signal.aborted and never spawns — see file header

  const out = await runMission({
    repo: machine.repo,
    goal: `prove the done_when relay for ${name}`,
    doneWhen,
    demo: false,
    cloud: true,
    executorUri: "cli://claude-code",
    signal: ac.signal,
  });

  process.env.HOME = prevHome;

  return {
    out,
    starts,
    contract: JSON.parse(readFileSync(join(machine.repo, "contract.json"), "utf8")),
  };
}

describe("a bespoke local done_when is authorised locally and never relayed to the cloud", () => {
  it("start body carries done_when:null; contract.json's own outcome still carries the bespoke command", { timeout: 60_000 }, async () => {
    const bespoke = "test -f src/math.py";
    const { out, starts, contract } = await runLocalMissionAndCaptureStart({
      name: "bespoke-predicate",
      doneWhen: bespoke,
    });

    // Harness check first (rule 5): the run must really have reached the
    // abort point AFTER cloudStart, not failed earlier at done-when or init —
    // either of those would also produce zero `start` calls and give this
    // test's real assertion below a false pass.
    assert.equal(out.phase, "abort", `must reach the post-cloudStart abort point, not fail earlier: ${out.error}`);

    assert.equal(starts.length, 1, `expected exactly one cloudStart call, got ${starts.length}`);
    assert.equal(starts[0].done_when, null,
      "a bespoke local predicate must never be relayed to the cloud's closed vocabulary gate");
    assert.equal(starts[0].goal, "prove the done_when relay for bespoke-predicate");

    const outcome = (contract.outcomes || []).find((o) => o.id === "done-when");
    assert.ok(outcome, "contract.json must still carry a done-when outcome");
    assert.equal(outcome.run, bespoke,
      "the LOCAL contract is unfiltered — the operator's own predicate is exactly as authorised as before");
  });

  it("a vocabulary spelling (\"npm test\") still reaches the wire exactly as before", { timeout: 60_000 }, async () => {
    const { out, starts, contract } = await runLocalMissionAndCaptureStart({
      name: "vocabulary-spelling",
      doneWhen: "npm test",
    });

    assert.equal(out.phase, "abort", `must reach the post-cloudStart abort point, not fail earlier: ${out.error}`);
    assert.equal(starts.length, 1, `expected exactly one cloudStart call, got ${starts.length}`);
    assert.equal(starts[0].done_when, "npm test",
      "a vocabulary spelling the cloud already accepts must keep reaching the wire unchanged");

    const outcome = (contract.outcomes || []).find((o) => o.id === "done-when");
    assert.ok(outcome);
    assert.equal(outcome.run, "npm test");
  });
});
