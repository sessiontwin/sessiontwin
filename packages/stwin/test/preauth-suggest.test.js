// `stwin preauth suggest` — the bridge from precedent to an exact-set envelope.
//
// R1 abstains on IRREVERSIBLE at any confidence, so `shell.run` approvals never
// decay through the Twin. The one lever that reaches them is an envelope a human
// mints. This command finds the exact strings the user has already approved at least
// MIN_SUPPORT times and never denied, prints the envelope, and issues nothing.
//
// The observables that separate working from broken:
//   · the command appears in the suggestion only at MIN_SUPPORT approvals
//   · one denial removes it
//   · the ledger is byte-for-byte the same length after `suggest`
//   · the printed envelope, once a human issues it, covers that exact string and
//     no other — a different command still queues

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startedMission } from "./helpers/mission.js";
import { atTerminal } from "./helpers/at-a-terminal.js";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
import { commandFromClassKey, exactCommands, suggestEnvelopes, envelopeCommand, shellQuote } from "../src/preauth-suggest.js";
import { MIN_SUPPORT, decisionClass } from "../src/twin.js";
import { remember } from "../src/precedent.js";
import { keyIdFor } from "../src/keys.js";

const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

function propose(m, command, key, expect) {
  const spec = { kind: "shell.run", target: { command }, idempotencyKey: key };
  return m.must(["effect", "propose", JSON.stringify(spec)], { what: `propose ${key}`, expect });
}

function queuedIds(m) {
  const resolved = new Set(m.events().filter((e) => e.type === "DecisionResolved").map((e) => e.payload.id));
  return m.events().filter((e) => e.type === "DecisionQueued" && !resolved.has(e.payload.id)).map((e) => e.payload.id);
}

function answer(m, command, key, choice) {
  propose(m, command, key, 4);
  const [id] = queuedIds(m);
  assert.ok(id, `harness failure — ${key} did not queue a decision`);
  // SEC-03: a human answer is one typed at a terminal. A piped `decide` is now
  // recorded "unverified" and is not precedent, so this suite — which is about
  // what the owner THEMSELVES decided — answers through a pty.
  const r = atTerminal(choice, "node", [CLI, "decide", id, `--${choice}`], { cwd: m.repo, env: m.env });
  assert.equal(r.status, 0, `harness failure — decide ${id} at a terminal exited ${r.status}:\n${r.stdout}`);
}

function suggest(m) {
  const r = m.must(["preauth", "suggest", "--json"], { what: "stwin preauth suggest" });
  try { return JSON.parse(r.stdout.trim().split("\n").pop()); }
  catch { assert.fail(`harness failure — suggest printed no JSON:\n${r.stdout}${r.stderr}`); }
}

describe("recovering the exact command from a class key", () => {
  const key = (target) => `shell.run|${target}|IRREVERSIBLE|working`;

  test("a plain command, and one containing the key separator", () => {
    assert.deepEqual(commandFromClassKey(key("command=npm run lint")), { command: "npm run lint" });
    assert.deepEqual(commandFromClassKey(key("command=cat a | wc -l")), { command: "cat a | wc -l" });
  });

  test("a stored key whose target could hold a second key is skipped, never guessed", () => {
    // `command=make check;cwd=*` is either {command:"make check", cwd} or the
    // literal command `make check;cwd=*`. Nothing in a stored key says which.
    assert.deepEqual(commandFromClassKey(key("command=make check;cwd=*")), { skip: "ambiguous" });
    // {command:"deploy", env:"prod"} must never become an envelope over the
    // string `deploy;env=prod`, which a shell runs as `deploy`.
    assert.deepEqual(commandFromClassKey(key("command=deploy;env=prod")), { skip: "ambiguous" });
  });

  test("the ledger's own effect resolves what a stored key cannot", () => {
    const effect = { kind: "shell.run", target: { command: "make a; make b", cwd: "/tmp/x" }, reversibility: "IRREVERSIBLE" };
    const k = decisionClass(effect).key;
    assert.deepEqual(commandFromClassKey(k), { skip: "ambiguous" });
    const state = { effects: new Map([["e1", effect]]) };
    const decided = [
      { type: "DecisionQueued", payload: { id: "d1", effectId: "e1" } },
      { type: "DecisionResolved", payload: { id: "d1", author: "human", choice: "approve" } },
    ];
    assert.deepEqual(commandFromClassKey(k, exactCommands(state, decided)), { command: "make a; make b" });
  });

  test("an effect no human decided cannot say what a stored key stands for", () => {
    // The user approved {command:"make", path:"x y"} three times in an earlier
    // mission: stored as `command=make;path=x y`, which the parser skips. A
    // participant who proposes the literal string `make;path=x y` and leaves it
    // undecided must not turn that key into an envelope over its own string.
    const repo = mkdtempSync(join(tmpdir(), "stwin-suggest-undecided-"));
    try {
      const classKey = decisionClass({ kind: "shell.run", target: { command: "make", path: "x y" }, reversibility: "IRREVERSIBLE" }).key;
      for (let seq = 1; seq <= MIN_SUPPORT; seq++) remember(repo, { missionId: "m-earlier", seq, classKey, choice: "approve" }, "s3cret");
      const planted = { kind: "shell.run", target: { command: "make;path=x y" }, reversibility: "IRREVERSIBLE" };
      assert.equal(decisionClass(planted).key.split("|")[1], classKey.split("|")[1], "harness: the planted effect must collide with the stored target");
      const state = { id: "m-now", effects: new Map([["e-planted", planted]]) };
      const queuedOnly = [{ type: "DecisionQueued", payload: { id: "d1", effectId: "e-planted" } }];

      const r = suggestEnvelopes(state, queuedOnly, { repo, secret: "s3cret" });
      assert.deepEqual(r.candidates, []);
      assert.equal(r.skipped.ambiguous, 1);
      assert.equal(exactCommands(state, queuedOnly).size, 0);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("a denial filed under a key the parser skips still vetoes its command", () => {
    const repo = mkdtempSync(join(tmpdir(), "stwin-suggest-veto-"));
    try {
      const fg = decisionClass({ kind: "shell.run", target: { command: "rm -rf build" }, reversibility: "IRREVERSIBLE" }).key;
      const bg = decisionClass({ kind: "shell.run", target: { command: "rm -rf build", background: true }, reversibility: "IRREVERSIBLE" }).key;
      assert.match(bg, /\|background=\*;command=rm -rf build\|/, "harness: the background form is the key shape the hook writes");
      for (let seq = 1; seq <= MIN_SUPPORT; seq++) remember(repo, { missionId: "m-earlier", seq, classKey: fg, choice: "approve" }, "s3cret");
      const state = { id: "m-now", effects: new Map() };
      assert.deepEqual(suggestEnvelopes(state, [], { repo, secret: "s3cret" }).candidates.map((c) => c.command), ["rm -rf build"],
        "harness: three approvals alone must suggest it");

      remember(repo, { missionId: "m-earlier", seq: 99, classKey: bg, choice: "deny" }, "s3cret");
      const r = suggestEnvelopes(state, [], { repo, secret: "s3cret" });
      assert.deepEqual(r.candidates, []);
      assert.equal(r.vetoedBySkippedDenial, 1);
      assert.equal(r.skipped["no-command"], 1);
      assert.equal(r.belowSupport, 0);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("an old generalised `command=*` key is never offered as a command", () => {
    assert.deepEqual(commandFromClassKey(key("command=*")), { skip: "generalised" });
    const state = { effects: new Map([["e1", { kind: "shell.run", target: { command: "*" } }]]) };
    const decided = [
      { type: "DecisionQueued", payload: { id: "d1", effectId: "e1" } },
      { type: "DecisionResolved", payload: { id: "d1", author: "human", choice: "approve" } },
    ];
    assert.deepEqual(commandFromClassKey(key("command=*"), exactCommands(state, decided)), { skip: "generalised" });
  });

  test("other kinds are not candidates", () => {
    assert.deepEqual(commandFromClassKey("vcs.commit|command.kind=vcs.commit|REVERSIBLE|working"), { skip: "other-kind" });
  });

  test("a support floor below the Twin's is refused", () => {
    assert.throws(() => suggestEnvelopes({ id: "m", effects: new Map() }, [], { minSupport: 1 }), /at least 3/);
  });

  test("the printed line survives a single quote in a command", () => {
    assert.equal(shellQuote("it's"), `'it'\\''s'`);
    assert.match(envelopeCommand(["echo 'hi'"]), /^stwin preauth --covers '.*' --ttl 12h --max-uses 20$/);
  });
});

describe("stwin preauth suggest", () => {
  test(`${MIN_SUPPORT} approvals suggest the exact string, and nothing is issued`, () => {
    const m = startedMission({ prefix: "stwin-suggest-support-" });
    try {
      for (let i = 1; i <= MIN_SUPPORT; i++) answer(m, "make lint-local", `k${i}`, "approve");
      const before = m.events().length;

      const r = suggest(m);
      assert.deepEqual(r.candidates.map((c) => c.command), ["make lint-local"]);
      assert.equal(r.candidates[0].approvals, MIN_SUPPORT);
      assert.deepEqual(r.covers, { kind: { eq: "shell.run" }, "target.command": { in: ["make lint-local"] }, "target.background": { exists: false } });
      assert.equal(r.issued, false);

      const human = m.must(["preauth", "suggest"], { what: "stwin preauth suggest (text)" });
      assert.match(plain(human.stdout), /nothing was issued — the ledger was not written/);
      assert.match(plain(human.stdout), /did not deny, among the decisions this could read/);
      assert.match(plain(m.must(["--help"], { what: "stwin --help" }).stdout), /cover only them \(issues nothing\)/);
      assert.equal(m.events().length, before, "suggest must not append to the ledger");
      assert.equal(m.count("PreauthorizationIssued"), 0);
    } finally { m.cleanup(); }
  });

  test(`${MIN_SUPPORT - 1} approvals are below support`, () => {
    const m = startedMission({ prefix: "stwin-suggest-below-" });
    try {
      for (let i = 1; i < MIN_SUPPORT; i++) answer(m, "make lint-local", `k${i}`, "approve");
      const r = suggest(m);
      assert.deepEqual(r.candidates, []);
      assert.equal(r.belowSupport, 1);
      assert.equal(r.command, null);
      const human = plain(m.must(["preauth", "suggest"], { what: "stwin preauth suggest (text, empty)" }).stdout);
      assert.match(human, /no denial, among the decisions this could read/);
      assert.match(human, /nothing was issued — the ledger was not written/);
    } finally { m.cleanup(); }
  });

  test("one denial removes a command however many approvals it has", () => {
    const m = startedMission({ prefix: "stwin-suggest-denied-" });
    try {
      for (let i = 1; i <= MIN_SUPPORT; i++) answer(m, "make lint-local", `k${i}`, "approve");
      answer(m, "make lint-local", "k-deny", "deny");
      const r = suggest(m);
      assert.deepEqual(r.candidates, []);
      assert.equal(r.withDenial, 1);
    } finally { m.cleanup(); }
  });

  test("the suggested envelope, once a human issues it, covers that string and no other", () => {
    const m = startedMission({ prefix: "stwin-suggest-issue-" });
    try {
      for (let i = 1; i <= MIN_SUPPORT; i++) answer(m, "make lint-local", `k${i}`, "approve");
      const r = suggest(m);
      m.must(["preauth", "--covers", JSON.stringify(r.covers), "--ttl", "1h", "--max-uses", "5"], { what: "issue" });

      propose(m, "make lint-local", "k-covered", 0);
      assert.equal(m.count("EffectPreauthorized"), 1, "the exact approved string must ride the envelope");

      propose(m, "make lint-local && rm -rf /", "k-compound", 4);
      propose(m, "make lint", "k-other", 4);
      const bg = { kind: "shell.run", target: { command: "make lint-local", background: true }, idempotencyKey: "k-background" };
      const background = m.cli("effect", "propose", JSON.stringify(bg));
      assert.equal(m.count("EffectPreauthorized"), 1, "no other string, and not the same string in the background, may ride it");
      assert.equal(background.status, 4, `the background form must queue for a human:\n${background.stdout}${background.stderr}`);
    } finally { m.cleanup(); }
  });

  test("precedent sealed in an earlier mission counts; an unsealed store does not", () => {
    const repo = mkdtempSync(join(tmpdir(), "stwin-suggest-store-"));
    try {
      const classKey = decisionClass({ kind: "shell.run", target: { command: "make e2e" }, reversibility: "IRREVERSIBLE" }).key;
      for (let seq = 1; seq <= MIN_SUPPORT; seq++) remember(repo, { missionId: "m-earlier", seq, classKey, choice: "approve" }, "s3cret");
      const state = { id: "m-now", effects: new Map() };

      const sealed = suggestEnvelopes(state, [], { repo, secret: "s3cret" });
      assert.deepEqual(sealed.candidates.map((c) => c.command), ["make e2e"]);

      const wrongKey = suggestEnvelopes(state, [], { repo, secret: "other" });
      assert.deepEqual(wrongKey.candidates, [], "precedent sealed with another key is not evidence");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  describe("the CLI reads the store it seals with", () => {
    const seed = (m, target, choice, seqs) => {
      const f = join(m.env.STWIN_KEY_HOME, "keys", `${keyIdFor(resolve(m.repo))}.key`);
      assert.ok(existsSync(f), `harness failure — no mission key at ${f}`);
      const secret = readFileSync(f, "utf8").trim();
      const classKey = decisionClass({ kind: "shell.run", target, reversibility: "IRREVERSIBLE" }).key;
      for (const seq of seqs) remember(m.repo, { missionId: "m-earlier", seq, classKey, choice }, secret);
    };

    test(`${MIN_SUPPORT} sealed approvals from an earlier mission are listed`, () => {
      const m = startedMission({ prefix: "stwin-suggest-cli-store-" });
      try {
        assert.deepEqual(suggest(m).candidates, [], "harness: an empty store suggests nothing");
        seed(m, { command: "make e2e" }, "approve", [1, 2, 3]);
        const r = suggest(m);
        assert.deepEqual(r.candidates.map((c) => [c.command, c.approvals]), [["make e2e", MIN_SUPPORT]]);
      } finally { m.cleanup(); }
    });

    test("a sealed background-form denial of the same string removes it", () => {
      const m = startedMission({ prefix: "stwin-suggest-cli-veto-" });
      try {
        suggest(m);
        seed(m, { command: "make e2e" }, "approve", [1, 2, 3]);
        seed(m, { command: "make e2e", background: true }, "deny", [4]);
        const r = suggest(m);
        assert.deepEqual(r.candidates, []);
        assert.equal(r.vetoedBySkippedDenial, 1);
      } finally { m.cleanup(); }
    });
  });
});
