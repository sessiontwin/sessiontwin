/**
 * A STEP TITLE NAMES THE WORK, NOT THE MECHANISM.
 *
 * Measured 2026-09-17 (product-bar audit §3) on the real proof-run
 * ledger: every effect step the founder saw in Mission Control read
 * "Proposed: effect" / "Resolved: effect" / "Effect authorized by policy/hooks",
 * ×N, followed by "Participant died | exit 0". `lib/ledger.js` built those
 * titles from `data.tool || data.name`, which `EffectProposed` and
 * `EffectResolved` have never carried. The file name and the command were in
 * `kind` / `target` the whole time.
 *
 * The fixture is the proof-run ledger itself, byte for byte
 * (`docs/proof-run-2026-09-04/ledger.jsonl`, 41 hash-chained events from a
 * governed run that closed PASS on the hosted plane) — not a synthetic ledger
 * shaped the way this test would like events to look. Rule 4: the value that
 * differs between the healthy and broken runs is the title string, and it is
 * asserted against paths and commands that are actually in the ledger.
 *
 * MUTATION (each on its own, full suite, restore): change `effectLabel` back to
 * `data.tool || data.name || "effect"` → the proof-run block goes red on the
 * first EffectProposed. Remove `indexProposals` from `eventsToSteps` → the
 * "resolution names the work" block goes red. Drop `redactSecrets` from
 * `commandTitle` → the redaction block goes red. Print `0 tokens` for an
 * unmeasured launch → the launch block goes red.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  mapEventToStep,
  eventsToSteps,
  indexProposals,
  redactSecrets,
  commandTitle,
  effectTargetLabel,
} from "../lib/ledger.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROOF_RUN = join(HERE, "fixtures", "proof-run-2026-09-04-ledger.jsonl");

function proofRunEvents() {
  const events = readFileSync(PROOF_RUN, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(events.length, 41, "the fixture is the 41-event proof-run ledger, verbatim");
  return events;
}

const EFFECT_TYPES = new Set(["EffectProposed", "EffectResolved", "EffectAuthorized"]);
/** The bare mechanism word, as a word. `effect_id` in a payload is not a title. */
const BARE_EFFECT = /\beffect\b/i;

describe("the real proof-run ledger, rendered as steps", () => {
  /* Computed in before(), never in the describe body: on Node 22 a throw there
   * prints `not ok` and still counts `# fail 0`, exit 0 — a drifted fixture or
   * an eventsToSteps that throws on the real ledger would skip every assertion
   * below and stay green. A throwing hook fails each test in this block. */
  let events;
  let steps;
  before(() => {
    events = proofRunEvents();
    steps = eventsToSteps(events);
  });
  const byType = (t) => steps.filter((s) => s.local_event === t);

  it("every effect step names a path or a command from the ledger — never the bare word \"effect\"", () => {
    const effectSteps = steps.filter((s) => EFFECT_TYPES.has(s.local_event));
    assert.equal(effectSteps.length, 12, "4 proposed + 4 authorized + 4 resolved in this ledger");
    for (const s of effectSteps) {
      assert.doesNotMatch(s.title, BARE_EFFECT, `${s.local_event}: ${s.title}`);
      assert.doesNotMatch(s.title, /^(Proposed|Resolved): /, `the mechanism prefix is gone: ${s.title}`);
      assert.ok(
        /bin\/check-secrets\.js|node --test test\//.test(s.title),
        `${s.local_event} must name the file or the command it is about: ${s.title}`,
      );
    }
  });

  it("a proposal reads `kind target`: the file for a write, the command for a run", () => {
    const [write, test, stage, commit] = byType("EffectProposed").map((s) => s.title);
    assert.equal(write, "file.write bin/check-secrets.js");
    assert.equal(test, "test.run node --test test/a-citation-that-points-at-the-wrong-line-is-not-a-citation.test.js");
    assert.equal(stage, "vcs.commit git add bin/check-secrets.js");
    assert.match(commit, /^vcs\.commit git commit -m /);
    // The commit message is a heredoc in the command. The COMMAND half of the
    // title is one line of at most 120 characters ending in an ellipsis; the
    // message the model wrote is not carried past that.
    const commandHalf = commit.slice("vcs.commit ".length);
    assert.equal(commandHalf.length, 120, `command capped at 120 incl. ellipsis: ${commandHalf.length}`);
    assert.ok(commandHalf.endsWith("…"));
    assert.doesNotMatch(commit, /\n/);
    assert.doesNotMatch(commit, /Co-Authored-By/, "the tail of the commit message is not in the title");
  });

  it("a resolution in the same ledger is titled by the work it resolved, plus the runtime's outcome", () => {
    const titles = byType("EffectResolved").map((s) => s.title);
    assert.equal(titles[0], "file.write bin/check-secrets.js → COMMITTED");
    assert.equal(titles[2], "vcs.commit git add bin/check-secrets.js → COMMITTED");
    for (const t of titles) assert.match(t, / → COMMITTED$/);
    // The evidence the runtime wrote is the detail, not a JSON dump.
    const details = byType("EffectResolved").map((s) => s.detail);
    assert.equal(details[0], "bin/check-secrets.js exists");
    assert.equal(details[2], "staged bin/check-secrets.js");
  });

  it("a resolution seen ALONE (the push cursor maps one event at a time) still names the work", () => {
    // `pushCloudDelta` calls `mapEventToStep(events[end])` with no context.
    const resolved = events.filter((e) => e.type === "EffectResolved");
    const alone = resolved.map((e) => mapEventToStep(e).title);
    assert.equal(alone[0], "COMMITTED: bin/check-secrets.js exists");
    // The runtime's own evidence for a PURE effect is "pure effect — nothing
    // was changed …" — its word, about a test run, and it is carried as is.
    assert.equal(alone[1], "COMMITTED: pure effect — nothing was changed, so nothing is unresolved");
    assert.equal(alone[2], "COMMITTED: staged bin/check-secrets.js");
    assert.match(alone[3], /^COMMITTED: commit 18966f6 — HEAD moved from 14737bc/);
    for (const t of alone) assert.doesNotMatch(t, /^(Proposed|Resolved): effect$/, t);
  });

  it("an authorization names what was authorized and under which rule", () => {
    const titles = byType("EffectAuthorized").map((s) => s.title);
    assert.equal(titles[0], "Authorized file.write bin/check-secrets.js · rule routine-development");
    assert.equal(titles[1], "Authorized test.run node --test test/a-citation-that-points-at-the-wrong-line-is-not-a-citation.test.js · rule contract-commands");
    for (const s of byType("EffectAuthorized")) assert.equal(s.kind, "approval", "kind is unchanged");
  });

  it("the effect detail is the runtime's two words, not the 2000-char payload", () => {
    for (const s of byType("EffectProposed")) {
      assert.doesNotMatch(s.detail, /idempotencyKey|"id":/, `payload dumped into detail: ${s.detail}`);
      assert.match(s.detail, /^(REVERSIBLE|PURE|IRREVERSIBLE)/);
    }
  });

  it("the launch result carries model and tokens because THIS launch measured them", () => {
    const [launch] = byType("ParticipantLaunchResult");
    assert.ok(launch, "ParticipantLaunchResult must not fall through to the unknown-type JSON dump");
    assert.equal(launch.title, "claude-code launch 1 · exit 0 · claude-sonnet-4-6 · 24754 tokens (23173 in, 1581 out)");
    assert.deepEqual(launch.payload.tokens, { input: 23173, output: 1581 });
    assert.equal(launch.payload.model, "claude-sonnet-4-6");
    // What is NOT carried: a path into the operator's home, the session id.
    const flat = JSON.stringify(launch);
    assert.doesNotMatch(flat, /transcripts\//);
    assert.doesNotMatch(flat, /a5cc8c18-4b6d-4a4f-a9a2-4d6272ef4b47/);
    assert.doesNotMatch(flat, /\/Users\//);
  });

  it("a clean exit is the participant FINISHING, not dying", () => {
    const [died] = byType("ParticipantDied");
    assert.equal(died.title, "Participant finished · exit 0");
    assert.equal(died.kind, "note");
    assert.equal(died.payload.stwin_type, "ParticipantDied", "the event type is still on the payload");
  });

  it("the verdict title is the verdict word the ledger has always written; the graded count is the detail", () => {
    const [verdict] = byType("VerificationVerdict");
    // Pinned byte for byte by a-verdict-word-not-a-boolean-decides-the-status:
    // the cloud reads this title as the verdict, and a ledger row is permanent.
    assert.equal(verdict.title, "Local verification passed");
    assert.equal(verdict.detail, "2/2 predicates");
    assert.equal(verdict.kind, "verify");
    assert.equal(verdict.payload.verdict, "PASS");
    assert.equal(verdict.payload.results.length, 2);
  });

  it("indexProposals reads every proposal in the ledger by id", () => {
    const idx = indexProposals(events);
    assert.equal(idx.size, 4);
    assert.deepEqual(idx.get("ef_642d31df"), { kind: "file.write", target: { path: "bin/check-secrets.js" } });
  });
});

describe("the shapes the audit named: `src/…` paths and `npm test`", () => {
  it("file.write on src/login.jsx and test.run npm test read as exactly that", () => {
    const write = mapEventToStep({ type: "EffectProposed", payload: { id: "ef_a", kind: "file.write", target: { path: "src/login.jsx" } } });
    assert.equal(write.title, "file.write src/login.jsx");
    const run = mapEventToStep({ type: "EffectProposed", payload: { id: "ef_b", kind: "test.run", target: { command: "npm test" } } });
    assert.equal(run.title, "test.run npm test");
    const build = mapEventToStep({ type: "EffectProposed", payload: { id: "ef_c", kind: "build.run", target: { command: "npm run build" } } });
    assert.equal(build.title, "build.run npm run build");
    const shell = mapEventToStep({ type: "EffectProposed", payload: { id: "ef_d", kind: "shell.run", target: { command: "mkdir -p out" } } });
    assert.equal(shell.title, "shell.run mkdir -p out");
  });

  it("a missing kind or target is said, not filled in", () => {
    assert.equal(mapEventToStep({ type: "EffectProposed", payload: { id: "x", kind: "file.write" } }).title, "file.write (target not recorded)");
    assert.equal(mapEventToStep({ type: "EffectProposed", payload: { id: "x" } }).title, "(kind not recorded)");
    assert.equal(mapEventToStep({ type: "EffectResolved", payload: { id: "x" } }).title, "Resolved (outcome not recorded)");
    assert.equal(mapEventToStep({ type: "EffectResolved", payload: { id: "x", outcome: "UNKNOWN" } }).title, "UNKNOWN (evidence not recorded)");
    assert.equal(effectTargetLabel(null), null);
    assert.equal(effectTargetLabel({}), null);
  });

  it("a resolution with a failing outcome keeps kind=refuse", () => {
    const s = mapEventToStep({ type: "EffectResolved", payload: { id: "x", outcome: "FAILED", evidence: "probe said no" } });
    assert.equal(s.kind, "refuse");
    assert.equal(s.title, "FAILED: probe said no");
  });
});

describe("a command in a title is redacted and capped", () => {
  it("bearer tokens, stwin_/stsa_ tokens and sk- keys are masked — the command is still named", () => {
    const cmd = "curl -H 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def' -H 'x-key: sk-abcdefghijklmnop' https://x/y?t=stwin_0123456789abcdef";
    const s = mapEventToStep({ type: "EffectProposed", payload: { id: "e", kind: "shell.run", target: { command: cmd } } });
    assert.doesNotMatch(s.title, /eyJhbGciOiJIUzI1NiJ9/);
    assert.doesNotMatch(s.title, /sk-abcdefghijklmnop/);
    assert.doesNotMatch(s.title, /stwin_0123456789abcdef/);
    assert.match(s.title, /Bearer \[redacted\]/);
    assert.match(s.title, /sk-\[redacted\]/);
    assert.match(s.title, /stwin_\[redacted\]/);
    assert.match(s.title, /^shell\.run curl /, "the command is still named, only the secret is gone");
    assert.equal(redactSecrets("token stsa_abcdefgh1234"), "token stsa_[redacted]");
    assert.equal(redactSecrets("npm test"), "npm test", "a command with no secret is untouched");
  });

  it("a long command is one line of at most 120 characters plus an ellipsis", () => {
    const long = `node -e "${"x".repeat(400)}"`;
    const t = commandTitle(long);
    assert.equal(t.length, 120);
    assert.ok(t.endsWith("…"));
    assert.equal(commandTitle("  a \n\t b  "), "a b", "whitespace is collapsed to one line");
    assert.equal(commandTitle(""), null);
  });
});

describe("decisions are titled with the words the runtime actually wrote", () => {
  it("DecisionQueued: the question; DecisionResolved: the choice and who made it", () => {
    const q = mapEventToStep({
      type: "DecisionQueued",
      payload: { id: "d1", effectId: "ef_1", question: "approve shell.run mkdir -p out?", options: ["approve", "deny"], byDefault: "deny", deadline: "2026-09-18T00:00:00.000Z", reason: "IRREVERSIBLE" },
    });
    assert.equal(q.kind, "approval");
    assert.equal(q.title, "Decision needed: approve shell.run mkdir -p out?");
    assert.match(q.detail, /options: approve \/ deny/);
    assert.match(q.detail, /default: deny/);
    assert.equal(q.payload.needs_founder, true);
    assert.equal(q.payload.effect_id, "ef_1");

    const r = mapEventToStep({ type: "DecisionResolved", payload: { id: "d1", choice: "deny", author: "twin", rationale: "precedent" } });
    assert.equal(r.title, "Decision: deny (by twin)");
    assert.equal(r.detail, "precedent");
    // This used to be `data.answer || data.decision || "ok"` — "ok" for a deny.
    assert.doesNotMatch(r.title, /\bok\b/);
    assert.equal(mapEventToStep({ type: "DecisionResolved", payload: { id: "d2" } }).title, "Decision resolved (choice not recorded)");
  });

  it("DecisionMade: the Twin's outcome and rule, never a JSON dump", () => {
    const made = mapEventToStep({
      type: "DecisionMade",
      payload: { decisionId: "d1", effectId: "ef_1", outcome: "approve", rule: "unanimous-precedent", why: "3 of 3 prior approvals", confidence: 0.9 },
    });
    assert.equal(made.kind, "think");
    assert.equal(made.title, "Twin decided: approve (unanimous-precedent)");
    assert.equal(made.detail, "3 of 3 prior approvals");
    assert.doesNotMatch(made.detail, /^\{/);
    assert.equal(made.payload.confidence, 0.9);
    const abstained = mapEventToStep({ type: "DecisionMade", payload: { outcome: "abstain", rule: "no-precedent", why: "nothing to go on" } });
    assert.equal(abstained.title, "Twin abstained (no-precedent)");
  });
});

describe("a launch result says only what was measured (§38)", () => {
  it("no tokens reported → no token count in the title, and `tokens: null` in the payload — never 0", () => {
    const s = mapEventToStep({
      type: "ParticipantLaunchResult",
      payload: { participant: "cursor", launch: 2, reason: "exit", exitCode: 1, model: null, tokens: null, costUsd: null },
    });
    assert.equal(s.title, "cursor launch 2 · exit 1");
    assert.doesNotMatch(s.title, /\b0 tokens\b/);
    assert.doesNotMatch(s.title, /tokens/);
    assert.equal(s.payload.tokens, null);
    assert.equal(s.payload.model, null);
  });

  it("a launch that reported tokens but no model names the tokens and not a model", () => {
    const s = mapEventToStep({
      type: "ParticipantLaunchResult",
      payload: { participant: "codex", launch: 1, reason: "signal", exitCode: null, signal: "SIGKILL", tokens: { input: 10, output: 5 } },
    });
    assert.equal(s.title, "codex launch 1 · signal · 15 tokens (10 in, 5 out)");
  });

  it("a negative or non-numeric token count is not a measurement", () => {
    const s = mapEventToStep({
      type: "ParticipantLaunchResult",
      payload: { participant: "codex", launch: 1, reason: "exit", exitCode: 0, tokens: { input: -1, output: "5" } },
    });
    assert.doesNotMatch(s.title, /tokens/);
    assert.equal(s.payload.tokens, null);
  });
});
