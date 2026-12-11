// SEC-03. AN ANSWER COUNTS AS HUMAN ONLY WITH EVIDENCE OF A PERSON.
//
// `stwin decide <id> --approve` wrote `author: "human"` for any caller, and a
// human answer is Twin precedent (MIN_SUPPORT) and cross-mission memory
// (`.stwin` precedent store). So any ungoverned same-UID process could approve
// a queued decision AND teach the Twin to approve the next ones, with the
// ledger saying a person did it.
//
// Distinguishing observable: the `author` on DecisionResolved, and whether the
// precedent store gained a line, for a decide spawned with a pipe as stdin.
// Broken: "human", +1 line. Fixed: "unverified", +0 lines — while the same
// command typed at a terminal is still "human", +1 line (the founder's flow),
// and `--relayed-from plane` (the morning bridge) is "plane-relay", +0 lines.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startedMission } from "../helpers/mission.js";
import { atTerminal } from "../helpers/at-a-terminal.js";
import { storePath } from "../../src/precedent.js";
import { fold } from "../../src/state.js";
import { preferences } from "../../src/twin.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

function queue(m, key) {
  const spec = { kind: "shell.run", target: { command: "echo hello" }, idempotencyKey: key };
  m.must(["effect", "propose", JSON.stringify(spec)], { what: `propose ${key}`, expect: 4 });
  const resolved = new Set(m.events().filter((e) => e.type === "DecisionResolved").map((e) => e.payload.id));
  const id = m.events().filter((e) => e.type === "DecisionQueued" && !resolved.has(e.payload.id)).map((e) => e.payload.id)[0];
  assert.ok(id, `harness failure — ${key} queued no decision`);
  return id;
}
const storeLines = (m) => (existsSync(storePath(m.repo)) ? readFileSync(storePath(m.repo), "utf8").split("\n").filter(Boolean).length : 0);
const resolution = (m, id) => m.events().find((e) => e.type === "DecisionResolved" && e.payload.id === id)?.payload;

describe("SEC-03 — who answered a decision", () => {
  test("THE DEFECT: a decide with no terminal is recorded as unverified, and is not precedent", () => {
    const m = startedMission({ prefix: "stwin-decide-script-" });
    try {
      const id = queue(m, "k1");
      const before = storeLines(m);
      const attended = m.count("HumanInput");
      const r = m.must(["decide", id, "--approve"], { what: "stwin decide (no tty)" });
      assert.equal(resolution(m, id)?.choice, "approve", "the answer is still applied");
      assert.equal(resolution(m, id)?.author, "unverified", `a pipe is not a person: ${JSON.stringify(resolution(m, id))}`);
      assert.equal(storeLines(m), before, "an unverified answer reached the Twin's precedent store");
      assert.equal(m.count("HumanInput"), attended, "an unverified answer marked the mission attended");
      assert.match(r.stdout + r.stderr, /unverified/);
    } finally { m.cleanup(); }
  });

  test("the Twin learns nothing from three unverified approvals", () => {
    const m = startedMission({ prefix: "stwin-decide-twin-" });
    try {
      for (const k of ["a1", "a2", "a3"]) m.must(["decide", queue(m, k), "--approve"], { what: "stwin decide" });
      const ev = m.events();
      const prefs = preferences(fold(ev), ev, m.repo);
      assert.equal([...prefs.values()].reduce((n, p) => n + p.total, 0), 0, "unverified answers were counted as precedent");
    } finally { m.cleanup(); }
  });

  test("the founder's flow: at a terminal, typing the choice back, the answer is human and is precedent", () => {
    const m = startedMission({ prefix: "stwin-decide-tty-" });
    try {
      const id = queue(m, "k1");
      const before = storeLines(m);
      const r = atTerminal("approve", "node", [CLI, "decide", id, "--approve", "--why", "fine"], { cwd: m.repo, env: m.env });
      assert.equal(r.status, 0, `decide at a terminal failed:\n${r.stdout}`);
      assert.match(r.stdout, /type "approve" to confirm/);
      assert.equal(resolution(m, id)?.author, "human", JSON.stringify(resolution(m, id)));
      assert.equal(resolution(m, id)?.rationale, "fine");
      assert.equal(storeLines(m), before + 1, "a human answer must still become precedent");
      const ev = m.events();
      assert.equal([...preferences(fold(ev), ev, m.repo).values()].reduce((n, p) => n + p.total, 0), 1);
    } finally { m.cleanup(); }
  });

  test("at a terminal, anything but the choice cancels and records nothing", () => {
    const m = startedMission({ prefix: "stwin-decide-cancel-" });
    try {
      const id = queue(m, "k1");
      const r = atTerminal("y", "node", [CLI, "decide", id, "--approve"], { cwd: m.repo, env: m.env });
      assert.notEqual(r.status, 0, `an unconfirmed answer was accepted:\n${r.stdout}`);
      assert.match(r.stdout, /not confirmed/);
      assert.equal(resolution(m, id), undefined, "a cancelled answer reached the ledger");
    } finally { m.cleanup(); }
  });

  test("the plane bridge: --relayed-from plane is labelled for where it came from, and is not precedent", () => {
    const m = startedMission({ prefix: "stwin-decide-plane-" });
    try {
      const id = queue(m, "k1");
      const before = storeLines(m);
      const attended = m.count("HumanInput");
      m.must(["decide", id, "--deny", "--relayed-from", "plane", "--why", "answered in SessionTwin"], { what: "stwin decide relayed" });
      assert.equal(resolution(m, id)?.author, "plane-relay");
      // Documented in cmdDecide: a plane answer marks the mission attended,
      // labelled with its author; it is never precedent.
      assert.equal(m.count("HumanInput"), attended + 1);
      assert.equal(m.events().filter((e) => e.type === "HumanInput").pop()?.payload?.author, "plane-relay");
      assert.equal(resolution(m, id)?.choice, "deny");
      assert.equal(storeLines(m), before);
    } finally { m.cleanup(); }
  });

  test("an unknown relay source is refused, not read as human", () => {
    const m = startedMission({ prefix: "stwin-decide-relay-bad-" });
    try {
      const id = queue(m, "k1");
      for (const src of ["human", "founder", ""]) {
        const r = m.cli("decide", id, "--approve", "--relayed-from", src);
        assert.equal(r.status, 1, `--relayed-from ${JSON.stringify(src)} was accepted:\n${r.stdout}${r.stderr}`);
        assert.match(r.stdout + r.stderr, /not a relay this runtime knows/);
      }
      assert.equal(resolution(m, id), undefined);
    } finally { m.cleanup(); }
  });
});
