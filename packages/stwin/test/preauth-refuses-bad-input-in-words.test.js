// `stwin preauth` is the unattended-run command: the founder mints an envelope
// before leaving so the night does not stop on a question. It is typed by hand,
// at a shell prompt, late, and it is the command where a typo costs the most.
//
// Two typos crashed it with a stack trace instead of a refusal:
//
//   --covers '{kind:x}'   the shell kept the braces, the quotes on the keys were
//                         forgotten; a bare `JSON.parse` threw `SyntaxError` out
//                         of `cmdPreauth`, and the reader got a Node stack.
//   --ttl abc             `parseDuration` threw `unparseable duration` out of
//                         `cmdPreauth`, again as a stack.
//
// `stwin start` already wraps `parseDuration` (`--budget-wall abc` is refused in
// words), and `parseJsonArg` already exists for exactly the first case. This
// test pins that preauth uses them: the reply starts with `✗`, names the flag
// the operator got wrong, carries no stack frame, and mints nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran, must } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const ANSI = /\x1b\[[0-9;]*m/g;

/** A temp git repo with a started mission, and a temp HOME so nothing reaches the operator's. */
function scaffold() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-preauth-words-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-preauth-words-keys-"));
  const home = mkdtempSync(join(tmpdir(), "stwin-preauth-words-home-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }],
    independence: "required", maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys, HOME: home, NO_COLOR: "1" });
  const opts = { cwd: repo, encoding: "utf8", env };
  must("node", [CLI, "start", "make done.txt exist"], opts, { what: "stwin start" });
  return {
    repo,
    cli: (...args) => ran("node", [CLI, ...args], opts, `stwin ${args.join(" ")}`),
    issued: () => {
      const p = join(repo, ".stwin", "events.jsonl");
      if (!existsSync(p)) return 0;
      return readFileSync(p, "utf8").split("\n").filter(Boolean)
        .map((l) => JSON.parse(l)).filter((e) => e.type === "PreauthorizationIssued").length;
    },
    cleanup: () => { for (const d of [repo, keys, home]) rmSync(d, { recursive: true, force: true }); },
  };
}

/** A refusal in words: nonzero, no stack, starts with ✗, names the flag. */
function refusedInWords(r, flagName, what) {
  const err = (r.stderr || "").replace(ANSI, "");
  const out = (r.stdout || "").replace(ANSI, "") + err;
  assert.notEqual(r.status, 0, `${what}: exited 0 — the bad input was accepted\n${out.slice(0, 600)}`);
  assert.doesNotMatch(out, /SyntaxError/, `${what}: a SyntaxError reached the operator\n${out.slice(0, 900)}`);
  assert.doesNotMatch(out, /at Object\.cmdPreauth/, `${what}: a stack frame reached the operator\n${out.slice(0, 900)}`);
  assert.doesNotMatch(out, /\n\s+at /, `${what}: a stack trace reached the operator\n${out.slice(0, 900)}`);
  assert.match(err.trimStart(), /^✗/, `${what}: stderr does not start with ✗\n${err.slice(0, 600)}`);
  assert.ok(err.includes(flagName), `${what}: the refusal does not name ${flagName}\n${err.slice(0, 600)}`);
}

test("preauth --covers that is not JSON is refused in words, naming --covers", () => {
  const m = scaffold();
  try {
    const r = m.cli("preauth", "--covers", "{kind:x}");
    refusedInWords(r, "--covers", "stwin preauth --covers '{kind:x}'");
    assert.equal(m.issued(), 0, "an envelope was minted from unreadable --covers");
  } finally { m.cleanup(); }
});

test("preauth --ttl that is not a duration is refused in words, naming --ttl", () => {
  const m = scaffold();
  try {
    const r = m.cli("preauth", "--covers", '{"kind":{"eq":"file.write"}}', "--ttl", "abc");
    refusedInWords(r, "--ttl", "stwin preauth --ttl abc");
    assert.equal(m.issued(), 0, "an envelope was minted with an unreadable --ttl");
  } finally { m.cleanup(); }
});

// The two guards that were already there must survive the rewrite: an empty
// matcher is refused, and a valid envelope is still minted. Without the second,
// a change that refused every --covers would turn this file green.
test("preauth still refuses an empty --covers, and still mints a valid envelope", () => {
  const m = scaffold();
  try {
    const empty = m.cli("preauth", "--covers", "{}");
    refusedInWords(empty, "--covers", "stwin preauth --covers '{}'");
    assert.match(empty.stderr.replace(ANSI, ""), /at least one condition/,
      "the no-condition refusal lost its reason");
    assert.equal(m.issued(), 0, "an empty matcher was minted");

    const ok = m.cli("preauth", "--covers", '{"kind":{"eq":"file.write"}}', "--ttl", "2h");
    assert.equal(ok.status, 0, `a valid envelope was refused:\n${ok.stdout}${ok.stderr}`);
    assert.equal(m.issued(), 1, "a valid preauth did not mint exactly one envelope");
  } finally { m.cleanup(); }
});
