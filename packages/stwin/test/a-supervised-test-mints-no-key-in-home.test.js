// A supervised test mints no key in the home of whoever runs it.
//
// test/supervise.test.js builds a real mission and launches a real participant
// (test/fixtures/participant.js) that calls the real CLI. Each mission mints a
// capability key and a sidecar into `keyStoreDir()` (src/keys.js), and the Log
// it writes resolves `~/.stwin/keys/ledger-hmac` (src/log.js). Until this file
// existed the scaffold fenced that with `STWIN_KEY_HOME` in the adapter's env,
// and the runtime strips exactly that name from an adapter's env
// (src/participant-isolate.js, PARTICIPANT_FORBIDDEN_ENV and
// RUNTIME_CONTROLLED_ENV), so the fence never reached the child. Every run wrote
// its pairs into the real `$HOME/.stwin/keys` of the person running the suite —
// on the founder's machine 2,892 files and 315 MB, measured 2026-10-09 by the
// lane brief, not by this file.
//
// What this measures: one supervised mission from that file, run in a child
// whose HOME is a fresh temp directory, leaves NOTHING under
// `<that HOME>/.stwin/keys`. It never lists or reads the real `~/.stwin/keys`.
//
// The first test is the harness proof (CLAUDE.md rule 4): the same counter, over
// the same kind of temp HOME, does see a key when a child resolves the default
// key home. Without it, "zero files" would pass hardest when HOME did not reach
// the child at all.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const STWIN_ROOT = join(HERE, "..");
const SUPERVISE_TEST = join(HERE, "supervise.test.js");
const LOG_MODULE = join(STWIN_ROOT, "src", "log.js");

/** Every regular file under `<home>/.stwin/keys`, as relative names. */
function filesUnderKeys(home) {
  const dir = join(home, ".stwin", "keys");
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d, rel) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r); else out.push(r);
    }
  };
  walk(dir, "");
  return out;
}

/** The environment of a child that must not escape its temp HOME. */
function childEnv(home) {
  const env = { ...process.env, HOME: home };
  // Any key-home or ledger-key pointer inherited from the runner would move the
  // write somewhere this file does not look, and the zero would mean nothing.
  for (const k of ["STWIN_KEY_HOME", "STWIN_LEDGER_HMAC_KEY", "STWIN_ALLOW_UNKEYED_LEDGER", "NODE_TEST_CONTEXT"]) delete env[k];
  env.STWIN_ALLOW_SAME_UID_PARTICIPANT = "1";
  env.STWIN_PARTICIPANT_SAME_UID = "1";
  return env;
}

test("HARNESS PROOF — the counter sees a key a child writes under its temp HOME", () => {
  const home = mkdtempSync(join(tmpdir(), "stwin-keyfence-proof-"));
  const ledgerDir = mkdtempSync(join(tmpdir(), "stwin-keyfence-proof-ledger-"));
  try {
    const r = spawnSync(process.execPath, [
      "--input-type=module", "-e",
      `const { Log } = await import(${JSON.stringify(LOG_MODULE)}); new Log(${JSON.stringify(ledgerDir)});`,
    ], { env: childEnv(home), encoding: "utf8" });
    assert.equal(r.status, 0, `the proof child failed: ${r.stderr}`);
    assert.ok(filesUnderKeys(home).length > 0,
      "HARNESS: a child that resolves the default key home wrote nothing under its temp HOME, " +
      "so HOME does not reach it and a zero below would prove nothing");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(ledgerDir, { recursive: true, force: true });
  }
});

// supervise.test.js builds a ledger in two places, and each must carry the
// fence: `scaffold()` (a Log in this process, plus a participant child whose
// HOME is the adapter env's) and `crossProcessScaffold()` (a Log in this
// process only). One test from each is run below. Running only the first, as
// this file once did, left a mutant that drops `{ home }` from the second Log
// green — that Log then signs with `<runner's HOME>/.stwin/keys/ledger-hmac`.
const FENCED_TESTS = [
  // scaffold(): the supervised mission, participant child and all.
  "work, verification and completion happen with nobody watching",
  // crossProcessScaffold(): both of its tests.
  "a baseline captured before the plant still catches it",
  "built the way `stwin resume`'s next `stwin run` builds one, does not",
];

/** A pattern that matches exactly this string, for --test-name-pattern. */
const literal = (s) => `/^(.* )?${s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`;

test("supervised missions from test/supervise.test.js leave no key under HOME", () => {
  const home = mkdtempSync(join(tmpdir(), "stwin-keyfence-home-"));
  try {
    const r = spawnSync(process.execPath, [
      "--test", "--test-reporter=tap",
      ...FENCED_TESTS.map((t) => `--test-name-pattern=${literal(t)}`),
      SUPERVISE_TEST,
    ], { cwd: STWIN_ROOT, env: childEnv(home), encoding: "utf8", timeout: 280_000 });
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    // The key count first: a fence dropped on one side only also splits the
    // ledger's signing key between this process and the participant, and the
    // mission then fails — the count names the real cause, the status below
    // would only name its symptom.
    const left = filesUnderKeys(home);
    assert.deepEqual(left, [],
      `a supervised test wrote ${left.length} file(s) into <HOME>/.stwin/keys — on a real machine that ` +
      `is the operator's own key store: ${left.slice(0, 10).join(", ")}`);
    // The missions ran, and passed — a zero over a run that never launched the
    // participant, or never built the second ledger, is the vacuous green this
    // file exists to refuse.
    assert.equal(r.status, 0, `a supervised test failed in the child:\n${out.slice(-3000)}`);
    assert.match(out, new RegExp(`^# pass ${FENCED_TESTS.length}$`, "m"),
      `expected exactly ${FENCED_TESTS.length} supervised tests to run and pass:\n${out.slice(-3000)}`);
    for (const t of FENCED_TESTS)
      assert.ok(out.split("\n").some((l) => /^\s*ok \d+ - /.test(l) && l.includes(t)),
        `the child never passed "${t}", so its scaffold was not measured:\n${out.slice(-3000)}`);
    assert.match(out, /^# fail 0$/m);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
