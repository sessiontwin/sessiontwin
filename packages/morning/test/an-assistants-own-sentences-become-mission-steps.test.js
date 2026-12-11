/**
 * THE FOUNDER'S SCREEN SHOWS EFFECT STEPS ONLY — the model's own sentences
 * never reach them (mission-detail audit, 2026-09-17 §3: "Proposed: effect →
 * Resolved: effect"). `session-learnings.js` already locates the mission's
 * own transcript to extract *beliefs* from it (opt-in, `MORNING_LEARNINGS=1`,
 * a second model call). This file is the other half, always-on: the SAME
 * transcript, read for the model's own prose — never `tool_use` (its input:
 * commands, diffs, file bodies), never a tool result (command output) — and
 * posted as step rows through the SAME wire `ledger.js`'s effect steps
 * already use, so the founder can read what the model said, not just what it
 * did.
 *
 * ROW CONTRACT SHIPPED (for the UI lane, S1, to render):
 *   { kind: "assistant", title: <first line, ≤120 chars>,
 *     detail: <the paragraph, ≤2000 UTF-8 bytes>,
 *     payload: { source: "transcript", index: <0-based position in this
 *       mission's bounded, deduplicated row list> } }
 * Bounded to `MAX_PROSE_STEPS_PER_MISSION` (40) per mission, deduplicated,
 * oldest first. `kind: "assistant"` is NOT yet in the cloud's closed
 * vocabulary (`sessiontwin/supabase/functions/_shared/step-kind.ts`
 * `STEP_KINDS`) — until that lane adds it, `coerceStepKind` downgrades it to
 * "note" server-side (fails soft, never a 400). `payload.source` is likewise
 * clobbered to `"cli"` by `report/index.ts`'s steps handler
 * (`{...rawPayload, source: "cli", ...}`) — `payload.index` survives.  Both
 * are read-only findings against code this lane does not own; they do not
 * change what `morning` sends, which is the literal contract above.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

import {
  transcriptProseBlocks,
  transcriptProseSteps,
  capUtf8Bytes,
  containsPastedContent,
  MAX_PROSE_STEPS_PER_MISSION,
  PROSE_STEP_TITLE_CHARS,
  PROSE_STEP_DETAIL_BYTES,
} from "../lib/session-learnings.js";

/* A fake `claude`, first on PATH for this whole file. With MORNING_LEARNINGS=1
 * the close spawns `claude -p` to extract learnings, and the real CLI reads the
 * founder's own Claude credential out of the login keychain (and spends them
 * subscription) — loop round 4 measured this file doing it twice. This one
 * answers nothing, the way an extractor that cannot run does; this file grades
 * the transcript rows, not the model. */
const FAKE_CLAUDE_DIR = mkdtempSync(join(tmpdir(), "morning-prose-fake-claude-"));
writeFileSync(join(FAKE_CLAUDE_DIR, "claude"), `#!/bin/sh
echo "fake claude: not signed in" >&2
exit 1
`, { mode: 0o755 });
const REAL_PATH = process.env.PATH;
process.env.PATH = `${FAKE_CLAUDE_DIR}:${REAL_PATH}`;
process.on("exit", () => {
  process.env.PATH = REAL_PATH;
  rmSync(FAKE_CLAUDE_DIR, { recursive: true, force: true });
});

/** Consent on — most of this file's fixtures exist to prove what a row looks
 * like or what gets dropped from it, which needs `transcriptProseSteps` to
 * actually read the transcript. The dedicated gating tests below pass their
 * own `env` explicitly instead of using this. */
const WITH_LEARNINGS = { env: { ...process.env, MORNING_LEARNINGS: "1" } };

const dirs = [];
function tmpRepo(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** A transcript in the shape claude-code actually writes, one JSONL record per line. */
function writeTranscript(repo, records, { file = "001-claude-code.log" } = {}) {
  const dir = join(repo, ".stwin", "transcripts");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), records.map((r) => JSON.stringify(r)).join("\n"));
  return dir;
}

const assistantText = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const assistantToolUse = (input) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input }] } });
const userToolResult = (content, isError = false) => ({ type: "user", message: { content: [{ type: "tool_result", is_error: isError, content }] } });

describe("transcriptProseBlocks — prose only, never the agent's own input or a tool's output", () => {
  after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("a fixture with prose, tool_use and a file body → exactly the prose blocks, in order", () => {
    const repo = tmpRepo("morning-prose-blocks-");
    const SECRET = "sk-live-DO-NOT-LEAK-000111222";
    const dir = writeTranscript(repo, [
      { type: "system", subtype: "init", cwd: "/repo" },
      assistantText("I will fix the rounding helper first."),
      // tool_use is the agent's own INPUT — a file body — and must never appear.
      assistantToolUse({ content: `API_KEY=${SECRET}` }),
      // a successful tool result: the repo telling the agent what it knows already.
      userToolResult(`file written, contains ${SECRET}`, false),
      // a failed one — still not prose, still excluded here (session-learnings.js
      // keeps it for the *belief* extractor; a step row never does).
      userToolResult("blocked — mission is REPAIRING, not EXECUTING", true),
      assistantText("Then I will re-run the suite to confirm it passes."),
    ]);

    const blocks = transcriptProseBlocks(dir);
    assert.deepEqual(blocks, [
      "I will fix the rounding helper first.",
      "Then I will re-run the suite to confirm it passes.",
    ]);
    assert.ok(!blocks.join("\n").includes(SECRET), "no tool input may reach a prose block");
    assert.ok(!blocks.some((b) => /REPAIRING/.test(b)), "no tool result may reach a prose block either");
  });

  it("a missing or unreadable transcript is silence, not a thrown error", () => {
    assert.deepEqual(transcriptProseBlocks(null), []);
    assert.deepEqual(transcriptProseBlocks("/definitely/not/a/path"), []);
  });
});

describe("transcriptProseSteps — the row contract", () => {
  after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("shapes exactly the prose rows, bounded, deduplicated, once", () => {
    const repo = tmpRepo("morning-prose-steps-");
    writeTranscript(repo, [
      assistantText("Reproduced the failure: rounding truncates on a string input."),
      assistantToolUse({ content: "diff --git a/x.js b/x.js\n+ fixed" }),
      userToolResult("2 failing tests before the fix", false),
      assistantText("Fixed the helper and re-ran the suite; 24/24 pass now."),
    ]);

    const rows = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows, [
      {
        kind: "assistant",
        title: "Reproduced the failure: rounding truncates on a string input.",
        detail: "Reproduced the failure: rounding truncates on a string input.",
        payload: { source: "transcript", index: 0 },
      },
      {
        kind: "assistant",
        title: "Fixed the helper and re-ran the suite; 24/24 pass now.",
        detail: "Fixed the helper and re-ran the suite; 24/24 pass now.",
        payload: { source: "transcript", index: 1 },
      },
    ]);
  });

  it("a paragraph's first LINE becomes the title, collapsed and capped, independent of the full detail", () => {
    const repo = tmpRepo("morning-prose-title-");
    const longFirstLine = "S".repeat(PROSE_STEP_TITLE_CHARS + 40);
    writeTranscript(repo, [
      assistantText(`${longFirstLine}\nsecond line of the same paragraph, kept in detail only`),
    ]);
    const [row] = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.equal(row.title.length, PROSE_STEP_TITLE_CHARS, "title is capped, with an ellipsis inside the cap");
    assert.ok(row.title.endsWith("…"));
    assert.match(row.detail, /second line of the same paragraph/, "the detail keeps the whole paragraph, not just the title line");
  });

  it("bounds to MAX_PROSE_STEPS_PER_MISSION even when the transcript has more", () => {
    const repo = tmpRepo("morning-prose-bound-");
    const records = Array.from({ length: MAX_PROSE_STEPS_PER_MISSION + 12 }, (_, i) => assistantText(`Distinct paragraph number ${i} about the mission.`));
    writeTranscript(repo, records);
    const rows = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.equal(rows.length, MAX_PROSE_STEPS_PER_MISSION);
    assert.equal(rows[0].payload.index, 0);
    assert.equal(rows[rows.length - 1].payload.index, MAX_PROSE_STEPS_PER_MISSION - 1);
    // oldest first — the cap drops the TAIL, not the head, of the ordered list
    assert.match(rows[0].title, /number 0\b/);
  });

  it("deduplicates a paragraph repeated verbatim, or only differing in case/whitespace", () => {
    const repo = tmpRepo("morning-prose-dedupe-");
    writeTranscript(repo, [
      assistantText("Running the full suite now."),
      assistantText("running   the FULL suite now.   "),
      assistantText("A genuinely different sentence about the mission."),
    ]);
    const rows = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.equal(rows.length, 2, `expected one row per distinct statement, got: ${JSON.stringify(rows)}`);
  });

  it("a paragraph over the byte cap is truncated in detail, never invented or dropped", () => {
    const repo = tmpRepo("morning-prose-cap-");
    const huge = "word ".repeat(1000); // well over PROSE_STEP_DETAIL_BYTES
    writeTranscript(repo, [assistantText(huge)]);
    const [row] = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.ok(Buffer.byteLength(row.detail, "utf8") <= PROSE_STEP_DETAIL_BYTES);
    assert.ok(huge.startsWith(row.detail.trimEnd()) || huge.startsWith(row.detail), "the kept text is a real prefix of what the model said, not a summary");
  });

  it("no transcript anywhere — repo with nothing at all — is an empty list, not a throw", () => {
    const repo = tmpRepo("morning-prose-empty-");
    assert.deepEqual(transcriptProseSteps(repo, WITH_LEARNINGS), []);
  });

  it("a paragraph quoting a fenced diff with a planted secret is dropped whole, never becomes a step", () => {
    const repo = tmpRepo("morning-prose-fenced-secret-");
    const SECRET = "sk_live_PLANTED";
    writeTranscript(repo, [
      assistantText("I found the bug by re-reading the patch:\n```diff\n+SUPABASE_SERVICE_KEY=" + SECRET + "\n```\nand also a stray `password=hunter2` in the same file."),
      assistantText("Fixed the helper and re-ran the suite; it is green now."),
    ]);
    const rows = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.equal(rows.length, 1, `only the safe paragraph should survive: ${JSON.stringify(rows)}`);
    assert.equal(rows[0].title, "Fixed the helper and re-ran the suite; it is green now.");
    assert.ok(!JSON.stringify(rows).includes(SECRET), "a fenced code span must never ride into a step's detail");
    assert.ok(!JSON.stringify(rows).includes("hunter2"), "a credential-shaped line must never ride into a step's detail");
  });

  it("a diff hunk without fences is also dropped whole", () => {
    const repo = tmpRepo("morning-prose-diffhunk-");
    writeTranscript(repo, [
      assistantText("Here is the change:\ndiff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-old\n+new"),
      assistantText("A genuinely ordinary sentence about the mission."),
    ]);
    const rows = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, "A genuinely ordinary sentence about the mission.");
  });

  it("shapes the first denylist version missed are still dropped whole (repair round, 2026-09-24)", () => {
    // Every one of these is UNFENCED — no ``` and no diff hunk header — which
    // is exactly what the reviewer's blocking finding named as uncaught: a
    // credential word that continues past a `\b` (`SUPABASE_SERVICE_KEY`), a
    // JSON-quoted key (`"password": "…"`), a Bearer header, a raw `sk-ant-`
    // key, a `+`/`-` diff line with no `@@` header, and inline single-backtick
    // code. Each paragraph below is otherwise ordinary narration; each is
    // refused solely because it is carrying one of these shapes.
    const repo = tmpRepo("morning-prose-unfenced-secrets-");
    writeTranscript(repo, [
      assistantText("Found it: SUPABASE_SERVICE_KEY=sk_live_UNFENCED_PLANTED was set in the shell before the request."),
      assistantText('The response body was {"password": "hunter2-unfenced"} which should never have been logged.'),
      assistantText("Retried the call with Authorization: Bearer plantedUnfencedToken123 and it worked."),
      assistantText("The leaked value looked like sk-ant-api03-plantedUnfencedKey to me."),
      assistantText("The relevant lines were:\n+ added this\n- removed that\nwith no hunk header at all."),
      assistantText("Confirmed by reading `const SECRET = 'inline-backtick-unfenced'` in the file."),
      assistantText("A genuinely ordinary sentence with none of that in it."),
    ]);
    const rows = transcriptProseSteps(repo, WITH_LEARNINGS);
    assert.equal(rows.length, 1, `only the one ordinary paragraph should survive: ${JSON.stringify(rows, null, 2)}`);
    assert.equal(rows[0].title, "A genuinely ordinary sentence with none of that in it.");
    const serialized = JSON.stringify(rows);
    for (const leak of ["UNFENCED_PLANTED", "hunter2-unfenced", "plantedUnfencedToken123", "plantedUnfencedKey", "inline-backtick-unfenced"]) {
      assert.ok(!serialized.includes(leak), `${leak} must never reach a step`);
    }
  });

  it("the STWIN-SCOPED path (not just the fallback) is off by default too — the blocking finding this closes", () => {
    // The previous round's gate covered only the Claude-Code-project
    // fallback and left `.stwin/transcripts` always-on, on the theory that a
    // single mission's own transcript is safe because it is scoped. The
    // reviewer's finding was that scope was never the risk: a denylist of
    // shapes (`containsPastedContent`) cannot be made complete, so an
    // always-on read of ANY transcript store is an unconsented leak. This
    // fixture uses ONLY the stwin-scoped store (no Claude-Code project dir
    // exists at all) and proves it now returns nothing without consent, and
    // the identical transcript becomes readable once consent is given —
    // discriminating the fix from a no-op (deleting the new
    // `if (!learningsEnabled(env)) return [];` line at the top of
    // `transcriptProseSteps` would turn the first assertion red).
    const repo = tmpRepo("morning-prose-stwin-gate-");
    writeTranscript(repo, [
      assistantText("Only reachable through the stwin-scoped store, which used to be always-on."),
    ]);

    assert.deepEqual(
      transcriptProseSteps(repo, { env: {} }),
      [],
      "gated off: the stwin transcript is on disk, but MORNING_LEARNINGS is unset, so it must not be read",
    );
    const rowsOn = transcriptProseSteps(repo, { env: { MORNING_LEARNINGS: "1" } });
    assert.equal(rowsOn.length, 1, "gated on: the identical stwin transcript becomes reachable");
  });

  it("the Claude-Code-project fallback is never read for steps — off by default, and off with consent (audit F73)", () => {
    const repo = tmpRepo("morning-prose-fallback-gate-"); // no .stwin/transcripts — only the fallback could find anything
    const fakeHome = tmpRepo("morning-prose-fallback-home-");
    // The same byte-wise slug claudeProjectDirFor computes, so this fixture sits
    // exactly where the resolver will look — a real ~/.claude/projects/<slug>
    // directory, not an absent one. A test whose fixture the resolver can never
    // find passes whether or not the gate exists, which is the defect this
    // rewrite closes.
    const slug = Array.from(Buffer.from(repo, "utf8"))
      .map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "-"))
      .join("");
    const projectDir = join(fakeHome, ".claude", "projects", slug);
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "001-claude-code.log"),
      [assistantText("Only reachable through the ungated Claude-Code-project fallback.")]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );

    // Gate off: the fixture is really there, but MORNING_LEARNINGS is unset —
    // the fallback must not be read.
    assert.deepEqual(
      transcriptProseSteps(repo, { env: { HOME: fakeHome } }),
      [],
      "gated off: a real fallback directory exists on disk, but consent is unset, so it must not be read",
    );

    // Gate on: this assertion used to pin the fixture as READABLE. Audit F73
    // (2026-09-28) found that the newest file here can be any session in the
    // repository — the founder's own included — posted to the timeline as the
    // employee's steps, so the assertion now pins the corrected behaviour:
    // with consent, the fallback is still not read. The stwin-scoped gate test
    // above keeps the consent switch itself discriminated.
    assert.deepEqual(
      transcriptProseSteps(repo, { env: { HOME: fakeHome, MORNING_LEARNINGS: "1" } }),
      [],
      "gated on: another session's prose is still not this mission's steps",
    );
  });

  it("a user-authored text block is never read as the model's own prose", () => {
    const repo = tmpRepo("morning-prose-user-guard-");
    const dir = writeTranscript(repo, [
      { type: "user", message: { content: [{ type: "text", text: "USER-SAID-THIS: please fix the rounding bug" }] } },
      assistantText("Understood, fixing the rounding bug now."),
    ]);
    const blocks = transcriptProseBlocks(dir);
    assert.deepEqual(blocks, ["Understood, fixing the rounding bug now."]);
    assert.ok(!blocks.some((b) => /USER-SAID-THIS/.test(b)), "a user-typed message must never become a step's prose");
  });
});

/**
 * `containsPastedContent` IS AN `||` CHAIN OF NINE REGEXES. A branch that no
 * fixture in this file ever needs — because some OTHER branch always also
 * matches the same input — can be deleted without the suite noticing
 * (rules 11/13: "a check that ceased to exist" / "a guard you never saw
 * refuse something is not a guard"). Every test below supplies an input that
 * exactly ONE named branch matches, so each one is provably load-bearing:
 * delete that branch's `.test(s) ||` line from `containsPastedContent` and
 * only that input starts passing (verified by hand for this repair round —
 * removing each named regex in isolation and re-running this describe block
 * turns exactly its own `it` red and none of the others).
 */
describe("containsPastedContent — every branch can fail on its own", () => {
  it("FENCED_CODE_RE alone: a ~~~ fence with no backtick, diff marker, secret name or credential shape inside", () => {
    assert.ok(containsPastedContent("~~~\nconst handler = makeHandler(db);\n~~~"));
  });

  it("BACKTICK_RE alone: inline code with no fence, diff line, secret name, URL or key prefix", () => {
    assert.ok(containsPastedContent("I ran `npm run deploy --prod` before lunch."));
  });

  it("ENV_ASSIGNMENT_RE alone: an env-shaped assignment whose name carries no credential word", () => {
    assert.ok(containsPastedContent("Set DATABASE_HOST=10.0.0.5 in the shell before retrying."));
  });

  it("URL_CREDENTIALS_RE alone: a URL with inline user:pass@, no other marker present", () => {
    assert.ok(containsPastedContent("It connects to postgres://admin:hunter2@db.internal:5432/app directly."));
  });

  it("DIFF_LINE_RE alone: a +/- line with no @@ hunk header and no other marker", () => {
    assert.ok(containsPastedContent("The relevant lines were:\n+ added this\n- removed that\nwith nothing else notable."));
  });

  it("DIFF_MARKER_RE alone: a 'diff --git' header line with no +/-/@@ line anywhere else, and no other marker", () => {
    // `DIFF_LINE_RE` only fires on a line whose first non-blank char is `+`,
    // `-` or `@@` — a header line with none of those elsewhere in the text is
    // caught ONLY by DIFF_MARKER_RE's literal `diff --git ` match. Without
    // this fixture, deleting DIFF_MARKER_RE's clause from the `||` chain
    // leaves every existing fixture (which all also carry a +/- line) still
    // caught by DIFF_LINE_RE, and the suite stays green over a dead-looking
    // branch that is not actually dead.
    assert.ok(containsPastedContent(
      "Found the change by inspecting the header:\ndiff --git a/src/x.js b/src/x.js\nand nothing else notable in that file.",
    ));
  });

  it("BEARER_OR_JWT_RE alone: a Bearer header with no fence, backtick or KEY= shape", () => {
    assert.ok(containsPastedContent("Retried the call with Authorization: Bearer plantedToken123 and it worked."));
  });

  it("BEARER_OR_JWT_RE's raw-JWT half alone: a bare eyJ…-shaped token with no 'Bearer' word and no other marker", () => {
    // The only existing Bearer fixture (above, and the e2e/unfenced-secrets
    // fixtures) all use `Bearer <token>`, which the `\bBearer\s+\S+` half
    // catches on its own — nothing in the suite ever supplied a bare JWT
    // that depends on the `\beyJ[...]+\.[...]+` half specifically. This is
    // the only thing that catches a pasted Supabase service_role/anon JWT
    // quoted without the word "Bearer" in front of it.
    assert.ok(containsPastedContent(
      "The token in the request looked like eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0 when I inspected the auth header.",
    ));
  });

  it("KNOWN_KEY_PREFIX_RE catches the formats added this round: sk-proj-, github_pat_, sb_secret_", () => {
    assert.ok(containsPastedContent("The leaked value looked like sk-proj-Abc123DEF456ghi789JKL to me."));
    assert.ok(containsPastedContent("Found a stray github_pat_11ABCDEFG0123456789_abcdefXYZ in the log."));
    assert.ok(containsPastedContent("The row held sb_secret_AbCdEf0123456789xyz unredacted."));
  });

  it("ENV_ASSIGNMENT_RE now catches a lower-case env-shaped assignment, not only SHOUTING_CASE", () => {
    assert.ok(containsPastedContent("It read database_url=postgres://localhost/prod from the shell."));
  });

  it("an ordinary sentence naming, not quoting, these things still passes", () => {
    // Note what this does NOT prove: `Bearer\s+\S+` is a literal enough match
    // that even NAMING a bearer token ("a Bearer token now works") trips it —
    // an accepted false positive per this file's own header, not tested here
    // because it is not the claim this test makes.
    assert.ok(!containsPastedContent("I rotated the API key this morning and it is stored in the vault now."));
  });

  /**
   * THE HONEST BOUNDARY. This predicate is a denylist of shapes, and the
   * header above says plainly it is not a general code detector. Plain
   * unfenced code with none of the nine markers still passes — that is why
   * `transcriptProseSteps` no longer treats this function as the only guard
   * and now requires `MORNING_LEARNINGS=1` before reading ANY transcript
   * store at all (see the gating tests above). This test pins the gap as a
   * known, accepted residual rather than letting a future change quietly
   * claim it was closed by a tenth regex.
   */
  it("KNOWN RESIDUAL GAP: plain unfenced code with none of the nine markers still passes this function alone", () => {
    const unfencedJsBody = "Here is the file as it stands now:\nimport { createClient } from 'supabase';\nconst client = createClient(url, anon);\nexport default client;";
    const indentedCode = "The helper reads:\n    function round(x) { return Math.trunc(x); }";
    const stackTrace = "...AssertionError ... at TestContext.<anonymous> (file:///repo/test/round.test.js:14:10)";
    assert.ok(!containsPastedContent(unfencedJsBody), "documented gap: unfenced code with no marker is not this function's job to catch");
    assert.ok(!containsPastedContent(indentedCode), "documented gap: indented code with no fence is not this function's job to catch");
    assert.ok(!containsPastedContent(stackTrace), "documented gap: a bare stack trace with no marker is not this function's job to catch");
  });
});

describe("capUtf8Bytes — byte-safe truncation", () => {
  it("leaves a string under the cap unchanged", () => {
    assert.equal(capUtf8Bytes("short", 100), "short");
    assert.equal(capUtf8Bytes("", 10), "");
  });

  it("caps by BYTES, not characters — a naive char-slice would overshoot on multi-byte text", () => {
    const text = "é".repeat(100); // 2 bytes each in UTF-8, 1 UTF-16 code unit each
    const capped = capUtf8Bytes(text, 51);
    assert.ok(Buffer.byteLength(capped, "utf8") <= 51);
    assert.equal(capped, "é".repeat(25), "51 bytes fits exactly 25 two-byte characters, not 51 of them");
  });

  it("never splits a UTF-16 surrogate pair, even when the byte budget lands mid-character", () => {
    const emoji = "😀"; // U+1F600 — a surrogate pair, 4 bytes in UTF-8
    const text = emoji.repeat(20);
    for (const budget of [1, 2, 3, 4, 5, 6, 7, 9, 10, 41]) {
      const capped = capUtf8Bytes(text, budget);
      assert.ok(Buffer.byteLength(capped, "utf8") <= budget, `budget ${budget}: over cap`);
      // A lone surrogate encodes to a REPLACEMENT CHARACTER on the way to
      // bytes; round-tripping through UTF-8 must be lossless if (and only if)
      // no half of a pair was ever emitted on its own.
      assert.equal(
        Buffer.from(capped, "utf8").toString("utf8"), capped,
        `budget ${budget}: result is not well-formed UTF-16 (a surrogate pair was split): ${JSON.stringify(capped)}`,
      );
    }
  });
});

/**
 * `postTranscriptProseSteps` (lib/run.js) — the wire half: reads the same
 * rows above and posts them through `cloud.js`'s `cloudSteps`, exactly once
 * per mission, resumable across a retry the same way `pushCloudDelta` already
 * is. No network leaves this machine in this suite — `globalThis.fetch` is
 * replaced for the duration of this block, the same device
 * `a-failed-skill-report-never-fails-the-mission.test.js` uses for the same
 * reason.
 */
describe("postTranscriptProseSteps — posted once, resumable, never blocks the close", () => {
  let home, savedHome, savedStore, savedLearnings, originalFetch;
  let postTranscriptProseSteps, loadCloudState;
  let posted;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-prose-wire-home-"));
    savedHome = process.env.HOME;
    savedStore = process.env.MORNING_CREDENTIAL_STORE;
    savedLearnings = process.env.MORNING_LEARNINGS;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    // `postTranscriptProseSteps` -> `transcriptProseSteps` reads `process.env`
    // by default and, since the repair round above, reads nothing at all
    // without consent — this suite is exercising the posting/wire behaviour,
    // not the gate itself (see the dedicated gating tests), so consent is on.
    process.env.MORNING_LEARNINGS = "1";

    posted = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      posted.push(body);
      return { ok: true, json: async () => ({ ok: true, mission_id: body.mission_id, status: "steps_ok" }) };
    };

    const cloud = await import(`../lib/cloud.js?t=prose-wire-${Date.now()}`);
    cloud.saveCloudConfig({
      token: "stwin_prose_wire",
      workspace_id: "ws-prose-wire",
      api_base: "https://example.test/api/functions",
    });
    const run = await import(`../lib/run.js?t=prose-wire-${Date.now()}`);
    postTranscriptProseSteps = run.postTranscriptProseSteps;
    loadCloudState = run.loadCloudState;
  });

  after(() => {
    globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    if (savedStore === undefined) delete process.env.MORNING_CREDENTIAL_STORE; else process.env.MORNING_CREDENTIAL_STORE = savedStore;
    if (savedLearnings === undefined) delete process.env.MORNING_LEARNINGS; else process.env.MORNING_LEARNINGS = savedLearnings;
    rmSync(home, { recursive: true, force: true });
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  beforeEach(() => { posted.length = 0; });

  it("posts every row once, and a second call for the same mission posts nothing", async () => {
    const repo = tmpRepo("morning-prose-once-");
    writeTranscript(repo, [
      assistantText("First thing I noticed."),
      assistantText("Second thing I did about it."),
      assistantText("Third: confirmed the fix."),
    ]);

    const first = await postTranscriptProseSteps({ repo, missionId: "m-once", token: null });
    assert.equal(first.posted, 3);
    assert.equal(posted.length, 1, "one steps request for three rows (well under the 20-chunk size)");
    assert.equal(posted[0].steps.length, 3);
    assert.ok(posted[0].steps.every((s) => s.kind === "assistant"));

    const second = await postTranscriptProseSteps({ repo, missionId: "m-once", token: null });
    assert.equal(second.posted, 0);
    assert.match(second.reason, /already posted/);
    assert.equal(posted.length, 1, "no second network call for the same mission — appendStep is not idempotent");
  });

  it("a different mission id on the SAME repo is treated as fresh, not skipped", async () => {
    const repo = tmpRepo("morning-prose-fresh-mission-");
    writeTranscript(repo, [assistantText("One paragraph for two different missions.")]);

    await postTranscriptProseSteps({ repo, missionId: "m-a", token: null });
    assert.equal(posted.length, 1);
    const r = await postTranscriptProseSteps({ repo, missionId: "m-b", token: null });
    assert.equal(r.posted, 1, "a new mission id must not read the prior mission's cursor as its own");
    assert.equal(posted.length, 2);
  });

  it("resumes after a partial failure instead of re-posting the chunk that already landed", async () => {
    const repo = tmpRepo("morning-prose-resume-");
    // 25 distinct paragraphs — two chunks of 20 + 5 at the wire's own chunk size.
    writeTranscript(repo, Array.from({ length: 25 }, (_, i) => assistantText(`Distinct step number ${i} in a long mission.`)));

    let call = 0;
    globalThis.fetch = async (_url, init) => {
      call += 1;
      const body = JSON.parse(init.body);
      if (call === 2) return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
      posted.push(body);
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const first = await postTranscriptProseSteps({ repo, missionId: "m-resume", token: null });
    assert.equal(first.posted, 20, "only the chunk that actually landed is counted");
    assert.equal(posted.length, 1);
    assert.equal(posted[0].steps.length, 20);

    // Network recovers; a caller (syncToCloud, via flushPendingCloud) retries.
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      posted.push(body);
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const second = await postTranscriptProseSteps({ repo, missionId: "m-resume", token: null });
    assert.equal(second.posted, 5, "resumes from the cursor — does not re-send the first 20");
    assert.equal(posted.length, 2);
    assert.equal(posted[1].steps.length, 5);

    // No row was ever sent twice.
    const allTitles = posted.flatMap((b) => b.steps.map((s) => s.title));
    assert.equal(allTitles.length, 25);
    assert.equal(new Set(allTitles).size, 25, "no title was posted twice across the retry");

    const state = loadCloudState(repo);
    assert.equal(state.transcript_steps_mission_id, "m-resume");
    assert.equal(state.transcript_steps_synced_count, 25);
  });

  it("no transcript at all costs no network call", async () => {
    const repo = tmpRepo("morning-prose-none-");
    const r = await postTranscriptProseSteps({ repo, missionId: "m-none", token: null });
    assert.equal(r.posted, 0);
    assert.match(r.reason, /no transcript prose found/);
    assert.equal(posted.length, 0);
  });

  it("no mission id is a no-op, never a throw", async () => {
    const repo = tmpRepo("morning-prose-nomission-");
    const r = await postTranscriptProseSteps({ repo, missionId: null, token: null });
    assert.equal(r.posted, 0);
    assert.equal(posted.length, 0);
  });
});

describe("run.js wiring — posted BEFORE the close, not after", () => {
  const run = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");

  it("postTranscriptProseSteps exists and is called inside syncToCloud", () => {
    assert.match(run, /async function postTranscriptProseSteps\(/);
    assert.match(run, /const transcriptSteps = await postTranscriptProseSteps\(/);
  });

  it("is called strictly before cloudClose in source order — steps cannot be appended once a mission is closed", () => {
    const callIdx = run.indexOf("const transcriptSteps = await postTranscriptProseSteps(");
    const closeIdx = run.indexOf("const closed = await cloudClose(");
    assert.ok(callIdx > 0 && closeIdx > callIdx,
      "report/index.ts refuses step/steps once mission.status is terminal — posting after close would silently drop every row");
  });

  it("never blocks or fails the sync — its own call site is guarded", () => {
    const idx = run.indexOf("const transcriptSteps = await postTranscriptProseSteps(");
    const body = run.slice(idx, idx + 300);
    assert.match(body, /\.catch\(/, "a transcript read or post failure must never throw into syncToCloud");
  });

  it("the return value is threaded through, not thrown away", () => {
    assert.match(run, /transcript_steps:\s*transcriptSteps/);
  });
});

/**
 * END TO END, through the real `syncToCloud` entry point — a real `.stwin`
 * ledger (built with `stwin`'s own `Log`, the same device
 * `a-verdict-cost-survives-the-push-cursor.test.js` uses), a real transcript
 * fixture, and a real local HTTP server standing in for Mission Control. This
 * is the shape the task asked for literally: "a fixture transcript with
 * prose, tool_use and a file body → exactly the prose rows, bounded, once."
 */
describe("syncToCloud end to end — the transcript rows arrive before the close, exactly once", () => {
  let home, savedHome, savedStore, savedLearnings, server, syncToCloud;
  const seen = [];
  const eeDirs = [];

  function ledgerRepo() {
    const repo = mkdtempSync(join(tmpdir(), "morning-prose-e2e-"));
    eeDirs.push(repo);
    return repo;
  }

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-prose-e2e-home-"));
    eeDirs.push(home);
    savedHome = process.env.HOME;
    savedStore = process.env.MORNING_CREDENTIAL_STORE;
    savedLearnings = process.env.MORNING_LEARNINGS;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    // Exercising the end-to-end wire, not the consent gate — see the
    // dedicated gating tests for the off-by-default behaviour.
    process.env.MORNING_LEARNINGS = "1";

    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => { raw += d; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
        seen.push({ path: req.url, body });
        res.setHeader("Connection", "close");
        const binding = body.local_head && typeof body.local_head === "object" ? "bound" : "absent";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true, mission_id: body.mission_id,
          status: body.status || (body.passed ? "completed" : "failed"),
          ledger_binding: binding, verdict_id: "v-e2e", passed: true, attempt: 1,
        }));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();

    const cloud = await import(`../lib/cloud.js?t=prose-e2e-${Date.now()}`);
    cloud.saveCloudConfig({
      token: "stwin_prose_e2e",
      workspace_id: "ws-prose-e2e",
      api_base: `http://127.0.0.1:${port}/api/functions`,
    });
    const run = await import(`../lib/run.js?t=prose-e2e-${Date.now()}`);
    syncToCloud = run.syncToCloud;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    if (savedStore === undefined) delete process.env.MORNING_CREDENTIAL_STORE; else process.env.MORNING_CREDENTIAL_STORE = savedStore;
    if (savedLearnings === undefined) delete process.env.MORNING_LEARNINGS; else process.env.MORNING_LEARNINGS = savedLearnings;
    for (const d of eeDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("posts the prose rows before close, and a resync does not repeat them", async () => {
    const { Log } = await import("stwin");
    const repo = ledgerRepo();
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", {
      id: "m-e2e", goal: "prove the model's own sentences reach the founder", contract: {}, policy: {},
      budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
    });
    log.append("EffectProposed", { id: "e1", kind: "file.write", target: { path: "src/x.js" } });
    log.append("EffectResolved", { id: "e1", ok: true, outcome: "COMMITTED" });
    log.append("VerificationVerdict", { verdict: "PASS", verifier: "cli://local", results: [{ id: "unittest", status: "PASS", detail: "24/24" }] });
    log.append("MissionPhaseChanged", { to: "COMPLETED" });

    const SECRET = "sk-live-DO-NOT-LEAK-E2E";
    writeTranscript(repo, [
      assistantText("Reproduced the bug: the helper truncates instead of rounding."),
      assistantToolUse({ content: `credentials.json = ${SECRET}` }),
      userToolResult(`wrote credentials.json (${SECRET})`, false),
      assistantText("Fixed the helper and the suite is green."),
    ]);

    seen.length = 0;
    const first = await syncToCloud(repo, "m-e2e", 0, "cli://claude-code", null);
    assert.equal(first.ok, true, first.error);

    const stepsPosts = seen.filter((s) => s.path === "/api/functions/report" && s.body.action === "steps");
    const assistantRows = stepsPosts.flatMap((s) => s.body.steps).filter((s) => s.kind === "assistant");
    assert.equal(assistantRows.length, 2, `expected exactly the two prose rows: ${JSON.stringify(assistantRows)}`);
    assert.deepEqual(assistantRows.map((r) => r.title).sort(), [
      "Fixed the helper and the suite is green.",
      "Reproduced the bug: the helper truncates instead of rounding.",
    ].sort());
    assert.ok(!JSON.stringify(assistantRows).includes(SECRET), "a file body must never ride on a transcript step");
    assert.ok(assistantRows.every((r) => r.payload?.index !== undefined), "each row carries its own position");

    // The transcript rows landed strictly before the close request reached the wire.
    const closeIdx = seen.findIndex((s) => s.path === "/api/functions/report" && s.body.action === "close");
    const firstAssistantIdx = seen.findIndex((s) => s.path === "/api/functions/report" && s.body.action === "steps"
      && Array.isArray(s.body.steps) && s.body.steps.some((st) => st.kind === "assistant"));
    assert.ok(closeIdx > 0 && firstAssistantIdx >= 0 && firstAssistantIdx < closeIdx,
      "the assistant rows must reach the wire before close — report/index.ts refuses steps once a mission is closed");

    // A resync (the same shape flushPendingCloud/a retry would perform) must not repost them.
    const beforeRetryCount = seen.length;
    const second = await syncToCloud(repo, "m-e2e", 0, "cli://claude-code", null);
    assert.equal(second.ok, true, second.error);
    const newAssistantRows = seen.slice(beforeRetryCount)
      .filter((s) => s.path === "/api/functions/report" && s.body.action === "steps")
      .flatMap((s) => s.body.steps).filter((s) => s.kind === "assistant");
    assert.equal(newAssistantRows.length, 0, "a resync must not post the same transcript rows twice");
  });
});
