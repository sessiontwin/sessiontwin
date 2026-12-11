// A key store that cannot be read is a refusal, not a stack trace.
//
// THE FINDING (G-5 follow-up). `resolveLedgerHmacKey()` was changed to throw
// `LedgerKeyUnavailableError` instead of `catch { return null }`, so a broken
// key store can no longer silently drop head authentication. That was the right
// fix and it arrived at the user like this:
//
//     $ stwin status
//     file:///…/stwin/src/log.js:166
//         throw new LedgerKeyUnavailableError(ledgerHmacKeyPath(home), err);
//               ^
//     LedgerKeyUnavailableError: ledger HMAC key unavailable (…): EISDIR: …
//         at resolveLedgerHmacKey (file:///…/src/log.js:166:11)
//         at new Log (file:///…/src/log.js:315:9)
//         …
//     Node.js v22.x
//
// R7 says refuse loudly rather than fake quietly, and this is loud. It is also
// the exact shape `the-front-door-refuses-instead-of-crashing.test.js` was
// written about: a product whose pitch is that it refuses legibly, handing the
// operator a Node stack trace on the most ordinary command there is. The
// message already names the three ways out — repair the key store, set
// STWIN_LEDGER_HMAC_KEY, or accept an unkeyed ledger explicitly — and every one
// of them was buried under frames.
//
// It also exited 1, which is this CLI's code for "you used it wrong". Nothing
// was used wrong. A supervisor reading exit codes cannot tell a typo from a key
// store it should stop and escalate, and the second one does not get better by
// retrying.
//
// THE DISTINGUISHING OBSERVABLE (rule 4), on one repository and one command:
//
//                          broken key store            working key store
//   exit code              10  (was: 1, uncaught)      0
//   stack frames           none (was: the throw site)  none
//   stderr                 names the refusal + ways out   silent
//
// Both halves are asserted. Without the working-key-store run this file would
// pass just as hard if `stwin log` refused everything for any reason at all.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { Log, ensureLedgerHmacKeyFile, ledgerHmacKeyPath } from "../../src/log.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** "The ledger key store is broken" — bin/stwin.js EXIT_KEY_UNAVAILABLE. */
const EXIT_KEY_UNAVAILABLE = 10;

/** Frames, internal paths, and the raw class name: what a crash leaks. */
const CRASH = [
  /^\s+at .+:\d+:\d+$/m,
  /node:internal/,
  /LedgerKeyUnavailableError:/,
  /\bthrow new\b/,
];

/**
 * A repository holding a real, signed mission ledger, plus two homes: one whose
 * ledger key store works, one whose key path is a DIRECTORY — standing in for
 * every I/O failure (a permission bit, a full disk, a truncated file) that the
 * old `catch { return null }` swallowed.
 */
function fixture() {
  const good = scratch("stwin-frontkey-home-");
  const key = ensureLedgerHmacKeyFile(good);

  const repo = scratch("stwin-frontkey-repo-");
  const dir = join(repo, ".stwin");
  mkdirSync(dir, { recursive: true });
  const log = new Log(dir, { hmacKey: key });
  log.append("MissionCreated", { goal: "pay the invoice once" });
  assert.equal(log.verifyChain().ok, true, "fixture must start honest");

  const broken = scratch("stwin-frontkey-broken-");
  mkdirSync(ledgerHmacKeyPath(broken), { recursive: true });

  const cli = (home, ...args) => ran(
    "node",
    [CLI, ...args],
    {
      cwd: repo,
      encoding: "utf8",
      env: scrubbedStwinEnv({
        STWIN_REPO: repo,
        HOME: home,
        STWIN_KEY_HOME: scratch("stwin-frontkey-keys-"),
        NO_COLOR: "1",
      }),
    },
    `stwin ${args.join(" ")}`,
  );

  return { repo, dir, good, broken, cli };
}

describe("a broken ledger key refuses at the front door", () => {
  it("`stwin log` names the refusal and exits the key-unavailable code", () => {
    const { good, broken, cli } = fixture();

    // The contrast first: the same repository, the same command, a key store
    // that works. Anything this file asserts below is only interesting because
    // this line exits 0.
    const healthy = cli(good, "log");
    assert.equal(healthy.status, 0,
      `a working key store must read clean:\n${healthy.stdout}${healthy.stderr}`);
    assert.doesNotMatch(healthy.stdout + healthy.stderr, /ledger HMAC key unavailable/);

    const r = cli(broken, "log");
    const out = r.stdout + r.stderr;

    assert.equal(r.status, EXIT_KEY_UNAVAILABLE,
      `expected exit ${EXIT_KEY_UNAVAILABLE}, got ${r.status}\n${out}`);
    assert.match(r.stderr, /✗ ledger HMAC key unavailable/);
    // A refusal names the way out — all three of them, because which one is
    // right depends on facts only the operator has.
    assert.match(r.stderr, /repair the key store/);
    assert.match(r.stderr, /STWIN_LEDGER_HMAC_KEY/);
    assert.match(r.stderr, /STWIN_ALLOW_UNKEYED_LEDGER=1/);
    for (const leak of CRASH) {
      assert.doesNotMatch(out, leak, `a raw exception reached the user\n${out.slice(0, 900)}`);
    }
  });

  it("the same treatment at a command that is not `log`", () => {
    // The catch is at the front door, not inside one command. `log` is the
    // gentlest path in this CLI — it tolerates a damaged ledger on purpose — so
    // proving it there proves the least. `status` opens the ledger the strict
    // way and is the command every hook and script runs.
    const { good, broken, cli } = fixture();

    const r = cli(broken, "status");
    assert.equal(r.status, EXIT_KEY_UNAVAILABLE,
      `expected exit ${EXIT_KEY_UNAVAILABLE}, got ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /✗ ledger HMAC key unavailable/);
    for (const leak of CRASH) {
      assert.doesNotMatch(r.stdout + r.stderr, leak, "a raw exception reached the user");
    }

    // Not vacuous: with a key store that works, this command has nothing to say
    // about keys at all.
    const healthy = cli(good, "status");
    assert.doesNotMatch(healthy.stdout + healthy.stderr, /ledger HMAC key unavailable/);
    assert.notEqual(healthy.status, EXIT_KEY_UNAVAILABLE);
  });

  it("the code is distinguishable from a usage error", () => {
    // The whole reason for a code of its own. `1` already means "you typed
    // something this CLI does not have", and a supervisor that cannot separate
    // the two retries a broken key store forever.
    const { broken, cli } = fixture();

    const usage = cli(broken, "not-a-real-command");
    assert.equal(usage.status, 1, `unknown commands must stay exit 1\n${usage.stderr}`);
    assert.notEqual(usage.status, EXIT_KEY_UNAVAILABLE);

    const help = cli(broken, "--help");
    assert.equal(help.status, 0, "asking for help correctly is not an error");
  });

  it("the refusal is reached before anything is written", () => {
    // A refusal that has already changed the repository is not a refusal — the
    // lesson from finding 14-a, where a refused `start` left a mission behind
    // and bricked the repo. Here the throw happens while the Log is being
    // constructed, so the ledger must be byte-identical afterwards.
    const { dir, broken, cli } = fixture();
    const before = readFileSync(join(dir, "events.jsonl"), "utf8");
    const headBefore = readFileSync(join(dir, "head.json"), "utf8");

    assert.equal(cli(broken, "log").status, EXIT_KEY_UNAVAILABLE);

    assert.equal(readFileSync(join(dir, "events.jsonl"), "utf8"), before,
      "the ledger was written by a command that refused");
    assert.equal(readFileSync(join(dir, "head.json"), "utf8"), headBefore,
      "the head cache was rewritten by a command that refused");
  });
});
