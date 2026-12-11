// A HOOKED `npm install` RESOLVED UNKNOWN, AND QUARANTINED THE MISSION.
//
// The default policy `stwin init` writes ALLOWs `pkg.install` (routine
// development). The hook classifies `npm install`, `npm ci`, `yarn install`,
// `pnpm install` and `pip install <name>` as `pkg.install` and hands the CLI a
// target of `{ command }` and nothing else (hooks/lib.mjs, effectSpecForTool).
// The adapter built a probe ONLY from `target.lockfile`, a field the hook never
// sets, so the effect carried no probe. `probe()` answers COMMITTED for a
// probe-less effect only when the table calls the kind PURE, and `pkg.install`
// is REVERSIBLE — so, measured on main before this file:
//
//     effect resolve <id>   ->  UNKNOWN "no probe for pkg.install: …"  exit 6
//                               "a human has to answer it"
//
// and an UNKNOWN effect blocks `all-effects-resolved` (src/lifecycle.js), so the
// first mission that installs its dependencies — nearly every real repository —
// stops on a command its own policy permitted, and asks a human.
//
// THE WITNESS. The repository's own dependency record for the package manager
// the command names: `npm-shrinkwrap.json` / `package-lock.json`, `yarn.lock`,
// `pnpm-lock.yaml`, `bun.lock(b)`, `requirements*.txt` / `poetry.lock`. It is a
// `file_exists` probe on a RELATIVE path the adapter picks from a fixed table —
// no participant text becomes the path. It is also what the independent
// verifier installs from (`npm ci` when a lockfile is present, src/verify.js),
// which is why it is the record that matters.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): `probe(classify(spec), repo).outcome`.
// Broken: UNKNOWN with "no probe for pkg.install". Healthy: COMMITTED, and —
// rule 13, watched refusing — FAILED when the record the install writes is
// absent, so this is a probe and not a rubber stamp.
//
// WHAT THIS FILE DOES NOT COVER: `build.run`. A hooked `npm run build` resolves
// UNKNOWN for the same reason, and its fix is not in `src/adapters.js`: no probe
// type in the closed vocabulary of `src/effects.js` can witness an arbitrary
// build without a participant field, and the "re-derivable" outcome it would
// need does not exist there. That half belongs to the lane that owns
// `src/effects.js`. Nothing here pins its current UNKNOWN, so fixing it there
// breaks nothing here.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { must, ran } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

import { effectSpecForTool } from "../hooks/lib.mjs";
import { classify } from "../src/adapters.js";
import { probe } from "../src/effects.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");

/** A repository a stranger might bring: a manifest and, optionally, its records. */
function repo(files = {}) {
  const d = scratch("stwin-install-");
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", scripts: { test: "node --test" } }));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(d, name), body);
  return d;
}

/** The effect exactly as a hooked Bash call produces it, then classified. */
function hooked(command, d) {
  const spec = effectSpecForTool("Bash", { command }, d);
  assert.ok(spec, `the hook produced no effect for \`${command}\``);
  assert.equal(spec.kind, "pkg.install",
    `premise: the hook classifies \`${command}\` as pkg.install, got ${spec.kind}`);
  return classify(spec, { repo: d });
}

const LOCK = JSON.stringify({ name: "x", lockfileVersion: 3, packages: {} });

describe("a hooked install resolves against the repository's own dependency record", () => {
  for (const command of ["npm install", "npm ci", "npm i"]) {
    test(`\`${command}\` with package-lock.json present resolves COMMITTED, not UNKNOWN`, () => {
      const d = repo({ "package-lock.json": LOCK });
      const e = hooked(command, d);
      const r = probe(e, d);
      assert.equal(r.outcome, "COMMITTED", `${command}: ${r.evidence}`);
      assert.equal(e.adapter.probeAvailable, true);
      assert.deepEqual(e.probe, { type: "file_exists", path: "package-lock.json" });
    });
  }

  test("npm-shrinkwrap.json is the record when it exists — npm prefers it over package-lock.json", () => {
    const d = repo({ "npm-shrinkwrap.json": LOCK, "package-lock.json": LOCK });
    const e = hooked("npm install", d);
    assert.equal(e.probe.path, "npm-shrinkwrap.json");
    assert.equal(probe(e, d).outcome, "COMMITTED");
  });

  test("yarn and pnpm are read against their own lockfiles, not npm's", () => {
    const y = repo({ "yarn.lock": "# yarn lockfile v1\n", "package-lock.json": LOCK });
    const ye = hooked("yarn install", y);
    assert.equal(ye.probe.path, "yarn.lock");
    assert.equal(probe(ye, y).outcome, "COMMITTED");

    const p = repo({ "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
    const pe = hooked("pnpm install", p);
    assert.equal(pe.probe.path, "pnpm-lock.yaml");
    assert.equal(probe(pe, p).outcome, "COMMITTED");
  });

  test("pip install is read against the repository's requirements file", () => {
    const d = scratch("stwin-pip-");
    writeFileSync(join(d, "requirements.txt"), "requests==2.32.3\n");
    const spec = effectSpecForTool("Bash", { command: "pip install requests" }, d);
    assert.equal(spec.kind, "pkg.install", "premise: the hook classifies a named pip install as pkg.install");
    const e = classify(spec, { repo: d });
    assert.deepEqual(e.probe, { type: "file_exists", path: "requirements.txt" });
    assert.equal(probe(e, d).outcome, "COMMITTED");
  });
});

describe("it is a probe, not a rubber stamp (rule 13)", () => {
  test("with no lockfile yet, the witness is the one npm writes — FAILED until it exists, COMMITTED after", () => {
    const d = repo();
    const e = hooked("npm install", d);
    assert.deepEqual(e.probe, { type: "file_exists", path: "package-lock.json" });
    const before = probe(e, d);
    assert.equal(before.outcome, "FAILED", `nothing was installed yet: ${before.evidence}`);
    writeFileSync(join(d, "package-lock.json"), LOCK);
    assert.equal(probe(e, d).outcome, "COMMITTED");
  });

  test("a manager with no record in the repository and none it writes stays honestly UNKNOWN", () => {
    // pip writes no file into the repository, so with no requirements file
    // there is nothing in the tree to ask. Inventing a witness here would be
    // the fiction this runtime exists to refuse.
    const d = scratch("stwin-pip-bare-");
    const e = classify(effectSpecForTool("Bash", { command: "pip install requests" }, d), { repo: d });
    assert.equal(e.probe, undefined);
    assert.equal(probe(e, d).outcome, "UNKNOWN");
  });

  test("an install that names no command and no lockfile is still unprobeable", () => {
    const d = repo({ "package-lock.json": LOCK });
    const e = classify({ kind: "pkg.install", target: { name: "left-pad" } }, { repo: d });
    assert.equal(e.probe, undefined);
    assert.equal(probe(e, d).outcome, "UNKNOWN");
  });
});

describe("no participant text becomes the path", () => {
  test("the probe path is relative and drawn from a fixed table, whatever the command carries", () => {
    const d = repo({ "package-lock.json": LOCK });
    const outside = scratch("stwin-outside-");
    writeFileSync(join(outside, "package-lock.json"), LOCK);
    // A hand proposal can put anything in `command`; the hook never would.
    let probed = 0;
    for (const command of [
      `npm install --prefix ${outside}`,
      `npm install ../../${outside}/package-lock.json`,
      `cd ${outside} && npm install`,
      "npm install /etc/passwd",
    ]) {
      const e = classify({ kind: "pkg.install", target: { command } }, { repo: d });
      if (!e.probe) continue;                    // no witness is honest; a borrowed path is not
      probed++;
      assert.equal(e.probe.type, "file_exists");
      assert.equal(isAbsolute(e.probe.path), false, `absolute probe path for ${command}: ${e.probe.path}`);
      assert.ok(!e.probe.path.includes("/") && !e.probe.path.includes(".."),
        `the probe path came from the command: ${e.probe.path}`);
    }
    // Rule 11: a loop that skipped every case would assert nothing.
    assert.ok(probed >= 2, `expected the plain npm-install shapes to be probed, got ${probed}`);
  });

  test("a command that does not START with a package manager names no witness", () => {
    // `cd elsewhere && npm install` installs somewhere this repository's
    // record does not describe. The hook never builds it as pkg.install; a hand
    // proposal that does gets no borrowed witness.
    const d = repo({ "package-lock.json": LOCK });
    const e = classify({ kind: "pkg.install", target: { command: "cd /tmp && npm install" } }, { repo: d });
    assert.equal(e.probe, undefined);
  });

  test("a lockfile the proposal names explicitly still wins, exactly as before", () => {
    const d = repo({ "package-lock.json": LOCK });
    const e = classify({ kind: "pkg.install", target: { command: "npm install", lockfile: "package-lock.json", name: "x" } }, { repo: d });
    assert.equal(e.probe.type, "file_contains");
  });
});

describe("through the real CLI: a hooked npm install no longer stops the mission", () => {
  test("init --done-when, start, propose the hooked spec, resolve — exit 0 and COMMITTED on the ledger", () => {
    const d = repo({ "package-lock.json": LOCK });
    const home = scratch("stwin-install-home-");
    const keys = scratch("stwin-install-keys-");
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
      must("git", a, { cwd: d, stdio: "ignore" });
    must("git", ["add", "-A"], { cwd: d });
    must("git", ["commit", "-qm", "initial"], { cwd: d });
    const env = scrubbedStwinEnv({ STWIN_REPO: d, STWIN_KEY_HOME: keys, HOME: home });
    const st = (args, expect = 0) => must("node", [CLI, ...args], { cwd: d, env }, { expect, what: `stwin ${args.slice(0, 2).join(" ")}` });

    st(["init", "--done-when", "test -f done.txt", "--force"]);
    st(["start", "make done.txt exist"]);

    const spec = effectSpecForTool("Bash", { command: "npm install" }, d);
    assert.equal(spec.kind, "pkg.install");
    const proposed = st(["effect", "propose", JSON.stringify(spec)]);
    const { id, capability } = JSON.parse(proposed.stdout.trim().split("\n").pop());
    assert.ok(id && capability, `the default policy must ALLOW pkg.install: ${proposed.stdout}`);

    const r = ran("node", [CLI, "effect", "resolve", id, "--capability", capability], { cwd: d, env });
    assert.equal(r.status, 0, `effect resolve exited ${r.status} — 6 is "a human has to answer it"\n${r.stdout}\n${r.stderr}`);

    const events = readFileSync(join(d, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const resolved = events.filter((ev) => ev.type === "EffectResolved" && ev.payload.id === id);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].payload.outcome, "COMMITTED", resolved[0].payload.evidence);
    assert.ok(existsSync(join(d, "package-lock.json")));
  });
});
