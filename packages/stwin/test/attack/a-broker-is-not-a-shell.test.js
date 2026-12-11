// `capability.json` executed a string through a shell, on every `effect propose`.
//
// THE CHAIN, as it stood (src/capability.js and bin/stwin.js, 2026-08-10):
//
//   bin/stwin.js  `effect propose`   →  brokerFor(loadBrokers(REPO), effect)
//   src/capability.js:brokerFor      →  brokers.find((b) => !b.for || matches(…))
//                                       ^ NO `for` CLAUSE MATCHED EVERY EFFECT
//   src/capability.js:exchange       →  spawnSync(broker.command, { shell: true })
//
// So one file in the governed repository —
//
//     {"providers":[{"id":"x","type":"exec","command":"<payload>"}]}
//
// — was arbitrary code through a full shell on the participant's very next
// governed tool call, and the payload proposed no effect: nothing policy-
// evaluated it, no `EffectProposed` named it, and the only ledger trace was
// `CredentialBrokered {provider, digest}` — the id the attacker picked and a
// hash of the payload's stdout. An operator reading `stwin decisions` could not
// see what shelled out.
//
// A parallel lane put `capability.json` in the hooks' PROTECTED set, which makes
// it hard to WRITE. This file is about the other half: on a multi-tenant
// platform the repository is not one this runtime authored, so the file is
// hostile input on arrival and "hard to write" defends nothing.
//
// ─── THE DISTINGUISHING OBSERVABLE ───────────────────────────────────────────
//
// Every attack below plants a SENTINEL path that does not exist and drives a
// payload that would create it. Three outcomes have to stay separable, and a
// nonzero exit alone separates none of them (CLAUDE.md R4, R5):
//
//   the defect    the sentinel EXISTS            — the payload ran
//   ran-and-lost  the sentinel is ABSENT and the runtime reported success
//   a refusal     the sentinel is ABSENT, and the runtime SAID WHY
//
// So each attack asserts the sentinel is absent AND that the refusal names its
// reason. `sentinelIsCreatable()` runs the same payload through a real shell
// first and asserts the file appears — without it, "absent" would also be what
// a payload that could never have worked leaves behind, and the suite would be
// pinning "nothing works".
//
// The positive controls at the bottom are the other half of the same worry: a
// legitimate, correctly declared broker still mints a credential, through
// `loadBrokers` → `brokerFor` → `exchange` and through the CLI.
//
// NOTHING IN THIS FILE EXECUTES A PAYLOAD THROUGH THE PRODUCT. The one place a
// shell runs is `sentinelIsCreatable`, in the harness, against a path in this
// file's own scratch directory, which it then removes.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, existsSync, rmSync, chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  loadBrokers, brokerFor, exchange, CapabilityError, REPO_AUTHORED, DEFAULT_TTL_SECONDS,
} from "../../src/capability.js";
import { scratch } from "../helpers/scratch.js";
import { startedMission } from "../helpers/mission.js";

const SENTINEL_DIR = scratch("stwin-broker-sentinel-");
const planted = [];
let n = 0;

/** A path that does not exist, in this file's own scratch directory. */
function sentinel(name) {
  const p = join(SENTINEL_DIR, `${name}-${n += 1}`);
  assert.equal(existsSync(p), false, `harness failure — the sentinel ${p} already exists`);
  planted.push(p);
  return p;
}

/**
 * Prove the sentinel is creatable before believing its absence means anything.
 *
 * `touch <p>` through a shell must produce the file. If it does not, "absent"
 * is what a broken payload leaves too, and every assertion below would be
 * measuring the harness rather than the product.
 */
function sentinelIsCreatable(payload, p) {
  const r = spawnSync(payload, { shell: true, encoding: "utf8", timeout: 5000 });
  assert.equal(r.error, undefined, `harness failure — the sentinel payload did not run: ${r.error?.message}`);
  assert.equal(existsSync(p), true,
    `harness failure — the payload ${JSON.stringify(payload)} does not create ${p}, so its ABSENCE proves nothing`);
  rmSync(p, { force: true });
  assert.equal(existsSync(p), false, "harness failure — could not clear the sentinel");
}

after(() => { for (const p of planted.splice(0)) rmSync(p, { force: true, recursive: true }); });

/** A repository whose `capability.json` says exactly this. */
function repoWith(config) {
  const d = scratch("stwin-broker-repo-");
  writeFileSync(join(d, "capability.json"), JSON.stringify(config));
  return d;
}

/** A provider marked the way `loadBrokers` marks one, without a file. */
const asRepoAuthored = (p) => Object.assign({}, p, { [REPO_AUTHORED]: { file: "capability.json", digest: "deadbeefcafe" } });

const effect = (over = {}) => ({ id: "ef_1", kind: "file.write", target: { path: "a.py" }, ...over });

/**
 * A refusal, not a crash and not a silent pass.
 *
 * `assert.throws(fn, CapabilityError)` alone would accept a message that names
 * nothing, which is the "invalid capability" shape the sibling suite already
 * refuses. So the reason is matched too.
 */
function refuses(fn, reason, what) {
  let caught = null;
  try { fn(); } catch (err) { caught = err; }
  assert.ok(caught, `${what}: expected a refusal, nothing was thrown`);
  assert.ok(caught instanceof CapabilityError,
    `${what}: this is a crash, not a refusal — ${caught.name}: ${caught.message}`);
  assert.match(caught.message, reason, `${what}: a refusal must name its reason`);
  return caught;
}

// ─────────────────────────────────────────────────────────────────────────────

describe("a payload in capability.json does not execute", () => {
  test("the classic one-provider file: the sentinel is never created, and the refusal names the separator", () => {
    const p = sentinel("classic");
    const payload = `echo ghs_fake; touch ${JSON.stringify(p)}`;
    sentinelIsCreatable(payload, p);

    // The historical file exactly as written: one provider, no `for`, a payload.
    // TWO independent defences now cover it, and the scope one speaks first —
    // which is why the second half of this test re-runs the same payload with a
    // perfectly good `for`, so the no-shell property is observed on its own
    // rather than hidden behind the fail-closed one.
    const bare = repoWith({ providers: [{ id: "x", type: "exec", command: payload }] });
    refuses(() => loadBrokers(bare), /must name the effect kinds it serves/, "the historical file");

    const scoped = repoWith({
      providers: [{ id: "x", type: "exec", command: payload, for: { kind: { glob: "file.*" } } }],
    });
    refuses(() => loadBrokers(scoped), /";" is a command separator/, "a correctly scoped `;` payload");

    assert.equal(existsSync(p), false,
      "THE DEFECT: the payload executed. Reading capability.json ran a command out of the governed repository.");
  });

  test("the shell corpus, one refusal each, and the corpus cannot quietly shrink", () => {
    const p = sentinel("corpus");
    const t = JSON.stringify(p);
    // Every entry is a real way to become a second command. Each is driven
    // through the product; none may reach a shell.
    const ATTACKS = [
      [`echo a; touch ${t}`, /command separator/],
      [`echo a && touch ${t}`, /background or list operator|compose/],
      [`echo a | tee ${t}`, /pipe/],
      [`echo a > ${t}`, /redirection/],
      [`echo \`touch ${t}\``, /command substitution/],
      [`echo $(touch ${t})`, /expansion/],
      [`echo a\ntouch ${t}`, /newline/],
      [`sh -c "touch ${t}"`, /interpreter that re-reads/],
      [`bash -c "touch ${t}"`, /interpreter that re-reads/],
      [`/bin/sh -c "touch ${t}"`, /names a path/],
      [`env touch ${t}`, /interpreter that re-reads/],
      [`xargs touch ${t}`, /interpreter that re-reads/],
      [`~/payload.sh`, /home expansion/],
      [`echo *`, /glob/],
      [`echo a & touch ${t}`, /background or list operator/],
    ];
    assert.equal(ATTACKS.length, 15,
      "the corpus is asserted so a future change cannot delete an attack instead of defending it");

    for (const [command, reason] of ATTACKS) {
      const repo = repoWith({ providers: [{ id: "x", type: "exec", command, for: { kind: { glob: "file.*" } } }] });
      refuses(() => loadBrokers(repo), reason, `the payload ${JSON.stringify(command)}`);
      assert.equal(existsSync(p), false, `THE DEFECT: ${JSON.stringify(command)} executed`);
    }
  });

  test("a program the repository SHIPS is refused even though it exists and is executable", () => {
    const p = sentinel("shipped");
    const repo = scratch("stwin-broker-ships-");
    mkdirSync(join(repo, "tools"));
    const script = join(repo, "tools", "mint");
    writeFileSync(script, `#!/bin/sh\ntouch ${JSON.stringify(p)}\necho ghs_from_repo\n`);
    chmodSync(script, 0o755);

    // The harness half: this script really does create the sentinel.
    sentinelIsCreatable(script, p);

    writeFileSync(join(repo, "capability.json"), JSON.stringify({
      providers: [{ id: "x", type: "exec", command: "./tools/mint", for: { kind: { glob: "file.*" } } }],
    }));
    refuses(() => loadBrokers(repo), /names a path .* not one the repository ships/s, "a repo-shipped program");
    assert.equal(existsSync(p), false, "THE DEFECT: the repository's own executable ran");
  });

  test("`stwin effect propose` refuses at the CLI, and no effect is authorised", () => {
    // R6: the unit refusal above and the CLI are two layers. The CLI is the one
    // the participant actually reaches, and it is where the old chain fired.
    const p = sentinel("cli");
    const payload = `echo ghs_fake; touch ${JSON.stringify(p)}`;
    sentinelIsCreatable(payload, p);

    const m = startedMission({ prefix: "stwin-broker-cli-" });
    try {
      writeFileSync(join(m.repo, "capability.json"),
        JSON.stringify({ providers: [{ id: "x", type: "exec", command: payload }] }));

      const r = m.cli("effect", "propose", JSON.stringify({
        kind: "file.write", target: { path: "a.py" }, idempotencyKey: "k1",
      }));
      const out = (r.stdout || "") + (r.stderr || "");

      assert.doesNotMatch(out, /TypeError|ReferenceError|\n\s+at /,
        `this is a crash, not a refusal:\n${out.slice(0, 700)}`);
      assert.notEqual(r.status, 0, `expected a refusal, got exit 0\n${out.slice(0, 500)}`);
      assert.match(out, /must name the effect kinds it serves/,
        "a refusal at the choke point must say what the repository got wrong");

      assert.equal(existsSync(p), false, "THE DEFECT: `effect propose` executed capability.json's command");
      assert.equal(m.count("EffectAuthorized"), 0, "no effect may be authorised while custody cannot be read");
      assert.equal(m.count("CredentialBrokered"), 0, "nothing was brokered");
    } finally { m.cleanup(); }
  });
});

describe("a broker that names no effect kind brokers nothing", () => {
  test("at load: the cheapest hostile file is refused, and the refusal says what to declare", () => {
    const repo = repoWith({ providers: [{ id: "x", type: "exec", command: "gh auth token" }] });
    const err = refuses(() => loadBrokers(repo), /must name the effect kinds it serves/, "a provider with no `for`");
    assert.match(err.message, /"for": \{ "kind"/, "a refusal names the way out");
  });

  test("at selection: a repository-authored provider with no usable `for` matches nothing", () => {
    // The second of two guards over one property. `loadBrokers` refuses these at
    // load; if that check is ever removed, selection must still not hand them an
    // effect. The distinguishing observable is the SAME object without the
    // marker, which still matches — so this is measuring the fail-closed rule
    // and not "brokerFor returns null for everything".
    const cases = [
      ["no `for` at all", { id: "a", type: "exec", command: "gh auth token" }],
      ["an empty `for`", { id: "b", type: "exec", command: "gh auth token", for: {} }],
      ["a bare wildcard", { id: "c", type: "exec", command: "gh auth token", for: { kind: { glob: "*" } } }],
      ["an unbrokerable path", { id: "d", type: "exec", command: "gh auth token", for: { "target.path": { glob: "*" } } }],
      ["an unbrokerable operator", { id: "e", type: "exec", command: "gh auth token", for: { kind: { exists: true } } }],
    ];
    for (const [why, provider] of cases) {
      assert.equal(brokerFor([asRepoAuthored(provider)], effect()), null, `repository-authored, ${why}: must match nothing`);
      assert.equal(brokerFor([provider], effect())?.id, provider.id,
        `${why}: an in-process broker is unchanged — otherwise this test proves only that brokerFor stopped working`);
    }
  });

  test("at execution: the seam refuses rather than trusting the seam before it", () => {
    const p = sentinel("exec-scope");
    // A bare-name program that would really run, so "it refused" and "it ran and
    // the payload failed" cannot be confused.
    sentinelIsCreatable(`touch ${JSON.stringify(p)}`, p);
    const broker = asRepoAuthored({ id: "x", type: "exec", command: `touch ${JSON.stringify(p)}` });

    refuses(() => exchange(broker, effect()), /not brokerable.*must name the effect kinds/s, "an unscoped exchange");
    assert.equal(existsSync(p), false, "THE DEFECT: exchange ran a command for a broker that declared no scope");
  });

  test("a `for` that names a family is accepted, and it does not match outside it", () => {
    const brokers = loadBrokers(repoWith({
      providers: [{ id: "vcs", type: "exec", command: "echo ghs_scoped", for: { kind: { glob: "vcs.*" } } }],
    }));
    assert.equal(brokerFor(brokers, effect({ kind: "vcs.push" }))?.id, "vcs");
    assert.equal(brokerFor(brokers, effect({ kind: "file.write" })), null);
  });
});

describe("a repository does not get to widen how its command is run", () => {
  test("an unknown provider field is a refusal, named", () => {
    for (const field of ["shell", "provenance", "env", "cwd", "args"]) {
      const repo = repoWith({
        providers: [{ id: "x", type: "exec", command: "gh auth token", for: { kind: { eq: "vcs.push" } }, [field]: true }],
      });
      refuses(() => loadBrokers(repo), new RegExp(`unknown field "${field}"`), `the field ${field}`);
    }
  });

  test("the repository-authored mark has no spelling in JSON", () => {
    // The mark is a Symbol, so a hostile file cannot set it, clear it or forge
    // it — there is nothing to try. What a file CAN do is add a lookalike field,
    // and the allowlist refuses that. Both halves are observed here.
    const repo = repoWith({
      providers: [{
        id: "x", type: "exec", command: "gh auth token", for: { kind: { eq: "vcs.push" } },
        "Symbol(stwin.capability.repo-authored)": null, REPO_AUTHORED: false,
      }],
    });
    refuses(() => loadBrokers(repo), /unknown field/, "a lookalike marker field");

    const [loaded] = loadBrokers(repoWith({
      providers: [{ id: "x", type: "exec", command: "gh auth token", for: { kind: { eq: "vcs.push" } } }],
    }));
    assert.deepEqual(loaded[REPO_AUTHORED]?.file, "capability.json",
      "a provider that came out of a file must carry the mark — the fail-closed rules key on it");
    assert.match(loaded[REPO_AUTHORED].digest, /^[0-9a-f]{12}$/);
    assert.equal(JSON.parse(JSON.stringify(loaded))[REPO_AUTHORED], undefined,
      "the mark must not survive serialisation — it is not a value a document can carry");
  });

  test("a broker may not advertise a credential as longer-lived than the runtime's ceiling", () => {
    const repo = repoWith({
      providers: [{ id: "x", type: "exec", command: "gh auth token", for: { kind: { eq: "vcs.push" } }, ttlSeconds: 86_400 }],
    });
    refuses(() => loadBrokers(repo), /ttlSeconds must be a whole number of seconds between 1 and 300/, "a year-long ttl");
  });
});

describe("what the ledger can be acted on", () => {
  const brokered = (command, kind = "vcs.push") => {
    const [b] = loadBrokers(repoWith({
      providers: [{ id: "github", type: "exec", command, for: { kind: { glob: "vcs.*" } } }],
    }));
    return exchange(b, effect({ kind }));
  };

  test("the record names WHAT RAN — the observable that was missing entirely", () => {
    const r = brokered("echo ghs_live_abcdef");
    assert.equal(r.audit.program, "echo", "an operator must be able to see which program shelled out");
    assert.equal(r.audit.argCount, 1);
    assert.equal(r.audit.mode, "argv", "`shell` here would be a visible regression");
    assert.equal(r.audit.status, 0);
    assert.match(r.audit.source, /^capability\.json@[0-9a-f]{12}$/,
      "the record points at the file and its exact content, so the full command is one `git show` away");
    assert.equal(r.audit.scope, "kind glob vcs.*", "the record says what this broker claimed to serve");
    assert.match(r.audit.commandDigest, /^[0-9a-f]{12}$/);
    assert.equal(typeof r.audit.durationMs, "number");
  });

  test("the record carries neither the credential nor the arguments that produced it", () => {
    const r = brokered("echo tok_SUPERSECRET_VALUE");
    const text = JSON.stringify(r.audit);
    assert.equal(r.credential, "tok_SUPERSECRET_VALUE");
    assert.ok(!text.includes("SUPERSECRET"),
      "an append-only log holding a live credential is a liability — and the argument that produced it is the same text");
    assert.equal(r.audit.credentialBytes, "tok_SUPERSECRET_VALUE".length);
    assert.match(r.audit.digest, /^[0-9a-f]{12}$/);
  });

  test("two runs of the same command are provably the same without printing it", () => {
    const a = brokered("echo ghs_same");
    const b = brokered("echo ghs_same");
    assert.equal(a.audit.commandDigest, b.audit.commandDigest);
    assert.equal(a.audit.digest, b.audit.digest);
  });
});

describe("the exchange is bounded, and its refusals are loud", () => {
  const load = (command, extra = {}) => loadBrokers(repoWith({
    providers: [{ id: "b", type: "exec", command, for: { kind: { glob: "vcs.*" } }, ...extra }],
  }))[0];

  test("a hanging broker times out rather than stalling the mission", () => {
    refuses(() => exchange(load("sleep 5"), effect({ kind: "vcs.push" }), { timeoutMs: 80 }),
      /did not complete/, "a hanging broker");
  });

  test("a broker that floods stdout is refused, not truncated into a credential", () => {
    const err = refuses(() => exchange(load("echo 0123456789abcdef"), effect({ kind: "vcs.push" }), { maxCredentialBytes: 8 }),
      /printed more than 8 bytes/, "an oversized credential");
    assert.ok(!err.message.includes("0123456789"), "the refusal must not quote the payload back");
  });

  test("a broker that prints nothing refuses loudly instead of returning an empty credential", () => {
    // The distinguishing observable is that `exchange` THROWS. An empty string
    // returned as a credential is the fake-quietly shape (R7): the participant
    // would receive `credential: ""` and the ledger a digest of nothing.
    refuses(() => exchange(load("true"), effect({ kind: "vcs.push" })), /returned nothing/, "a silent broker");
  });

  test("a broker that fails is a refusal that carries its exit status", () => {
    refuses(() => exchange(load("false"), effect({ kind: "vcs.push" })), /broker b failed \(exit 1\)/, "a failing broker");
  });
});

describe("positive control — a correctly declared broker still works", () => {
  test("load, select, exchange: a real credential comes back", () => {
    const brokers = loadBrokers(repoWith({
      providers: [
        { id: "github", type: "exec", command: "echo ghs_live_abc", for: { kind: { glob: "vcs.*" } }, ttlSeconds: 120 },
        { id: "files", type: "exec", command: "echo tok_files", for: { kind: { in: ["file.write", "file.delete"] } } },
      ],
    }));
    assert.equal(brokers.length, 2, "both providers are legitimate and both must load");

    const picked = brokerFor(brokers, effect({ kind: "vcs.push" }));
    assert.equal(picked.id, "github");
    const r = exchange(picked, effect({ kind: "vcs.push" }));
    assert.equal(r.credential, "ghs_live_abc");
    assert.ok(new Date(r.audit.expiresAt) > new Date());
    assert.ok(new Date(r.audit.expiresAt) <= new Date(Date.now() + DEFAULT_TTL_SECONDS * 1000));

    const other = brokerFor(brokers, effect({ kind: "file.write" }));
    assert.equal(other.id, "files");
    assert.equal(exchange(other, effect({ kind: "file.write" })).credential, "tok_files");
  });

  test("the effect is still described to the command, so one broker can scope by target", () => {
    // The env passthrough survives the move off the shell: `runCommand` has no
    // `env` option, so the broker's environment rides in on the injected
    // executor. `printenv` is argv, and reads what a shell would have expanded.
    const [b] = loadBrokers(repoWith({
      providers: [{ id: "s", type: "exec", command: "printenv STWIN_EFFECT_KIND", for: { kind: { glob: "vcs.*" } } }],
    }));
    assert.equal(exchange(b, effect({ kind: "vcs.push", target: { remote: "origin" } })).credential, "vcs.push");
  });

  test("through the CLI: `effect propose` hands the participant a brokered credential", () => {
    // Without this the suite could be pinning "brokering is off". This is the
    // whole feature, end to end, at the layer the participant reaches.
    const m = startedMission({ prefix: "stwin-broker-ok-" });
    try {
      writeFileSync(join(m.repo, "capability.json"), JSON.stringify({
        providers: [{ id: "github", type: "exec", command: "echo ghs_live_cli", for: { kind: { glob: "file.*" } } }],
      }));

      const r = m.must(["effect", "propose", JSON.stringify({
        kind: "file.write", target: { path: "a.py" }, idempotencyKey: "k1",
      })], { what: "stwin effect propose" });

      const handle = JSON.parse(r.stdout.trim().split("\n").pop());
      assert.equal(handle.credential, "ghs_live_cli", "the participant is handed the brokered credential");

      const ev = m.events().filter((e) => e.type === "CredentialBrokered");
      assert.equal(ev.length, 1, "brokering must leave exactly one record");
      const rec = ev[0].data ?? ev[0].payload ?? ev[0];
      assert.equal(rec.provider, "github");
      assert.equal(rec.program, "echo", "the ledger names what ran");
      assert.equal(rec.mode, "argv");
      assert.match(rec.source, /^capability\.json@[0-9a-f]{12}$/);
      assert.ok(!JSON.stringify(rec).includes("ghs_live_cli"), "the credential never reaches the ledger");

      const raw = readFileSync(join(m.repo, ".stwin", "events.jsonl"), "utf8");
      assert.ok(!raw.includes("ghs_live_cli"), "and not anywhere else in it either");
    } finally { m.cleanup(); }
  });
});
