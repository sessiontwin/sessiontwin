// Another session's sentences are not this employee's steps.
//
// Found 2026-09-28 by audit (F73). With `MORNING_LEARNINGS=1` and no stwin
// transcript in the repo, `transcriptProseSteps` fell back to the NEWEST file
// under `~/.claude/projects/<repo-slug>` — any Claude Code session run in that
// repository, including the founder's own interactive one running beside the
// worker — and `postTranscriptProseSteps` posted its paragraphs to the
// mission's timeline as kind "assistant" steps, with no scope label. The
// skill-read path labels the same fallback "session-fallback: possibly a
// different/concurrent session"; a label would still post the prose. Consent
// was given for the mission's own session, so the fallback is not read for
// steps at all.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { transcriptProseSteps } from "../lib/session-learnings.js";

const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const tmp = (p) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); made.push(d); return d; };

test("prose from a session that is not this mission's never becomes a mission step", () => {
  const home = tmp("prose-home-");
  const repo = tmp("prose-repo-");
  const slug = Array.from(Buffer.from(repo, "utf8"))
    .map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "-"))
    .join("");
  const dir = join(home, ".claude", "projects", slug);
  mkdirSync(dir, { recursive: true });
  // The founder's own interactive session in the same repository.
  writeFileSync(join(dir, "founder-own-session.jsonl"), `${JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "text", text: "Your investor call with Dana is moved to Thursday; the term sheet numbers stay private." }] },
  })}\n`);
  const rows = transcriptProseSteps(repo, { env: { HOME: home, MORNING_LEARNINGS: "1" } });
  assert.deepEqual(rows.map((r) => r.title), [],
    "another session's prose would be posted to the mission timeline as the employee's own steps");
});
