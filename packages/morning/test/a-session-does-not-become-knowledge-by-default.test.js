// The observation edge, from the machine's side.
//
// The risk this file exists for is not that extraction fails. It is that it
// SUCCEEDS too easily: a model asked what it learned will always answer, and
// every answer it gives becomes something a future worker is told by the
// company, in the company's voice, with no way to tell it was a guess.
//
// So the rules under test are mostly refusals — off by default, capped, typed,
// and silent when it has nothing worth saying.
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  extractLearnings,
  extractionPrompt,
  learningsEnabled,
  parseCandidates,
  sessionWindow,
  validateCandidates,
  MAX_LEARNINGS_PER_SESSION,
  MAX_STATEMENT_CHARS,
  SESSION_LEARNING_KINDS,
  isRunNarration,
  sessionDigest,
  transcriptDirFor,
  claudeProjectDirFor,
  digestForRepo,
  stwinTranscriptDir,
  RETRY_MIN_SESSION_CHARS,
} from "../lib/session-learnings.js";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GOOD = "The rounding helper truncates rather than rounds when the input is a string.";
const ALSO_GOOD = "Retrying the v1 tax endpoint after a 429 fails because the limit is per-day.";

/** A stub extractor, so no test spends a token or needs claude on PATH. */
const says = (text) => () => ({ ok: true, output: text });

describe("it is off until the user turns it on", () => {
  it("does nothing without MORNING_LEARNINGS=1", () => {
    const r = extractLearnings({ session: "lots happened", env: {}, run: says("[]") });
    assert.equal(r.ok, false);
    assert.match(r.reason, /MORNING_LEARNINGS/);
    assert.deepEqual(r.learnings, []);
  });

  it("an unset variable is off, and so is any other value", () => {
    assert.equal(learningsEnabled({}), false);
    assert.equal(learningsEnabled({ MORNING_LEARNINGS: "0" }), false);
    assert.equal(learningsEnabled({ MORNING_LEARNINGS: "true" }), false, "only an explicit 1 opts in");
    assert.equal(learningsEnabled({ MORNING_LEARNINGS: "1" }), true);
  });

  it("never runs the model when it is off", () => {
    let called = false;
    extractLearnings({ session: "x", env: {}, run: () => { called = true; return { ok: true, output: "[]" }; } });
    assert.equal(called, false, "an opt-out must not spend their tokens");
  });
});

describe("nothing is the expected answer", () => {
  const on = { MORNING_LEARNINGS: "1" };

  it("an empty array is a success, not a failure", () => {
    const r = extractLearnings({ session: "we renamed a variable", env: on, run: says("[]") });
    assert.equal(r.ok, true);
    assert.deepEqual(r.learnings, []);
    assert.match(r.reason, /nothing worth carrying/);
  });

  it("unparseable model output yields nothing rather than throwing", () => {
    for (const junk of ["I think we learned a lot!", "", "{not json", "null", "{\"kind\":\"learning\"}"]) {
      const r = extractLearnings({ session: "x", env: on, run: says(junk) });
      assert.equal(r.ok, true, `should not throw on: ${junk}`);
      assert.deepEqual(r.learnings, [], `should extract nothing from: ${junk}`);
    }
  });

  it("a model that will not run is a skip, never a mission failure", () => {
    const r = extractLearnings({ session: "x", env: on, run: () => ({ ok: false, error: "claude is not on PATH" }) });
    assert.equal(r.ok, false);
    assert.deepEqual(r.learnings, []);
    assert.match(r.reason, /PATH/);
  });

  it("reads JSON out of a fenced block and out of surrounding prose", () => {
    const fenced = parseCandidates('Sure!\n```json\n[{"kind":"learning","statement":"x"}]\n```\nHope that helps');
    assert.equal(fenced.length, 1);
    const bare = parseCandidates('Here you go: [{"kind":"failure","statement":"y"}]');
    assert.equal(bare.length, 1);
  });
});

describe("the cap and the type system are the quality mechanism", () => {
  it("keeps at most three and says what it dropped", () => {
    const many = JSON.stringify(
      Array.from({ length: 7 }, (_, i) => ({ kind: "learning", statement: `${GOOD} variant number ${i}` })),
    );
    const { kept, rejected } = validateCandidates(parseCandidates(many));
    assert.equal(kept.length, MAX_LEARNINGS_PER_SESSION);
    assert.equal(rejected.length, 4);
    assert.ok(rejected.every((r) => /cap/.test(r.why)));
  });

  it("refuses a kind outside the three", () => {
    const { kept, rejected } = validateCandidates([
      { kind: "fact", statement: GOOD },
      { kind: "observation", statement: GOOD },
      { kind: "recommendation", statement: GOOD },
      { kind: "learning", statement: GOOD },
    ]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].kind, "learning");
    assert.equal(rejected.length, 3);
    // fact / observation / inference are DERIVED kinds in the Brain — a session
    // must never mint one, because a stored copy drifts from the ledger.
    assert.ok(rejected.every((r) => /kind/.test(r.why)));
    assert.deepEqual([...SESSION_LEARNING_KINDS].sort(), ["assumption", "failure", "learning"]);
  });

  it("refuses fragments and over-long statements", () => {
    const { kept, rejected } = validateCandidates([
      { kind: "learning", statement: "it broke" },
      { kind: "learning", statement: "x".repeat(MAX_STATEMENT_CHARS + 1) },
      { kind: "learning", statement: GOOD },
    ]);
    assert.equal(kept.length, 1);
    assert.equal(rejected.length, 2);
  });

  it("refuses a restatement of the goal", () => {
    const goal = "Fix the tax rounding bug in the invoice totals";
    const { kept, rejected } = validateCandidates(
      [{ kind: "learning", statement: goal }, { kind: "learning", statement: GOOD }],
      { goal },
    );
    assert.equal(kept.length, 1);
    assert.equal(kept[0].statement, GOOD);
    assert.match(rejected[0].why, /restates the goal/);
  });

  it("suppresses duplicates within one batch", () => {
    const { kept } = validateCandidates([
      { kind: "learning", statement: GOOD },
      { kind: "failure", statement: `${GOOD.toUpperCase()}` },
      { kind: "learning", statement: ALSO_GOOD },
    ]);
    assert.equal(kept.length, 2);
  });

  it("is deterministic for the same model output", () => {
    const out = JSON.stringify([{ kind: "learning", statement: GOOD }, { kind: "failure", statement: ALSO_GOOD }]);
    const a = extractLearnings({ session: "s", env: { MORNING_LEARNINGS: "1" }, run: says(out) });
    const b = extractLearnings({ session: "s", env: { MORNING_LEARNINGS: "1" }, run: says(out) });
    assert.deepEqual(a.learnings, b.learnings);
  });
});

describe("narration of one run is not knowledge about the system", () => {
  /* MEASURED, not imagined. On a real session whose goal was the single
   * character ">", extraction produced: "The session ran 210h 13m fully
   * unattended with zero human inputs, zero effects, and zero participant
   * turns." True, and useless to every future session. */
  const NARRATION = [
    "The session ran 210h 13m fully unattended with zero human inputs, zero effects, and zero participant turns.",
    "This session stalled for a long time before anyone noticed the problem.",
    "The mission was abandoned even though the note file had already been written.",
    "The run took 30h 54m and recovered from 2 crashes along the way.",
    "There were 15 blocked effects while the founder was away from the desk.",
  ];
  const DURABLE = [
    "Shell commands are gated as shell.run and wait for a human, so unattended runs stall on them.",
    "The stwin verifier builds in a fresh git worktree --detach checkout, so local npm install does not help.",
    "The rounding helper truncates rather than rounds when the input arrives as a string.",
  ];

  it("recognises run narration", () => {
    for (const n of NARRATION) assert.equal(isRunNarration(n), true, `should be narration: ${n}`);
  });

  it("does not eat durable knowledge", () => {
    for (const d of DURABLE) assert.equal(isRunNarration(d), false, `should be durable: ${d}`);
  });

  it("refuses narration at validation, with a reason", () => {
    const { kept, rejected } = validateCandidates([
      { kind: "failure", statement: NARRATION[0] },
      { kind: "learning", statement: DURABLE[0] },
    ]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].statement, DURABLE[0]);
    assert.match(rejected[0].why, /describes this run/);
  });

  it("the prompt tells the model the same rule it will be validated against", () => {
    const p = extractionPrompt({ goal: "g", doneWhen: "d", outcome: "o", session: "s" });
    assert.match(p, /WRITE ABOUT THE SYSTEM, NOT ABOUT THIS RUN/);
    // and the suppressors the evaluation proved fatal are gone
    assert.doesNotMatch(p, /Almost always, the honest answer/);
    assert.doesNotMatch(p, /Do not fill quota/);
    assert.doesNotMatch(p, /An empty array is/);
  });
});

describe("the digest reads the transcript without carrying the repository out of it", () => {
  /** A transcript in the shape claude-code actually writes. */
  const SECRET = "sk-live-DO-NOT-LEAK-000111222";
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), "stwin-digest-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    const rec = [
      { type: "system", subtype: "init", cwd: "/repo" },
      { type: "assistant", message: { content: [{ type: "text", text: "I will fix the rounding helper." }] } },
      // a tool_use block carries the agent's INPUT — file bodies, diffs, pasted keys
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { content: `API_KEY=${SECRET}` } }] } },
      // a SUCCESSFUL tool result: the repo telling the agent what it already knows
      { type: "user", message: { content: [{ type: "tool_result", is_error: false, content: `file written, contains ${SECRET}` }] } },
      // a FAILED one: the only kind that teaches
      { type: "user", message: { content: [{ type: "tool_result", is_error: true, content: "blocked — mission is REPAIRING, not EXECUTING" }] } },
    ].map((r) => JSON.stringify(r)).join("\n");
    writeFileSync(join(dir, "001-claude-code.log"), rec);
    return { root, dir };
  }

  it("keeps assistant prose and failures, and never tool inputs", () => {
    const { root, dir } = fixture();
    try {
      const d = sessionDigest(dir);
      assert.match(d, /I will fix the rounding helper/);
      assert.match(d, /blocked — mission is REPAIRING/);
      /* THE BOUNDARY. Tool inputs are where file bodies, diffs and pasted keys
       * live, and they are skipped entirely — so the local model never sees
       * them either. A successful tool result is skipped for the same reason. */
      assert.ok(!d.includes(SECRET), "no tool input or successful result may reach the digest");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("is deterministic — same files in, same digest out", () => {
    /* The evaluation caught one mission yielding 3 items once and 0 another
     * time, because two ad-hoc filters had been used to build its digest. */
    const { root, dir } = fixture();
    try {
      assert.equal(sessionDigest(dir), sessionDigest(dir));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("finds both real on-disk layouts, and returns nothing when there are none", () => {
    const { root, dir } = fixture();
    try {
      assert.equal(transcriptDirFor(root), dir);
    } finally { rmSync(root, { recursive: true, force: true }); }

    const bare = mkdtempSync(join(tmpdir(), "stwin-bare-"));
    try {
      assert.equal(transcriptDirFor(bare), null);
      assert.equal(sessionDigest(null), "");
      assert.equal(sessionDigest(join(bare, "nope")), "");
    } finally { rmSync(bare, { recursive: true, force: true }); }
  });

  it("excludes the agent's private reasoning, measured rather than assumed", () => {
    /* Including `thinking` fired 16/24 against 18/24 without it, at n=8 per arm
     * over three sessions — no gain, and it tripled the digest. Pinned so the
     * block counts (41 thinking vs 15 text on one session) do not re-open it
     * without a measurement. */
    const root = mkdtempSync(join(tmpdir(), "stwin-think-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "001.log"), JSON.stringify({
      type: "assistant",
      message: { content: [
        { type: "thinking", thinking: "PRIVATEREASONING the payout list excludes cancelled on purpose." },
        { type: "text", text: "Fixed the payout list." },
      ] },
    }));
    try {
      const d = sessionDigest(dir);
      assert.match(d, /ASSISTANT: Fixed the payout list/);
      assert.ok(!d.includes("PRIVATEREASONING"), "thinking stays out of the digest");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("finds Claude Code's own project directory when there is no stwin mission", () => {
    /* The generalization run found 13 real sessions the shipped resolver could
     * not see: in production the edge would have fired for no repository that
     * is not running a stwin mission. */
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const repo = "/Users/x/proj-name";
    const slug = Array.from(Buffer.from(repo, "utf8"))
      .map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "-")).join("");
    const dir = join(home, ".claude", "projects", slug);
    mkdirSync(dir, { recursive: true });
    try {
      assert.equal(claudeProjectDirFor(repo, { HOME: home }), dir);
      assert.equal(claudeProjectDirFor("/Users/x/other", { HOME: home }), null, "no directory means null, not a guess");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("the Claude Code fallback reads ONE session, not the repository's whole history", () => {
    /* Measured: one real project directory held 3 sessions and 31 MB, folding
     * to a 108 KB digest spanning unrelated work. "What did this session learn"
     * cannot be answered from that — the answer would mix sessions. */
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const repo = "/Users/x/multi";
    const slug = Array.from(Buffer.from(repo, "utf8"))
      .map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "-")).join("");
    const dir = join(home, ".claude", "projects", slug);
    mkdirSync(dir, { recursive: true });
    const rec = (t) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: t }] } });
    writeFileSync(join(dir, "old.jsonl"), rec("OLDSESSION work from last week"));
    writeFileSync(join(dir, "new.jsonl"), rec("NEWSESSION the work that just finished"));
    // make "new" unambiguously newer
    const now = Date.now() / 1000;
    utimesSync(join(dir, "old.jsonl"), now - 10_000, now - 10_000);
    utimesSync(join(dir, "new.jsonl"), now, now);
    try {
      const d = sessionDigest(dir, { newestOnly: true });
      assert.match(d, /NEWSESSION/);
      assert.ok(!d.includes("OLDSESSION"), "an older session is not this session");
      // and the whole-directory read still exists for stwin, which means one mission
      const all = sessionDigest(dir);
      assert.match(all, /OLDSESSION/);
      assert.match(all, /NEWSESSION/);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("stwinTranscriptDir does not claim the Claude Code directory", () => {
    const home = mkdtempSync(join(tmpdir(), "home-"));
    try {
      assert.equal(stwinTranscriptDir("/definitely/not/a/repo"), null);
      assert.equal(digestForRepo("/definitely/not/a/repo"), "");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("retries once on an empty answer, but only for a substantial session", () => {
    /* Single-shot extraction runs ONCE per mission, so an empty pass is not a
     * delay, it is a permanent loss. Measured: three content-bearing sessions
     * fired on one pass in three; with one retry, eight of nine fire 3/3. */
    const big = "x".repeat(RETRY_MIN_SESSION_CHARS + 10);
    let calls = 0;
    const flaky = () => { calls += 1; return { ok: true, output: calls === 1 ? "[]" : JSON.stringify([{ kind: "learning", statement: "The rounding helper truncates strings rather than rounding them." }]) }; };
    const r = extractLearnings({ session: big, env: { MORNING_LEARNINGS: "1" }, run: flaky });
    assert.equal(calls, 2, "one retry");
    assert.equal(r.learnings.length, 1, "the second look is kept");

    // a small session that says nothing costs exactly one call
    calls = 0;
    extractLearnings({ session: "tiny", env: { MORNING_LEARNINGS: "1" }, run: flaky });
    assert.equal(calls, 1, "a small empty session is the common case and stays free");
  });

  it("a missing or unreadable transcript is silence, not a thrown error", () => {
    /* The mission has already closed. Observability must never be able to fail
     * work that succeeded. */
    assert.doesNotThrow(() => sessionDigest("/definitely/not/a/path"));
    assert.doesNotThrow(() => transcriptDirFor("/definitely/not/a/path"));
  });
});

describe("what leaves this machine", () => {
  it("returns only kind and statement — never the session text", () => {
    const secret = "sk-live-DO-NOT-LEAK-0000 and a customer address";
    const r = extractLearnings({
      session: `we pasted ${secret} into the config`,
      env: { MORNING_LEARNINGS: "1" },
      run: says(JSON.stringify([{ kind: "learning", statement: GOOD }])),
    });
    assert.equal(r.learnings.length, 1);
    assert.deepEqual(Object.keys(r.learnings[0]).sort(), ["kind", "statement"]);
    assert.ok(!JSON.stringify(r.learnings).includes(secret));
  });

  it("bounds the window, and keeps the START of the session rather than the end", () => {
    /* MEASURED. The window used to keep the tail, on the reasoning that the
     * conclusion lives at the end. On real sessions that is backwards: the
     * investigation is at the start and the tail is commits and wrap-up. On the
     * most heavily truncated session in the corpus (165 KB → 24 KB) head-biased
     * fired 16/16 against tail-biased 9/16. */
    const huge = "START" + "x".repeat(200_000) + "FINISH";
    const windowed = sessionWindow(huge);
    assert.ok(windowed.length < 30_000, `bounded, got ${windowed.length}`);
    assert.ok(windowed.startsWith("START"), "the investigation is at the start");
    assert.ok(windowed.endsWith("FINISH"), "the outcome is still worth carrying");
    assert.match(windowed, /middle of the session omitted/, "the gap is marked, not hidden");
    assert.doesNotMatch(windowed, /earlier output omitted/, "no longer tail-biased");
  });

  it("the prompt tells the model that nothing is a good answer", () => {
    const p = extractionPrompt({ goal: "g", doneWhen: "d", outcome: "o", session: "s" });
    assert.match(p, /empty array/i, "nothing is still an allowed answer");
    assert.match(p, /DO NOT EXTRACT/);
  });
});
