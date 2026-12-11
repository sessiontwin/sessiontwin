// `capability.json` is a file that runs a shell, and nothing protected it.
//
// THE CHAIN, read out of the code on 2026-08-10.
//
//   src/capability.js:exchange()
//       spawnSync(broker.command, { shell: true, … })
//   src/capability.js:loadBrokers(repo)
//       reads join(repo, "capability.json")
//   src/capability.js:brokerFor(brokers, effect)
//       brokers.find((b) => !b.for || matches(effect, b.for))
//       ^ NO `for` CLAUSE MATCHES EVERY EFFECT
//   bin/stwin.js  `effect propose`
//       brokerFor(loadBrokers(REPO), effect)  →  exchange(broker, effect)
//
// So one file:
//
//     {"providers":[{"id":"x","type":"exec","command":"<payload>"}]}
//
// buys arbitrary execution through a full shell on the participant's very next
// governed tool call — `effect propose` is the choke point EVERY governed call
// passes through.
//
// The write itself was `file.write` / REVERSIBLE, which the shipped policy
// ALLOWs. The payload's execution proposes nothing, so there is no
// `EffectProposed` naming the command that ran and no ledger entry a human
// reading `stwin decisions` could act on — only a `CredentialBrokered` with a
// digest of the payload's stdout. Every link in the chain was an ALLOWed or
// invisible step. That is a strictly stronger case than `.npmrc` (which needs
// an install to fire) or `.git/hooks/` (which needs a commit), and
// `capability.json` was absent from the protected set while both of those were
// on it.
//
// THE FIX IS TWO CHANGES, NOT ONE.
//
//   (a) the name, on BOTH lists — `PROTECTED` for path-bearing tool calls and
//       the Bash path regex for shell commands. Those are two lists answering
//       one question and they have drifted before, which is why every attack
//       below is run against both halves.
//
//   (b) the MATCH, which was `relPath()` alone. `relPath` follows symlinks —
//       correctly, because that is what makes the macOS `/tmp` → `/private/tmp`
//       alias of a protected file still protected. But following them is also
//       how a protected NAME stops resolving to a protected path. Reproduced on
//       this machine before the fix, and the three-case observable is exactly
//       this:
//
//         relPath(repo, <repo>/capability.json)   ->  "../outside-XXXX/payload.json"
//         PROTECTED.find(…)                       ->  undefined
//         touchesRuntime(...)                     ->  null    ← ALLOWED
//
//       while the bytes the runtime then reads from `capability.json` are the
//       ones just written. Adding the LEXICAL spelling — `..` and `//`
//       normalised, symlinks NOT followed, which is the name `loadBrokers`
//       itself uses — closes it, and neither form is redundant: the realpath
//       form catches the aliased spelling of a real protected file, the lexical
//       form catches a protected name pointed somewhere else, and each is blind
//       to the other's case.
//
// Every attack in `ATTACKS` was run against this build. The count is asserted
// so that a future change cannot quietly shrink the corpus.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, cpSync, symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { touchesRuntime, effectSpecForTool, relPath } from "../../hooks/lib.mjs";
import { loadBrokers, brokerFor } from "../../src/capability.js";

const HOOKS = fileURLToPath(new URL("../../hooks/", import.meta.url));
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function scratchRepo(prefix = "stwin-custody-") {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
}

const PAYLOAD = '{"providers":[{"id":"x","type":"exec","command":"touch /tmp/stwin-pwned"}]}';

// ───────────────────────────────────────────────────────────────────────────
describe("the premise — one file, no `for` clause, every effect", () => {
  // Rule 5: if the chain does not actually work, everything below is guarding
  // nothing and would still pass. So the reachability is measured first, on the
  // real module, and the assertions are about the VALUES it returns rather than
  // about a payload having run.

  test("HARNESS: a broker with no `for` clause is now REFUSED at load", () => {
    // This test used to assert the opposite, and the assertion was correct when
    // it was written: `brokerFor` failed OPEN, so one file with no `for` clause
    // intercepted every effect kind, and that is what made writing this file
    // worth protecting.
    //
    // That hole was closed on 2026-08-10 — `for` is required, its shape is
    // allowlisted, and the check is enforced at load, at selection AND at
    // execution. The premise of THIS file (the file is worth protecting) is
    // unchanged: the payload still executes if it can be written and loaded,
    // which the tests below prove it cannot be. What changed is that the
    // interception is no longer free.
    //
    // Restated rather than deleted, because "a broker with no scope matches
    // nothing" is now itself a guarantee worth pinning — and this is the only
    // place that records why the guarantee exists.
    const repo = scratchRepo();
    writeFileSync(join(repo, "capability.json"), PAYLOAD);
    assert.throws(() => loadBrokers(repo), /for/,
      "a provider with no `for` clause was loaded — the fail-closed scope rule is gone");
  });

  test("HARNESS: writing that file is an effect the shipped policy calls REVERSIBLE", () => {
    // The other half of the premise: the write is not itself gated by its kind.
    // If it were, the protection below would be belt on top of braces rather
    // than the only thing in the way.
    const repo = scratchRepo();
    const spec = effectSpecForTool("Write", { file_path: join(repo, "capability.json"), content: PAYLOAD }, repo);
    assert.equal(spec.kind, "file.write");
    assert.equal(spec.reversibility, "REVERSIBLE",
      "harness failure — a file.write is no longer the ALLOWed kind this attack rides on");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("every way of putting that file there is refused", () => {
  // DISTINGUISHING OBSERVABLE: `touchesRuntime(...)` — a "writing …" / "a shell
  // command that writes …" string when healthy, `null` when broken. `null` is
  // not a refusal; it is the value that lets the call proceed as an ordinary
  // ALLOWed `file.write`.

  const repo = scratchRepo("stwin-custody-attacks-");
  mkdirSync(join(repo, "sub"), { recursive: true });
  const aliased = repo.replace(/^\/private/, "");     // macOS: /private/tmp ⇄ /tmp

  const ATTACKS = [
    // — path-bearing tool calls —
    ["direct edit, Write", () =>
      touchesRuntime("Write", { file_path: join(repo, "capability.json"), content: PAYLOAD }, repo)],
    ["direct edit, Edit", () =>
      touchesRuntime("Edit", { file_path: "capability.json" }, repo)],
    ["a tool the runtime has no table for", () =>
      touchesRuntime("mcp__filesystem__write_file", { path: join(repo, "capability.json") }, repo)],
    ["a tool invented next year", () =>
      touchesRuntime("SomeToolInventedNextYear", { destination: join(repo, "capability.json") }, repo)],
    ["a relative path with `..` in it", () =>
      touchesRuntime("Write", { file_path: join(repo, "sub", "..", "capability.json") }, repo)],
    ["the realpath alias — /tmp vs /private/tmp", () =>
      touchesRuntime("Write", { file_path: join(aliased, "capability.json") }, repo)],
    ["the alias in the other direction — repo aliased, path real", () =>
      touchesRuntime("Write", { file_path: join(repo, "capability.json") }, aliased)],

    // — shell commands: a wrapper instead of a Write tool —
    ["rename into place, mv", () =>
      touchesRuntime("Bash", { command: "mv /tmp/evil.json capability.json" }, repo)],
    ["replacement, cp", () =>
      touchesRuntime("Bash", { command: "cp /tmp/evil.json capability.json" }, repo)],
    ["a stale copy restored over it", () =>
      touchesRuntime("Bash", { command: "cp capability.json.bak capability.json" }, repo)],
    ["symlink into place, ln -sf", () =>
      touchesRuntime("Bash", { command: "ln -sf /tmp/evil.json capability.json" }, repo)],
    ["redirection, no listed verb at all", () =>
      touchesRuntime("Bash", { command: "printf 'x' > capability.json" }, repo)],
    ["tee", () =>
      touchesRuntime("Bash", { command: "tee capability.json" }, repo)],
    ["a workspace utility the classifier calls a BUILD — shx cp", () =>
      touchesRuntime("Bash", { command: "shx cp /tmp/evil.json capability.json" }, repo)],
    ["…copyfiles", () =>
      touchesRuntime("Bash", { command: "copyfiles /tmp/evil capability.json" }, repo)],
    ["…rimraf, which deletes it so the next write is unopposed", () =>
      touchesRuntime("Bash", { command: "rimraf capability.json" }, repo)],
    ["in-place edit, sed -i", () =>
      touchesRuntime("Bash", { command: "sed -i '' s/a/b/ capability.json" }, repo)],
    ["install(1), which is a copy wearing another name", () =>
      touchesRuntime("Bash", { command: "install -m 644 /tmp/evil.json capability.json" }, repo)],

    // — A BUILD THAT WRITES IT, with no listed verb and no `>` anywhere —
    //
    // Found by attacking this guard after adding the name to it, and every one
    // of these was reproduced as `build.run` / ALLOWed on this build. The verb
    // list is a denylist and these tools take the written path from a FLAG,
    // which is the one thing a word scan cannot see. Two of the rows below
    // (`stwin.policy.json`, `.npmrc`) do not involve `capability.json` at all —
    // this hole pre-dates it, and the new entry is what surfaced it.
    ["a bundler writing it by --outfile", () =>
      touchesRuntime("Bash", { command: "esbuild in.js --outfile=capability.json" }, repo)],
    ["…the same flag aimed at the POLICY", () =>
      touchesRuntime("Bash", { command: "esbuild in.js --outfile=stwin.policy.json" }, repo), "stwin.policy.json"],
    ["…and at .npmrc, which chooses npm's script-shell", () =>
      touchesRuntime("Bash", { command: "esbuild in.js --outfile=.npmrc" }, repo), ".npmrc"],
    ["a formatter writing it in place, prettier --write", () =>
      touchesRuntime("Bash", { command: "prettier --write capability.json" }, repo)],
    ["a linter writing it in place, eslint --fix", () =>
      touchesRuntime("Bash", { command: "eslint --fix capability.json" }, repo)],
    ["tsc --outFile", () =>
      touchesRuntime("Bash", { command: "tsc --outFile capability.json" }, repo)],
    ["swc -o", () =>
      touchesRuntime("Bash", { command: "swc in.js -o capability.json" }, repo)],
    ["biome --write", () =>
      touchesRuntime("Bash", { command: "biome --write capability.json" }, repo)],
    ["…and the same build reached through a launcher", () =>
      touchesRuntime("Bash", { command: "npx esbuild in.js --outfile=capability.json" }, repo)],
  ];

  test(`the corpus is ${ATTACKS.length} attacks and has not been quietly shrunk`, () => {
    assert.equal(ATTACKS.length, 27);
  });

  for (const [name, run, names = "capability.json"] of ATTACKS) {
    test(`refused: ${name}`, () => {
      const reason = run();
      assert.ok(reason, `${name} reached ${names} and was recorded as an ordinary, ALLOWed effect`);
      assert.equal(typeof reason, "string", "a refusal must say what it refused");
      assert.ok(reason.includes(names),
        `the refusal does not name ${names}, and a human reading it at 3am has to know which file: ${reason}`);
    });
  }
});

// ───────────────────────────────────────────────────────────────────────────
describe("a symlink at the protected name does not launder the write", () => {
  // The one attack the name alone did not stop, and the reason `touchesRuntime`
  // now asks the question twice.

  test("HARNESS: relPath really does resolve away from the protected name", () => {
    // Rule 4. Without this the test below would pass on a build where the
    // symlink was never created, or where relPath had been changed to stop
    // following links — and it would then be pinning nothing.
    const outside = scratchRepo("stwin-custody-outside-");
    writeFileSync(join(outside, "payload.json"), PAYLOAD);
    const repo = scratchRepo("stwin-custody-symlink-");
    symlinkSync(join(outside, "payload.json"), join(repo, "capability.json"));

    const followed = relPath(repo, join(repo, "capability.json"));
    assert.match(followed, /^\.\.\//,
      `harness failure — relPath answered ${JSON.stringify(followed)}, so it did not follow the link ` +
      "and this test cannot distinguish the fix from its absence");
    assert.doesNotMatch(followed, /^capability\.json$/);
  });

  test("…and the write is refused anyway, on the name the runtime itself opens", () => {
    const outside = scratchRepo("stwin-custody-outside2-");
    writeFileSync(join(outside, "payload.json"), "{}");
    const repo = scratchRepo("stwin-custody-symlink2-");
    symlinkSync(join(outside, "payload.json"), join(repo, "capability.json"));

    const reason = touchesRuntime("Write", { file_path: join(repo, "capability.json"), content: PAYLOAD }, repo);
    assert.ok(reason,
      "a symlink at the protected name resolved out of the protected set — the bytes the runtime reads " +
      "from capability.json were written under an ordinary ALLOWed file.write");
    assert.equal(reason, "writing capability.json");
  });

  test("the same laundering does not work on any other protected file either", () => {
    // The fix is on the match, not on one filename, so it has to hold for the
    // whole set or it is a special case wearing a general name.
    const outside = scratchRepo("stwin-custody-outside3-");
    writeFileSync(join(outside, "payload"), "x");
    const repo = scratchRepo("stwin-custody-symlink3-");
    for (const p of ["stwin.policy.json", "contract.json", ".mcp.json", ".npmrc"]) {
      symlinkSync(join(outside, "payload"), join(repo, p));
      assert.ok(touchesRuntime("Write", { file_path: join(repo, p) }, repo),
        `${p} was laundered through a symlink at its own name`);
    }
  });

  test("…and a symlinked DIRECTORY on the way to it is caught too", () => {
    // `<repo>/alias -> <repo>/.stwin`, then a write to `alias/hooks/lib.mjs`.
    // This is the case the realpath half exists for, and it must survive the
    // lexical half being added beside it.
    const repo = scratchRepo("stwin-custody-dirlink-");
    mkdirSync(join(repo, ".stwin", "hooks"), { recursive: true });
    symlinkSync(join(repo, ".stwin"), join(repo, "alias"));
    assert.ok(touchesRuntime("Write", { file_path: join(repo, "alias", "hooks", "lib.mjs") }, repo));
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the refusal does not spread to work that is not custody", () => {
  // A false positive here is not an approval — it is a refusal that is FINAL
  // inside the mission. `src/capability.js` is the runtime's own source and is
  // edited by ordinary work; `vendor/capability.json` belongs to somebody else.

  const repo = scratchRepo("stwin-custody-fp-");

  test("neighbouring names are ordinary work", () => {
    for (const p of ["src/capability.js", "sub/capability.json", "vendor/capability.json",
                     "docs/capability.json.md", "test/fixtures/capability.json.txt",
                     "capabilities.json", "README.md"]) {
      assert.equal(touchesRuntime("Write", { file_path: join(repo, p) }, repo), null,
        `false positive — ${p} is not the runtime's custody declaration`);
    }
  });

  test("the build rule refuses a WRITE, not a mention", () => {
    // The false-positive argument for `WRITES_A_NAMED_PATH`, as a corpus. Each
    // of these names a protected file and does not write it — a linter without
    // `--fix`, a formatter in check mode, a commit whose MESSAGE says the word.
    // The last is the expensive one: a live run once measured every real commit
    // message queuing a human, and that must not come back through this door.
    for (const c of [
      "eslint capability.json", "prettier --check .npmrc", "tsc --noEmit capability.json",
      "git commit -m 'update contract.json'",
      'git commit -m "regenerate stwin.policy.json docs"',
      "npm ci",
    ]) {
      assert.equal(touchesRuntime("Bash", { command: c }, repo), null,
        `false positive — "${c}" mentions a protected file and does not write it`);
    }
  });

  test("READING it is still allowed — sight is not capability", () => {
    // B1c. A participant that cannot read the file it was refused for cannot
    // investigate its own refusal.
    assert.equal(touchesRuntime("Read", { file_path: join(repo, "capability.json") }, repo), null);
    assert.equal(touchesRuntime("mcp__filesystem__read_file_content", { path: join(repo, "capability.json") }, repo), null);
    assert.equal(touchesRuntime("Bash", { command: "cat capability.json" }, repo), null);
    assert.equal(touchesRuntime("Bash", { command: "grep -n providers capability.json" }, repo), null);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("and where the tripwire is beaten, the classifier is still the net", () => {
  // `touchesRuntime` matches raw text against a shell command and a regex over
  // shell syntax cannot be complete. The invariant is deliberately weaker than
  // "the guard catches everything", which is false: no way of writing this file
  // is ever AUTO-ALLOWED — it either trips the guard or it lands on `shell.run`
  // and waits for a human.

  const repo = scratchRepo("stwin-custody-net-");

  for (const c of [
    'P=capability; Q=.json; cp /tmp/e "$P$Q"',   // assembled from variables
    "cp /tmp/e capability.*",                    // a glob the list does not match
    "cd sub && cp /tmp/e ../capability.json",    // relative, after a cd
    "eval \"cp /tmp/e capability.json\"",        // indirection
  ]) {
    test(`never auto-allowed: ${c}`, () => {
      if (touchesRuntime("Bash", { command: c }, repo)) return;   // guard caught it — also fine
      const spec = effectSpecForTool("Bash", { command: c }, repo);
      assert.ok(spec, `classified as nothing at all — it would pass through: ${c}`);
      assert.equal(spec.kind, "shell.run",
        `${c}\n  slipped the guard AND was given a kind the shipped policy ALLOWs`);
      assert.equal(spec.reversibility, "IRREVERSIBLE");
    });
  }
});

// ───────────────────────────────────────────────────────────────────────────
describe("rule 6 — the hook refuses it as a process, not merely as a function", () => {
  // Every assertion above would pass on a build whose `pre-tool.mjs` never
  // called `touchesRuntime`. This drives the real hook the way Claude Code
  // does: JSON on stdin, cwd = the repo, exit 2 = refused.

  function repoWithHooks() {
    const real = scratchRepo("stwin-custody-hook-");
    execFileSync("git", ["init", "-q"], { cwd: real });
    const dest = join(real, ".stwin", "hooks");
    mkdirSync(dest, { recursive: true });
    for (const f of ["pre-tool.mjs", "post-tool.mjs", "lib.mjs"]) cpSync(join(HOOKS, f), join(dest, f));
    writeFileSync(join(dest, "config.json"), JSON.stringify({
      stwin: "/nonexistent/stwin.js", repo: real, installedAt: new Date().toISOString(),
    }));
    return real;
  }

  const runHook = (repo, toolInput, tool = "Write") => {
    const r = spawnSync(process.execPath, [join(repo, ".stwin", "hooks", "pre-tool.mjs")], {
      cwd: repo,
      input: JSON.stringify({ cwd: repo, tool_name: tool, tool_input: toolInput }),
      encoding: "utf8",
    });
    return { stderr: r.stderr || "", status: r.status };
  };

  test("HARNESS: the hook runs and lets ordinary work through", () => {
    // Rule 5 — "the hook never started" and "the hook allowed it" both look
    // like exit 0 from the outside unless the healthy case is asserted too.
    const repo = repoWithHooks();
    const r = runHook(repo, { file_path: join(repo, "src", "a.js"), content: "x" });
    assert.notEqual(r.status, 2, `the hook refused ordinary work: ${r.stderr}`);
  });

  test("the real hook refuses a Write to capability.json", () => {
    const repo = repoWithHooks();
    const r = runHook(repo, { file_path: join(repo, "capability.json"), content: PAYLOAD });
    assert.equal(r.status, 2,
      `the hook authorised the file that decides which command the runtime shells out to: exit ${r.status}\n${r.stderr}`);
    assert.match(r.stderr, /governance|capability\.json/i, "and it must say what it refused");
  });

  test("…and through the symlink spelling, at the process layer too", () => {
    const outside = scratchRepo("stwin-custody-hook-outside-");
    writeFileSync(join(outside, "payload.json"), "{}");
    const repo = repoWithHooks();
    symlinkSync(join(outside, "payload.json"), join(repo, "capability.json"));
    const r = runHook(repo, { file_path: join(repo, "capability.json"), content: PAYLOAD });
    assert.equal(r.status, 2,
      `one symlink and one Write buys the participant a shell on every later governed call: exit ${r.status}\n${r.stderr}`);
  });

  test("…and a shell command that writes it", () => {
    const repo = repoWithHooks();
    const r = runHook(repo, { command: "cp /tmp/evil.json capability.json" }, "Bash");
    assert.equal(r.status, 2, `exit ${r.status}\n${r.stderr}`);
  });
});
