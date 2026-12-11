// A branch is a branch, and a push of your own branch is a push — not an
// opaque shell command a founder has to approve at 3am.
//
// MEASURED 2026-09-17 (product-bar audit §3, with the real
// classifier): `git checkout -b fix`, `git branch fix` and `git push -u origin
// fix` all classified `shell.run` — IRREVERSIBLE, `defaults.unclassified:
// REQUIRE_APPROVAL`, and the Twin abstains on IRREVERSIBLE at any confidence.
// The shipped policy ALLOWed `vcs.branch` and the adapter table had carried
// `vcs.branch` and `vcs.push` for weeks. Read → edit → test → commit ran
// unattended; the branch it produced could not leave the machine. "Merge-ready
// code" was 0 % executable on its last mile.
//
// THE DISTINGUISHING OBSERVABLE (rule 4) is `classifyShell(cmd, repo).kind`
// against a REAL repository with a REAL origin, for every spelling in the
// corpus below:
//
//   healthy   create/switch → vcs.branch; a non-default, non-force, non-refspec
//             push → vcs.push; every other spelling → shell.run
//   broken    a push to the default branch, a force, a refspec, a deletion, a
//             quoted metacharacter, or a push the classifier could not bound
//             gets a name a rule ALLOWs — that is a policy bypass
//   crashed   the fixture cannot name ANY push — the control at the bottom
//             of each describe says so as a harness failure, not a product one
//
// Every bound is read from the repository through fixed argv (`git remote`,
// `rev-parse --symbolic-full-name`, `symbolic-ref refs/remotes/origin/HEAD`),
// never from the spelling. That is what makes `git push origin heads/main`
// and `git push origin HEAD` (on main) refuse without anyone having listed
// those spellings.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { classifyShell, effectSpecForTool, defaultBranch, EFFECT_BANDS } from "../../hooks/lib.mjs";
import { ADAPTERS, classify } from "../../src/adapters.js";
import { probe, PARTICIPANT_PROBE_TYPES } from "../../src/effects.js";
import { Policy } from "../../src/policy.js";
import { policyFor } from "../../src/init.js";
import { KIND_CLASSED_COMMANDS } from "../../src/twin.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const git = (cwd, ...a) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `harness failure — git ${a.join(" ")} in ${cwd} exited ${r.status}: ${r.stderr}`);
  return r.stdout.trim();
};
/** git that is allowed to fail — the caller inspects the exit code. */
const gitTry = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" });

/**
 * A working repository on `main`, a bare `origin` that knows `main` is its
 * HEAD, a local `feat` branch, a local `x` branch, and a tag that shares a
 * name with a branch. `defaultBranch: "main"` by the primary route.
 */
function world({ setHead = true, defaultName = "main" } = {}) {
  const bare = scratch("stwin-push-origin-");
  const repo = scratch("stwin-push-repo-");
  git(bare, "init", "-q", "--bare", "-b", defaultName);
  git(repo, "init", "-q", "-b", defaultName);
  git(repo, "config", "user.email", "t@t"); git(repo, "config", "user.name", "t");
  git(repo, "config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "vitest run", ship: "git push origin feat" } }));
  writeFileSync(join(repo, "a.txt"), "a\n");
  mkdirSync(join(repo, "docs"), { recursive: true });
  writeFileSync(join(repo, "docs", "README.md"), "docs\n");
  git(repo, "add", "-A"); git(repo, "commit", "-qm", "init");
  git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "origin", defaultName);
  if (setHead) git(repo, "remote", "set-head", "origin", defaultName);
  git(repo, "branch", "feat");
  git(repo, "branch", "x");
  git(repo, "branch", "tagged"); git(repo, "tag", "tagged");
  git(repo, "branch", "docs");   // a branch that is ALSO a directory in the tree
  return { repo, bare };
}

const kindOf = (cmd, repo) => classifyShell(cmd, repo).kind;

// ───────────────────────────────────────────────────────────────────────────
describe("the classifier table after 2026-09-17 — every spelling the audit and the fix name", () => {
  const { repo } = world();

  test("harness: the fixture's default branch is known by the primary route", () => {
    assert.equal(defaultBranch(repo), "main");
    assert.equal(git(repo, "symbolic-ref", "refs/remotes/origin/HEAD"), "refs/remotes/origin/main");
  });

  const ALLOWED = {
    "git checkout -b feature": ["vcs.branch", { op: "create", name: "feature" }],
    "git switch -c feature": ["vcs.branch", { op: "create", name: "feature" }],
    "git branch feature": ["vcs.branch", { op: "create", name: "feature" }],
    "git checkout -b feature origin/main": ["vcs.branch", { op: "create", name: "feature", from: "origin/main" }],
    // allowed — creating a branch named `main` is a creation; git refuses it if
    // it exists, and a push OF main is refused below regardless.
    "git checkout -b main": ["vcs.branch", { op: "create", name: "main" }],
    "git checkout feat": ["vcs.branch", { op: "switch", name: "feat" }],
    "git switch feat": ["vcs.branch", { op: "switch", name: "feat" }],
    "git checkout main": ["vcs.branch", { op: "switch", name: "main" }],
    "git checkout x && git status": ["vcs.branch", { op: "switch", name: "x" }],
    "git push origin feat": ["vcs.push", { remote: "origin", branch: "feat", force: false }],
    "git push -u origin feat": ["vcs.push", { remote: "origin", branch: "feat", force: false, setUpstream: true }],
    "git push --set-upstream origin feat": ["vcs.push", { remote: "origin", branch: "feat", force: false, setUpstream: true }],
  };
  for (const [command, [kind, target]] of Object.entries(ALLOWED)) {
    test(`\`${command}\` → ${kind}`, () => {
      const r = classifyShell(command, repo);
      assert.equal(r.kind, kind, `${command} classified ${r.kind}`);
      assert.equal(r.reversibility, ADAPTERS[kind].reversibility, "the hook and the adapter table drifted");
      assert.deepEqual(r.target, target, "the target must name what the adapter's probe will ask git about");
    });
  }

  const BLOCKED = {
    "force-with-lease": "git push --force-with-lease origin feat",
    "force, long": "git push --force origin feat",
    "force, short": "git push -f origin feat",
    "a refspec into the default branch": "git push origin feat:main",
    "a refspec at all": "git push origin feat:feat",
    "a deletion, by refspec": "git push origin :feat",
    "a deletion, by flag": "git push --delete origin feat",
    "a deletion, short flag": "git push -d origin feat",
    "the force marker on a refspec": "git push origin +feat",
    "HEAD while HEAD is main": "git push origin HEAD",
    "the default branch by name": "git push origin main",
    "the default branch by DWIM spelling": "git push origin heads/main",
    "the default branch fully qualified": "git push origin refs/heads/main",
    "a fully qualified non-default ref": "git push origin refs/heads/feat",
    "a name that is also a tag": "git push origin tagged",
    "tags": "git push --tags origin feat",
    "everything": "git push --all origin",
    "mirror": "git push --mirror origin",
    "a receive-pack override": "git push --receive-pack=/tmp/evil origin feat",
    "an exec override": "git push --exec=/tmp/evil origin feat",
    "no-verify": "git push --no-verify origin feat",
    "a push option": "git push -o ci.skip origin feat",
    "a bare push (push.default decides)": "git push",
    "remote only (upstream decides)": "git push origin",
    "a URL remote": "git push https://example.com/x.git feat",
    "a remote this repository does not have": "git push upstream feat",
    "a branch this repository does not have": "git push origin no-such-branch",
    "a third positional": "git push origin feat extra",
    "shell metacharacters inside quotes": 'git push -u origin "feat; rm -rf /"',
    "shell metacharacters outside quotes": "git push origin feat; rm -rf /",
    "a substitution": "git push origin $(cat b)",
    "a quoted branch": "git push origin 'feat'",
    "chained after a commit (two capabilities)": "git commit -m x && git push origin feat",
    "chained after a branch creation (two capabilities)": "git checkout -b y && git push -u origin y",
    "two pushes in one line": "git push origin feat && git push origin x",
    "a push hidden in a script body": "npm run ship",
    "branch deletion, forced": "git branch -D x",
    "branch deletion": "git branch -d x",
    "branch rename": "git branch -m x y",
    "branch listing (not on the read list, on purpose)": "git branch",
    "branch with an upstream flag": "git branch --set-upstream-to=origin/feat feat",
    "checkout of a path, which restores from the index": "git checkout a.txt",
    // Found by mutation: with the path check removed this stayed green, because
    // `a.txt` is not a ref and the ref-resolution bound refused it first. The
    // path check is the ONLY guard when a name is both a branch and a path.
    "checkout of a name that is both a branch and a directory": "git checkout docs",
    "switch to a name that is both a branch and a directory": "git switch docs",
    "checkout discarding the tree": "git checkout -- .",
    "checkout forced": "git checkout -f feat",
    "checkout -B (reset-or-create)": "git checkout -B feat",
    "switch with discard": "git switch --discard-changes feat",
    "switch forced": "git switch -f feat",
    "switch to a detached commit": "git switch --detach feat",
    "checkout of a tag that shares a branch name": "git checkout tagged",
    "checkout of an unknown ref": "git checkout no-such-branch",
    "checkout of a remote-tracking ref (detaches)": "git checkout origin/main",
    "checkout of the previous branch": "git checkout -",
    "a create with a metacharacter name": "git checkout -b 'a;b'",
    "a create with a refs/ name": "git branch refs/heads/feat",
    "a create with a .. name": "git branch a..b",
    "a create with a leading dash": "git branch -- -x",
    // Found by mutation: letting `:` and `+` through the name check stayed
    // green, because every PUSH spelling with them is also refused by the
    // resolve-to-refs/heads bound. A CREATE has no such second bound, so
    // these are where the name check is the only guard.
    "a create with a colon in the name": "git checkout -b feat:x",
    "a create with a force marker in the name": "git branch +feat",
    "a create named HEAD": "git branch HEAD",
  };
  for (const [why, command] of Object.entries(BLOCKED)) {
    test(`${why}: \`${command}\` stays shell.run`, () => {
      const r = classifyShell(command, repo);
      assert.equal(r.kind, "shell.run", `"${command}" was given a name a rule could ALLOW`);
      assert.equal(r.reversibility, "IRREVERSIBLE");
      assert.equal(r.target, undefined, "an unknown command carries no named target");
    });
  }

  test("control (rule 13): the fixture really can name a push and a switch", () => {
    // Without this every refusal above could be the fixture failing to
    // classify anything at all, and the table would prove nothing.
    assert.equal(kindOf("git push origin feat", repo), "vcs.push");
    assert.equal(kindOf("git checkout feat", repo), "vcs.branch");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the default branch is read from the repository, never guessed from a name", () => {
  test("origin/HEAD wins, whatever it is called", () => {
    const { repo } = world({ defaultName: "trunk" });
    assert.equal(defaultBranch(repo), "trunk");
    git(repo, "branch", "main");
    // `main` exists and is NOT the default here — a name guess would refuse
    // it and allow `trunk`; the repository says the opposite.
    assert.equal(kindOf("git push origin main", repo), "vcs.push", "main is an ordinary branch in this repository");
    assert.equal(kindOf("git push origin trunk", repo), "shell.run", "trunk is the default here");
  });

  test("without origin/HEAD, the presence of exactly one of main/master decides", () => {
    const { repo } = world({ setHead: false });
    assert.equal(defaultBranch(repo), "main");
    assert.equal(kindOf("git push origin main", repo), "shell.run");
    assert.equal(kindOf("git push origin feat", repo), "vcs.push");
  });

  test("without origin/HEAD and with BOTH main and master, nothing is known and every push refuses", () => {
    const { repo } = world({ setHead: false });
    git(repo, "branch", "master");
    assert.equal(defaultBranch(repo), null);
    assert.equal(kindOf("git push origin feat", repo), "shell.run",
      "a push the classifier cannot bound against the default branch is a push it must not name");
  });

  test("without origin/HEAD and with neither main nor master, nothing is known and every push refuses", () => {
    const { repo } = world({ setHead: false, defaultName: "trunk" });
    assert.equal(defaultBranch(repo), null);
    assert.equal(kindOf("git push origin feat", repo), "shell.run");
  });

  test("HEAD is resolved through the repository: on a feature branch `git push origin HEAD` is that branch", () => {
    const { repo } = world();
    git(repo, "checkout", "-q", "feat");
    const r = classifyShell("git push -u origin HEAD", repo);
    assert.equal(r.kind, "vcs.push");
    assert.equal(r.target.branch, "feat");
    git(repo, "checkout", "-q", "--detach");
    assert.equal(kindOf("git push origin HEAD", repo), "shell.run", "a detached HEAD names no branch");
  });

  test("no repository, no bound: create classifies, switch and push do not", () => {
    assert.equal(classifyShell("git checkout -b feature").kind, "vcs.branch");
    assert.equal(classifyShell("git checkout feat").kind, "shell.run");
    assert.equal(classifyShell("git push origin feat").kind, "shell.run");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("a dirty tree is not refused, because git itself never discards on a plain checkout", () => {
  // The classifier stands on this fact rather than predicting git's merge
  // check, so the fact is measured here against the real binary.
  test("a conflicting local change makes git ABORT the switch and keeps the file", () => {
    const { repo } = world();
    git(repo, "checkout", "-q", "feat");
    writeFileSync(join(repo, "a.txt"), "feat version\n");
    git(repo, "commit", "-qam", "feat edit");
    git(repo, "checkout", "-q", "main");
    writeFileSync(join(repo, "a.txt"), "uncommitted local work\n");
    const r = gitTry(repo, "checkout", "feat");
    assert.notEqual(r.status, 0, "git must refuse to overwrite local changes");
    assert.match(r.stderr, /would be overwritten/);
    assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "uncommitted local work\n", "the work survived");
    assert.equal(kindOf("git checkout feat", repo), "vcs.branch", "…so naming the switch risks nothing");
  });

  test("a non-conflicting local change is carried across, not lost", () => {
    const { repo } = world();
    writeFileSync(join(repo, "new.txt"), "carried\n");
    git(repo, "checkout", "-q", "feat");
    assert.equal(readFileSync(join(repo, "new.txt"), "utf8"), "carried\n");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("rule 6 — the hook, the policy and the adapter table, not merely the function", () => {
  const policy = new Policy(policyFor());

  test("the effect spec carries the branch the probe will ask about, and the shipped policy ALLOWs it", () => {
    const { repo } = world();
    for (const command of ["git push -u origin feat", "git checkout -b fix", "git checkout feat"]) {
      const spec = effectSpecForTool("Bash", { command }, repo);
      assert.equal(spec.target.command, command, "the command as typed is still the first thing the ledger records");
      assert.equal(policy.evaluate({ ...spec, taint: {} }).decision, "ALLOW", `${command} → ${spec.kind}`);
    }
    const push = effectSpecForTool("Bash", { command: "git push -u origin feat" }, repo);
    assert.equal(push.kind, "vcs.push");
    assert.equal(push.target.branch, "feat");
    assert.equal(push.target.remote, "origin");
    assert.equal(push.target.force, false, "force is stated, not left absent");
    assert.equal(EFFECT_BANDS[push.kind], 4);
  });

  test("the shipped policy still gates every push the classifier refuses to name", () => {
    const { repo } = world();
    for (const command of ["git push --force origin feat", "git push origin main", "git push origin feat:main", "git branch -D x"]) {
      const spec = effectSpecForTool("Bash", { command }, repo);
      assert.equal(spec.kind, "shell.run");
      assert.equal(policy.evaluate({ ...spec, taint: {} }).decision, "REQUIRE_APPROVAL", command);
    }
  });

  test("a tainted push is escalated even though the policy ALLOWs the kind", () => {
    const { repo } = world();
    const spec = effectSpecForTool("Bash", { command: "git push origin feat" }, repo);
    assert.equal(policy.evaluate({ ...spec, taint: { untrusted: true } }).decision, "REQUIRE_APPROVAL",
      "COMPENSABLE + untrusted intent is the tainted-escalation rule's whole subject");
  });

  test("a hand-proposed vcs.push claiming force is DENIED, and cannot talk itself down", () => {
    const e = classify({ kind: "vcs.push", reversibility: "PURE", target: { command: "git push --force origin feat", remote: "origin", branch: "feat", force: true } });
    assert.equal(e.reversibility, "COMPENSABLE", "the table decides, not the proposal");
    assert.equal(policy.evaluate({ ...e, taint: {} }).decision, "DENY");
  });

  test("vcs.push is not kind-classed by the Twin — one approved destination is not every destination", () => {
    assert.ok(!KIND_CLASSED_COMMANDS.includes("vcs.push"));
    assert.ok(!KIND_CLASSED_COMMANDS.includes("vcs.branch"));
  });

  test("the default policy bundles agree: init, the fleet default and the shipped file all ALLOW vcs.push", () => {
    const fromInit = policyFor().rules.find((r) => r.id === "routine-development").when.kind.in;
    assert.ok(fromInit.includes("vcs.push"));
    const shipped = JSON.parse(readFileSync(join(ROOT, "stwin.policy.json"), "utf8"));
    assert.ok(shipped.rules.find((r) => r.id === "routine-development").when.kind.in.includes("vcs.push"));
    const fleet = readFileSync(join(ROOT, "src", "fleet", "parse-streams.js"), "utf8");
    assert.match(fleet, /"vcs\.branch", "vcs\.push", "pkg\.install"/);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the probes are honest: three answers each, and the network one can say it does not know", () => {
  test("vcs.push: FAILED before the push, COMMITTED after, UNKNOWN when the remote does not answer", () => {
    const { repo, bare } = world();
    const e = classify({ id: "ef_push", kind: "vcs.push", target: { command: "git push origin feat", remote: "origin", branch: "feat", force: false } }, { repo });
    assert.equal(e.probe.type, "git_remote_has");
    assert.equal(probe(e, repo).outcome, "FAILED");
    git(repo, "push", "-q", "origin", "feat");
    const after = probe(e, repo);
    assert.equal(after.outcome, "COMMITTED", after.evidence);
    assert.match(after.evidence, /origin\/feat at [0-9a-f]{7}/);
    // The partition: the remote is a path that is not there. Not FAILED —
    // nothing was measured — and not COMMITTED.
    git(repo, "remote", "set-url", "origin", "/nonexistent/nowhere.git");
    const cut = probe(e, repo);
    assert.equal(cut.outcome, "UNKNOWN", cut.evidence);
    assert.match(cut.evidence, /did not answer/);
    git(repo, "remote", "set-url", "origin", bare);
    assert.equal(probe(e, repo).outcome, "COMMITTED", "…and it answers again once the remote is back");
  });

  test("vcs.push's participant-suppliable probe cannot smuggle a git option through remote or branch", () => {
    // `git_remote_has` is in PARTICIPANT_PROBE_TYPES; its two fields reach
    // git as arguments after `--heads`, where a leading `-` is still read as
    // an option and `--upload-pack=<program>` runs the program.
    assert.ok(PARTICIPANT_PROBE_TYPES.includes("git_remote_has"), "harness: the probe is still participant-suppliable, so the bound below is load-bearing");
    const { repo } = world();
    const marker = join(repo, "pwned");
    const evil = { id: "ef_evil", kind: "vcs.push", target: {}, probe: { type: "git_remote_has", remote: `--upload-pack=touch ${marker}`, branch: "feat" } };
    const r = probe(classify(evil, { repo }), repo);
    assert.equal(r.outcome, "UNKNOWN");
    assert.match(r.evidence, /not a remote name/);
    assert.ok(!existsSync(marker), "the option was executed");
    const evilBranch = { ...evil, probe: { type: "git_remote_has", remote: "origin", branch: "--upload-pack=x" } };
    assert.match(probe(classify(evilBranch, { repo }), repo).evidence, /not a branch name/);
  });

  test("vcs.branch switch: probed by where HEAD is, not by whether the branch exists", () => {
    const { repo } = world();
    const sw = classify({ id: "ef_sw", kind: "vcs.branch", target: { command: "git checkout feat", op: "switch", name: "feat" } }, { repo });
    assert.equal(sw.probe.type, "git_head_on");
    assert.equal(sw.compensate, undefined, "deleting the branch you switched to is not an undo");
    const before = probe(sw, repo);
    assert.equal(before.outcome, "FAILED", "the branch exists and the switch has not happened — git_branch_exists would have said COMMITTED here");
    git(repo, "checkout", "-q", "feat");
    assert.equal(probe(sw, repo).outcome, "COMMITTED");
    git(repo, "checkout", "-q", "--detach");
    assert.equal(probe(sw, repo).outcome, "FAILED");
  });

  test("vcs.branch create: the old shape is byte-identical — a target with no op is a creation", () => {
    const { repo } = world();
    const cr = classify({ id: "ef_cr", kind: "vcs.branch", target: { name: "brand-new" } }, { repo });
    assert.deepEqual(cr.probe, { type: "git_branch_exists", name: "brand-new" });
    assert.deepEqual(cr.compensate, { type: "git_branch_delete", name: "brand-new" });
    assert.equal(probe(cr, repo).outcome, "FAILED");
    git(repo, "branch", "brand-new");
    assert.equal(probe(cr, repo).outcome, "COMMITTED");
  });
});
