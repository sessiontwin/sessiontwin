// A capability is the difference between policy and control. These tests
// defend the property that makes it worth having: you cannot record an outcome
// for an effect you were never authorised to perform.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { mint, verify, newSecret, PROVIDERS, CapabilityError, DEFAULT_TTL_SECONDS,
         loadBrokers, brokerFor, exchange, REPO_AUTHORED } from "../src/capability.js";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scratch } from "./helpers/scratch.js";

const effect = (over = {}) => ({ id: "ef_abc123", kind: "file.write", target: { path: "a.py" }, ...over });

describe("minting", () => {
  test("a token is bound to one effect and one scope", () => {
    const s = newSecret();
    const c = mint(s, effect());
    assert.match(c.token, /^cap_local\./);
    assert.equal(c.provider, "local");
    assert.equal(verify(s, c.token, effect()).ok, true);
  });

  test("two mints of the same effect are not interchangeable with a different scope", () => {
    const s = newSecret();
    const c = mint(s, effect());
    assert.equal(verify(s, c.token, effect({ target: { path: "b.py" } })).ok, false);
  });

  test("a provider we have not implemented refuses rather than pretending", () => {
    const s = newSecret();
    assert.throws(() => mint(s, effect(), { provider: "github-app" }), CapabilityError);
    assert.throws(() => mint(s, effect(), { provider: "github-app" }), /declared but not implemented/);
  });

  test("an unknown provider is refused by name", () => {
    assert.throws(() => mint(newSecret(), effect(), { provider: "wishful" }), /unknown capability provider/);
  });

  test("the provider table says plainly which ones grant real custody", () => {
    assert.equal(PROVIDERS.local.implemented, true);
    assert.equal(PROVIDERS["github-app"].implemented, false);
    assert.equal(PROVIDERS["aws-sts"].implemented, false);
    for (const p of Object.values(PROVIDERS)) assert.ok(p.grants, `${p.id} does not say what it grants`);
  });

  test("the default lifetime is short — a capability is not a session", () => {
    assert.ok(DEFAULT_TTL_SECONDS <= 300);
  });
});

describe("verification fails closed on every axis", () => {
  test("a token minted for another effect is refused", () => {
    const s = newSecret();
    const c = mint(s, effect());
    const r = verify(s, c.token, effect({ id: "ef_other" }));
    assert.equal(r.ok, false);
    assert.match(r.reason, /is for ef_abc123, not ef_other/);
  });

  test("a token from a different mission's secret is refused", () => {
    const c = mint(newSecret(), effect());
    assert.equal(verify(newSecret(), c.token, effect()).ok, false);
  });

  test("an expired token is refused, and says when it expired", () => {
    const s = newSecret();
    const c = mint(s, effect(), { ttlSeconds: -1 });
    const r = verify(s, c.token, effect());
    assert.equal(r.ok, false);
    assert.match(r.reason, /expired at/);
  });

  test("a tampered signature is refused", () => {
    const s = newSecret();
    const c = mint(s, effect());
    const bad = c.token.slice(0, -4) + "0000";
    assert.equal(verify(s, bad, effect()).ok, false);
  });

  test("a forged expiry does not extend the token", () => {
    const s = newSecret();
    const c = mint(s, effect(), { ttlSeconds: 1 });
    const [prefix, id, , mac] = c.token.slice(4).split(".");
    const forged = `cap_${prefix}.${id}.${Date.now() + 9e9}.${mac}`;
    assert.equal(verify(s, forged, effect()).ok, false);
  });

  test("garbage is refused by shape rather than by exception", () => {
    const s = newSecret();
    for (const junk of ["", "hello", "cap_", "cap_a.b", null, undefined, 42]) {
      const r = verify(s, junk, effect());
      assert.equal(r.ok, false, `accepted ${JSON.stringify(junk)}`);
      assert.ok(r.reason, "a refusal must say why");
    }
  });

  test("every refusal is actionable — no bare 'invalid capability'", () => {
    const s = newSecret();
    const reasons = [
      verify(s, "nonsense", effect()).reason,
      verify(s, mint(s, effect()).token, effect({ id: "ef_x" })).reason,
      verify(s, mint(s, effect(), { ttlSeconds: -1 }).token, effect()).reason,
    ];
    for (const r of reasons) assert.ok(r.length > 15 && !/^invalid/i.test(r), `unhelpful reason: ${r}`);
  });
});

describe("credential custody, delegated to a command", () => {
  const repoWith = (cfg) => {
    const d = scratch("stwin-brk-");
    if (cfg) writeFileSync(join(d, "capability.json"), JSON.stringify(cfg));
    return d;
  };

  test("a repository with no broker configuration declares none", () => {
    assert.deepEqual(loadBrokers(repoWith(null)), []);
  });

  test("a broker without a command is rejected at load, not at 3am", () => {
    assert.throws(() => loadBrokers(repoWith({ providers: [{ id: "x", type: "exec" }] })), /no command/);
  });

  test("an unimplemented broker type is rejected at load", () => {
    assert.throws(() => loadBrokers(repoWith({ providers: [{ id: "x", type: "magic", command: "true" }] })), /only type "exec"/);
  });

  test("the first matching broker wins, and a non-matching one is not consulted", () => {
    const brokers = [
      { id: "vcs", type: "exec", command: "true", for: { kind: { glob: "vcs.*" } } },
      { id: "any", type: "exec", command: "true" },
    ];
    assert.equal(brokerFor(brokers, { kind: "vcs.push", target: {} }).id, "vcs");
    assert.equal(brokerFor(brokers, { kind: "file.write", target: {} }).id, "any", "a broker with no `for` matches everything");
    assert.equal(brokerFor([brokers[0]], { kind: "file.write", target: {} }), null);
  });

  test("the runtime runs the exchange and gets a real credential back", () => {
    const r = exchange({ id: "stub", type: "exec", command: "echo ghs_abc123" }, { kind: "vcs.push", target: {} });
    assert.equal(r.credential, "ghs_abc123");
    assert.ok(new Date(r.audit.expiresAt) > new Date());
  });

  test("the auditable half carries a digest, never the credential", () => {
    const r = exchange({ id: "stub", type: "exec", command: "echo secret_value" }, { kind: "x", target: {} });
    assert.ok(!JSON.stringify(r.audit).includes("secret_value"),
      "an append-only log containing live credentials is a liability");
    assert.equal(r.audit.digest.length, 12);
  });

  test("the same credential digests identically, so reuse is provable without exposure", () => {
    const a = exchange({ id: "s", type: "exec", command: "echo same" }, { kind: "x", target: {} });
    const b = exchange({ id: "s", type: "exec", command: "echo same" }, { kind: "x", target: {} });
    assert.equal(a.audit.digest, b.audit.digest);
  });

  test("the effect is described to the command, so one broker can scope by target", () => {
    const r = exchange({ id: "s", type: "exec", command: "printenv STWIN_EFFECT_KIND" },
                       { kind: "vcs.push", target: { remote: "origin" } });
    assert.equal(r.credential, "vcs.push");
  });

  test("a failed exchange is a refusal, not a warning", () => {
    assert.throws(() => exchange({ id: "bad", type: "exec", command: "false" }, { kind: "x", target: {} }),
                  /broker bad failed \(exit 1\)/);
  });

  test("a broker that prints nothing has not granted anything", () => {
    assert.throws(() => exchange({ id: "quiet", type: "exec", command: "true" }, { kind: "x", target: {} }), /returned nothing/);
  });

  test("a hanging broker times out rather than stalling the mission", () => {
    assert.throws(() => exchange({ id: "slow", type: "exec", command: "sleep 5" }, { kind: "x", target: {} }, { timeoutMs: 80 }),
                  /did not complete/);
  });

  test("exec is implemented; the first-party integrations still are not", () => {
    assert.equal(PROVIDERS.exec.implemented, true);
    assert.equal(PROVIDERS["github-app"].implemented, false);
  });
});

// ── ADDED with G-5 ───────────────────────────────────────────────────────────
//
// The attack corpus lives in test/attack/a-broker-is-not-a-shell.test.js. What
// is here is the one property that file cannot state: that the rule which ADMITS
// a broker command and the rule which RUNS it are the same rule.
//
// `loadBrokers` validates by handing the command to `runCommand` with an
// injected `spawn` that runs nothing and reading only `refused`; `exchange`
// hands the same command to the same function for real. Two seams, one rule —
// and the failure mode worth a test is not that either is wrong today, it is
// that they drift, leaving a command the loader admits and the executor refuses
// (a broker that dies at 3am having passed every check) or, far worse, a command
// the loader refuses and the executor would have run.
describe("the loader and the executor cannot drift apart", () => {
  const fileWith = (command) => {
    const d = scratch("stwin-brk-drift-");
    writeFileSync(join(d, "capability.json"), JSON.stringify({
      providers: [{ id: "b", type: "exec", command, for: { kind: { glob: "vcs.*" } } }],
    }));
    return d;
  };
  const ef = { id: "ef_1", kind: "vcs.push", target: {} };

  // Each entry is executed BOTH ways below. `admitted` is the distinguishing
  // observable — a command is either accepted by both seams or refused by both,
  // and no entry may be accepted by one and refused by the other.
  const CASES = [
    ["echo ghs_ok", true],
    ["printenv STWIN_EFFECT_KIND", true],
    ["echo a; touch /tmp/stwin-should-not-exist", false],
    ["sh -c 'echo x'", false],
    ["./tools/mint", false],
    ["echo a && echo b", false],
    ["echo $HOME", false],
  ];

  for (const [command, admitted] of CASES) {
    test(`${JSON.stringify(command)} is ${admitted ? "admitted" : "refused"} by both seams`, () => {
      let loaded = null;
      try { loaded = loadBrokers(fileWith(command))[0]; }
      catch (err) {
        assert.ok(err instanceof CapabilityError, `the loader crashed rather than refusing: ${err.message}`);
        assert.equal(admitted, false, `the loader refused a command it should admit: ${err.message}`);
      }
      assert.equal(loaded !== null, admitted, "the loader disagreed with this case");
      if (!admitted) return;

      // Admitted by the loader — so the executor must run it, not refuse it.
      const r = exchange(loaded, ef);
      assert.ok(r.credential, "the executor refused a command the loader admitted");
      assert.equal(r.audit.mode, "argv", "no path here may reach a shell");
    });
  }

  // Commands the loader would refuse, smuggled straight to the executor with the
  // repository mark on them — the only way to ask the execution seam its own
  // question, and the reason the mark is exported. If the loader's checks were
  // deleted tomorrow, these are the guards still standing.
  //
  // One case per guard, because they are three separate wires and a single case
  // would prove only whichever fires first.
  const smuggle = (command, scope = { kind: { glob: "vcs.*" } }) => Object.assign(
    { id: "b", type: "exec", command, ...(scope ? { for: scope } : {}) },
    { [REPO_AUTHORED]: { file: "capability.json", digest: "000000000000" } },
  );

  test("execution seam, guard 1 of 3 — an unscoped repository broker is refused", () => {
    assert.throws(() => exchange(smuggle("echo x", null), ef), CapabilityError);
    assert.throws(() => exchange(smuggle("echo x", null), ef), /must name the effect kinds it serves/);
  });

  test("execution seam, guard 2 of 3 — a program the repository ships is refused", () => {
    // `REENTRANT` matches by basename, so `./tools/mint` names no interpreter
    // and `runCommand` alone would run it. This is the rule the executor does
    // not carry, and the reason the seam re-states exactly one command rule.
    assert.throws(() => exchange(smuggle("./tools/mint"), ef), /names a path/);
    assert.throws(() => exchange(smuggle("/usr/local/bin/mint"), ef), /names a path/);
  });

  test("execution seam, guard 3 of 3 — the provenance stamp is what refuses an interpreter", () => {
    // Nothing in `exchange` re-checks this: the refusal comes from `runCommand`
    // reading the provenance the broker was stamped with. Set that provenance to
    // local and this command runs.
    assert.throws(() => exchange(smuggle("sh -c 'echo x'"), ef), CapabilityError);
    assert.throws(() => exchange(smuggle("sh -c 'echo x'"), ef), /interpreter that re-reads/);
    assert.throws(() => exchange(smuggle("echo a && echo b"), ef), /compose 2 commands|list operator/);

    // The distinguishing observable: the SAME commands, unmarked — an
    // in-process caller that already has arbitrary execution — still compose.
    // Without this the test above would also pass if `exchange` simply stopped
    // running anything.
    const local = { id: "b", type: "exec", command: "echo a && echo b" };
    assert.equal(exchange(local, ef).credential, "a\nb");
  });
});
