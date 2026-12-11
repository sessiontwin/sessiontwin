/**
 * AN SSHPASS PASSWORD AFTER A SHELL LINE CONTINUATION IS MASKED.
 *
 * Audit v2 M8, seventh round (2026-10-21). The round-six verifier: the
 * free-text sshpass row stopped at the newline, so
 *
 *   sshpass -P Password: \
 *     -p HUNTER2 ssh host
 *
 * — one command to the shell, which deletes the backslash and the newline —
 * crossed the close with HUNTER2 in it: the sshpass row never saw `-p`, and
 * the name row masked the backslash instead. lib/ledger.js now reads a
 * backslash-newline (`\` LF, or `\` CR LF) as the shell does: blank between
 * words, a join inside one.
 *
 * Observable: the bytes `cloudClose` posts to a stubbed plane. Broken: a
 * planted password is in them. Healthy: none is, and the controls — a next
 * line that is a new command with its own `-p 22`, a backslash that does not
 * end a line — cross unchanged.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TARGETS = [
  "sshpass -P Password: \\\n  -p PLANTEDC01 ssh host",
  "sshpass -P Password: \\\r\n  -p PLANTEDC02 ssh host",
  "sshpass -v \\\n -p PLANTEDC03 \\\n ssh -p 22 host",
  "sshpass -p\\\nPLANTEDC04 ssh host",
  "sshpass \\\n  -d 3 \\\n  -P 'Pass word:' \\\n  -vp PLANTEDC05 ssh host",
];
/** [text, what must cross] — no password in any; each must cross as it is. */
const CONTROLS = [
  ["sshpass -f /run/pw ssh host\n-p 22 is the next line's port", "sshpass -f /run/pw ssh host\n-p 22 is the next line's port"],
  ["sshpass -e \\\n  ssh -p 2222 deploy@host", "sshpass -e \\\n  ssh -p 2222 deploy@host"],
  ["echo a\\b sshpass -e ssh h", "echo a\\b sshpass -e ssh h"],
];
const PLANTED = TARGETS.join("\n").match(/PLANTEDC\d\d/g);

describe("an sshpass password after a shell line continuation is masked", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-sshpass-continuation-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-sshpass-continuation-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_continuation_fixture", workspace_id: "ws-continuation", api_base: "https://example.test/api/functions" });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("no password crosses after a backslash-newline, and the controls cross unchanged", async () => {
    assert.equal(PLANTED.length, TARGETS.length, "HARNESS: a target plants no password");
    posted.length = 0;
    const r = await cloudClose("m-continuation", {
      passed: false, status: "failed",
      runtime_snapshot: { schema: "stwin.report.v1", targets: TARGETS, controls: CONTROLS.map(([t]) => t) },
    });
    assert.equal(r.ok, true, `HARNESS: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "HARNESS: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "HARNESS: what reached the plane was not the close");
    const snap = posted[0].runtime_snapshot;
    assert.ok(Array.isArray(snap?.targets) && snap.targets.length === TARGETS.length, `HARNESS: the targets did not cross as a list: ${JSON.stringify(snap)}`);
    const wire = JSON.stringify(posted[0]);
    const leaked = PLANTED.filter((p) => wire.includes(p));
    assert.deepEqual(leaked, [], `crossed the wire in the close: ${leaked.join(", ")}\n${JSON.stringify(snap.targets, null, 1)}`);
    assert.deepEqual(snap.controls, CONTROLS.map(([, want]) => want));
  });
});
