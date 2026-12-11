/**
 * AUTHORIZED, AND UNRESOLVABLE BY CONSTRUCTION.
 *
 * `DEFAULT_TTL_SECONDS` was the literal `300`. `DEFAULT_COMMAND_TIMEOUT_MS` is
 * `600_000`. `bin/stwin.js:1024` mints with no explicit ttl, so it takes the
 * default. A governed command was therefore allowed to run FIVE MINUTES PAST THE
 * EXPIRY OF ITS OWN CREDENTIAL.
 *
 * The failure is not a refusal, which would at least be honest. `post-tool.mjs`
 * retries the resolve up to `MAX_RESOLVE_ATTEMPTS` (10) against a token that
 * CANNOT un-expire — ten guaranteed failures — and the effect is left live with
 * no verdict, which is exactly what `stwin status` and the morning review exist
 * to surface.
 *
 * `command.js` had already written this lesson about ITSELF: its own default was
 * 120s while `verify.js` allowed 600s, "and the two sites must resolve together,
 * because fixing one leaves the other rejecting work the fixed one would
 * accept." That fix unified the two timeouts and left this third number behind.
 *
 * WHAT IS NOT GIVEN UP, and it is why this is a derivation rather than a
 * loosening: the seconds were never the security boundary. A capability is bound
 * to ONE effect id and ONE scope, and `verify()` refuses a token minted for a
 * different effect before it ever looks at the clock. Those tests are here too.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { mint, verify, DEFAULT_TTL_SECONDS, ttlForEffect } from "../../src/capability.js";
import { DEFAULT_COMMAND_TIMEOUT_MS } from "../../src/command.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SECRET = "s".repeat(64);
const effect = (id = "ef_1") => ({ id, kind: "shell.run", target: { command: "npm test" } });

describe("the credential outlives the command it authorises", () => {
  for (const kind of ["shell.run", "test.run", "build.run", "pkg.install"]) {
    test(`${kind} gets a credential that survives its own command`, () => {
      assert.ok(
        ttlForEffect({ kind }) > DEFAULT_COMMAND_TIMEOUT_MS / 1000,
        `${kind} gets ${ttlForEffect({ kind })}s against a ${DEFAULT_COMMAND_TIMEOUT_MS / 1000}s command — `
        + "it may run past the expiry of its own credential, and then ten retries fail",
      );
    });
  }

  test("THE DEFAULT IS NOT RAISED — a capability is still not a session", () => {
    // `test/capability.test.js` pins this under that exact heading. A first
    // attempt at this fix widened the global default, and that guard caught it.
    assert.ok(DEFAULT_TTL_SECONDS <= 300);
    for (const kind of ["file.write", "vcs.commit", "deploy", "email.send", "http.request"]) {
      assert.equal(ttlForEffect({ kind }), DEFAULT_TTL_SECONDS,
        `${kind} does not run a command and must keep the short window`);
    }
    assert.equal(ttlForEffect({}), DEFAULT_TTL_SECONDS, "an unknown kind must not get the long window");
    assert.equal(ttlForEffect(undefined), DEFAULT_TTL_SECONDS);
  });

  test("it is DERIVED from that budget, not a number someone picked", () => {
    // If the command budget moves, this must move with it. A hard-coded 660
    // would silently reintroduce the gap the day 600_000 changes.
    const src = readFileSync(join(HERE, "..", "..", "src", "capability.js"), "utf8");
    assert.match(src, /DEFAULT_COMMAND_TIMEOUT_MS \/ 1000/,
      "the TTL is a literal again — the two numbers can drift apart");
    assert.match(src, /import \{[^}]*DEFAULT_COMMAND_TIMEOUT_MS[^}]*\} from "\.\/command\.js"/);
  });

  test("and there is a margin for presenting it AFTER the command finishes", () => {
    const margin = ttlForEffect({ kind: "shell.run" }) - DEFAULT_COMMAND_TIMEOUT_MS / 1000;
    assert.ok(margin >= 30, `margin is ${margin}s — the hook resolves after the command returns`);
  });
});

describe("the window a token is actually valid for", () => {
  test("a capability minted now is still valid deep into a long command", () => {
    const cap = mint(SECRET, effect(), { ttlSeconds: ttlForEffect(effect()) });
    const alive = new Date(cap.expiresAt).getTime() - Date.now();
    assert.ok(
      alive > DEFAULT_COMMAND_TIMEOUT_MS,
      `a freshly minted capability dies ${Math.round((DEFAULT_COMMAND_TIMEOUT_MS - alive) / 1000)}s `
      + "before the command it authorises is even allowed to time out",
    );
  });

  test("an explicit shorter ttl is still honoured — this raises no floor", () => {
    const cap = mint(SECRET, effect(), { ttlSeconds: 5 });
    const alive = new Date(cap.expiresAt).getTime() - Date.now();
    assert.ok(alive <= 5000 + 1000 && alive > 0, `explicit ttl ignored: ${alive}ms`);
  });
});

describe("what the TTL was never the boundary for — unchanged", () => {
  test("a token for one effect does not authorise another", () => {
    const cap = mint(SECRET, effect("ef_a"));
    const r = verify(SECRET, cap.token, effect("ef_b"));
    assert.equal(r.ok, false);
    assert.match(r.reason, /capability is for ef_a/);
  });

  test("a token for one command does not authorise a different one", () => {
    const cap = mint(SECRET, effect());
    const other = { id: "ef_1", kind: "shell.run", target: { command: "rm -rf /" } };
    assert.equal(verify(SECRET, cap.token, other).ok, false,
      "the scope is not checked — a longer TTL would now be a real widening");
  });

  test("a token signed with another secret is refused", () => {
    const cap = mint(SECRET, effect());
    assert.equal(verify("x".repeat(64), cap.token, effect()).ok, false);
  });

  test("an EXPIRED token is still refused — the clock still exists", () => {
    const cap = mint(SECRET, effect(), { ttlSeconds: -1 });
    const r = verify(SECRET, cap.token, effect());
    assert.equal(r.ok, false);
    assert.match(r.reason, /expired/);
  });

  test("and a valid one is accepted, or this test file proves nothing", () => {
    const cap = mint(SECRET, effect());
    assert.equal(verify(SECRET, cap.token, effect()).ok, true);
  });
});

describe("the retry that made it expensive", () => {
  test("the mint site actually asks for it — otherwise none of this reaches a run", () => {
    const bin = readFileSync(join(HERE, "..", "..", "bin", "stwin.js"), "utf8");
    assert.match(bin, /mint\(missionSecret\(\), effect, \{ ttlSeconds: ttlForEffect\(effect\) \}\)/,
      "the CLI mints with the bare default again, and the derivation never applies to anything");
  });

  test("the hook really does retry ten times", () => {
    const hook = readFileSync(join(HERE, "..", "..", "hooks", "post-tool.mjs"), "utf8");
    assert.match(hook, /MAX_RESOLVE_ATTEMPTS = 10/,
      "the retry bound moved — the cost of an unexpirable token changed with it");
  });
});
