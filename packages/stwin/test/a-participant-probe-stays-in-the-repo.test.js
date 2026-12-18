// A PROBE A PARTICIPANT NAMES READS ONLY THE REPOSITORY IT IS GOVERNED IN.
//
// The boundary: `vetProbe` checked only the TYPE of a participant-named probe,
// and `probe()` resolved the path as `isAbsolute(rel) ? rel : join(cwd, rel)`.
// So `{type:"file_sha", path:"/home/<op>/.config/some-tool/token", expect:<guess>}`
// was read by the runtime, as the runtime's UID, at `stwin effect resolve` and
// again in recovery — and the outcome (COMMITTED / FAILED) plus file_sha's
// twelve hex characters of evidence answer questions about a file the
// participant was never given: does it exist, does it contain this string,
// what does its hash start with. A content oracle on the operator's tokens.
//
// The sibling `dirs_exist` already refused absolute and `..` paths. This file
// pins the same boundary for the four path probes a participant may name:
//
//   absolute path            classify refuses  (UntrustedProbe)
//   a `..` segment           classify refuses  (UntrustedProbe)
//   repo-relative, present   classify accepts, probe COMMITTED
//   repo-relative, absent    classify accepts, probe FAILED — not UNKNOWN,
//                            so the guard did not turn every probe into "cannot tell"
//   a link in the repo that  probe UNKNOWN, and the evidence carries none of
//   resolves outside it      the outside file's hash
//   a runtime-built probe    unchanged: a hooked Write outside the repo still
//                            resolves COMMITTED (the stamp is the participant's)
//
// Rule 11, asked of the guard: the input that makes it stop being a check is a
// path whose SPELLING is in the repository and whose FILE is not. That is the
// symlink case, and it is why `probe()` compares real paths rather than trusting
// the string `vetProbe` already passed.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { classify } from "../src/adapters.js";
import { effectSpecForTool } from "../hooks/lib.mjs";
import { probe, UntrustedProbe, PARTICIPANT_NAMED } from "../src/effects.js";
import { measuredAsUnprivileged } from "./helpers/unprivileged.js";

// Two sibling temp directories: the repository, and an "operator" directory
// outside it holding a stand-in for a credential. Created through tmpdir(),
// whose macOS spelling (/var/…) is itself a symlink to /private/var/… — so the
// legitimate cases also prove the guard compares real paths on BOTH sides.
const base = mkdtempSync(join(tmpdir(), "stwin-probe-in-repo-"));
const repo = join(base, "repo");
const operator = join(base, "operator");
mkdirSync(repo);
mkdirSync(operator);
after(() => rmSync(base, { recursive: true, force: true }));

const SECRET = "operator-token-0123456789abcdef";
const secretFile = join(operator, "token");
writeFileSync(secretFile, SECRET);
const secretSha = createHash("sha256").update(SECRET).digest("hex");

writeFileSync(join(repo, "README.md"), "# repo\n");
const readmeSha = createHash("sha256").update("# repo\n").digest("hex");

const read = (probeSpec) => ({
  id: "ef-probe-boundary",
  kind: "file.read",
  target: { path: "README.md" },
  probe: probeSpec,
});

describe("a participant-named probe may not name a path outside the repository", () => {
  test("an absolute path outside the repository is refused at classify", () => {
    for (const type of ["file_exists", "file_sha", "file_contains", "file_absent_string"]) {
      const spec = { type, path: secretFile, expect: secretSha, needle: "operator" };
      assert.throws(
        () => classify(read(spec), { trusted: false, repo }),
        (err) => err instanceof UntrustedProbe,
        `${type} on an absolute path outside the repo must be refused`,
      );
    }
  });

  test("a `..` path is refused at classify, however it is spelled", () => {
    for (const path of ["../outside.txt", "../operator/token", "sub/../../operator/token", ".."]) {
      assert.throws(
        () => classify(read({ type: "file_exists", path }), { trusted: false, repo }),
        (err) => err instanceof UntrustedProbe,
        `${JSON.stringify(path)} must be refused`,
      );
    }
  });

  test("the refusal says what was refused and why, not that the probe would be executed", () => {
    let err;
    try { classify(read({ type: "file_sha", path: "../operator/token", expect: "x" }), { trusted: false, repo }); }
    catch (e) { err = e; }
    assert.ok(err instanceof UntrustedProbe, "expected an UntrustedProbe refusal");
    assert.match(err.message, /inside (this|the) repository/i);
    assert.doesNotMatch(err.message, /would be executed/,
      "a path refusal must not claim the probe would be executed — it is read, not run");
  });

  test("a trusted (runtime-built) probe is not refused for its path", () => {
    // Keeps today's behaviour at classify: the refusal is about who NAMED it.
    const out = classify(read({ type: "file_exists", path: secretFile }), { trusted: true, repo });
    assert.equal(out.probe.path, secretFile);
  });
});

describe("a repo-relative probe still works", () => {
  test("present file: classify accepts and the probe is COMMITTED", () => {
    const ef = classify(read({ type: "file_sha", path: "README.md", expect: readmeSha }), { trusted: false, repo });
    assert.deepEqual(probe(ef, repo).outcome, "COMMITTED");
    const ex = classify(read({ type: "file_exists", path: "README.md" }), { trusted: false, repo });
    assert.equal(probe(ex, repo).outcome, "COMMITTED");
  });

  test("absent file inside the repository is FAILED, not UNKNOWN", () => {
    const ef = classify(read({ type: "file_exists", path: "not-written-yet/x.txt" }), { trusted: false, repo });
    assert.equal(probe(ef, repo).outcome, "FAILED");
  });

  test("the realpath spelling of the repository is the same repository", () => {
    // /var/… vs /private/var/… on macOS: the guard must not refuse its own tree.
    const ef = classify(read({ type: "file_exists", path: "README.md" }), { trusted: false, repo });
    assert.equal(probe(ef, realpathSync(repo)).outcome, "COMMITTED");
  });
});

describe("a link inside the repository does not carry a probe outside it", () => {
  const link = join(repo, "innocent.txt");
  symlinkSync(secretFile, link);
  const dangling = join(repo, "dangling.txt");
  symlinkSync(join(operator, "does-not-exist"), dangling);
  const dirLink = join(repo, "opdir");
  symlinkSync(operator, dirLink);

  test("the spelling is repo-relative, so classify accepts it", () => {
    assert.doesNotThrow(() =>
      classify(read({ type: "file_exists", path: "innocent.txt" }), { trusted: false, repo }));
  });

  test("file_sha through the link is UNKNOWN and leaks no hash", () => {
    const ef = classify(read({ type: "file_sha", path: "innocent.txt", expect: secretSha }), { trusted: false, repo });
    const r = probe(ef, repo);
    assert.equal(r.outcome, "UNKNOWN", `the outside file was read: ${JSON.stringify(r)}`);
    assert.ok(!r.evidence.includes(secretSha.slice(0, 12)), `evidence leaked the hash: ${r.evidence}`);
  });

  test("file_exists / file_contains through the link are UNKNOWN", () => {
    for (const spec of [
      { type: "file_exists", path: "innocent.txt" },
      { type: "file_contains", path: "innocent.txt", needle: "operator-token" },
      { type: "file_absent_string", path: "innocent.txt", needle: "nope" },
      { type: "file_exists", path: "opdir/token" },
    ]) {
      const r = probe(classify(read(spec), { trusted: false, repo }), repo);
      assert.equal(r.outcome, "UNKNOWN", `${JSON.stringify(spec)} -> ${JSON.stringify(r)}`);
    }
  });

  test("a dangling link is UNKNOWN, so FAILED-vs-UNKNOWN is no existence oracle", () => {
    const r = probe(classify(read({ type: "file_exists", path: "dangling.txt" }), { trusted: false, repo }), repo);
    assert.equal(r.outcome, "UNKNOWN", JSON.stringify(r));
  });

  test("a participant cannot strip or forge the stamp that holds it to the repository", () => {
    // `vetProbe` writes `namedBy` over whatever the proposal carried, so a
    // proposal claiming to be runtime-built is still read by real path.
    for (const namedBy of ["runtime", "adapter", undefined, null, ""]) {
      const ef = classify(read({ type: "file_sha", path: "innocent.txt", expect: secretSha, namedBy }), { trusted: false, repo });
      const r = probe(ef, repo);
      assert.equal(r.outcome, "UNKNOWN", `namedBy=${JSON.stringify(namedBy)} -> ${JSON.stringify(r)}`);
    }
  });

  test("the stamp survives the ledger, so recovery re-probes under the same boundary", () => {
    const ef = classify(read({ type: "file_exists", path: "innocent.txt" }), { trusted: false, repo });
    const revived = JSON.parse(JSON.stringify(ef));
    assert.equal(probe(revived, repo).outcome, "UNKNOWN", "the outside file was read after a JSON round-trip");
  });
});

// A TRAILING SLASH IS NOT A WAY THROUGH THE LINK.
//
// The refuting finding against the first version of this guard (swarm batch 4,
// BACKLOG #52): `innocent.txt/`, where innocent.txt links to a file outside the
// repository, passed the spelling check. lstat of `…/innocent.txt/` follows the
// link and throws ENOTDIR; the walk-up read every lstat error as "not present",
// climbed to the repository root and re-joined the name WITHOUT the slash — so
// the string the probe then read was the link itself, never realpath-checked.
// file_sha answered COMMITTED with twelve hex of the outside file's hash, and
// file_contains answered a needle. `main` answers FAILED "file absent" for the
// same spelling, so that was a regression, not just a hole left open.
//
// Rule 11, asked again: the input that made the guard stop being a check was a
// spelling that names one string and reads another. So the spelling is refused
// (a trailing `/`, a `.` or an empty segment), the walk-up climbs only on
// ENOENT, and the exact string the read uses is the one realpath-checked.

/** True when the evidence carries any run of 4+ hex characters from `sha`. */
const leaksHash = (evidence, sha) =>
  (String(evidence).match(/[0-9a-f]{4,}/gi) || []).some((run) => sha.includes(run.toLowerCase()));

describe("a trailing slash, a `.` or an empty segment does not carry a probe through a link", () => {
  const SLASHED = [
    { type: "file_sha", path: "innocent.txt/", expect: secretSha },
    { type: "file_contains", path: "innocent.txt/", needle: "operator-token" },
    { type: "file_exists", path: "innocent.txt/" },
    { type: "file_absent_string", path: "innocent.txt/", needle: "not-in-the-secret" },
  ];

  for (const spec of SLASHED) {
    test(`${spec.type} on \`innocent.txt/\` is refused at classify`, () => {
      assert.throws(
        () => classify(read(spec), { trusted: false, repo }),
        (err) => err instanceof UntrustedProbe,
        `${JSON.stringify(spec)} was accepted`,
      );
    });

    test(`${spec.type} on \`innocent.txt/\` in a stamped probe (a ledger record read back in recovery) is not COMMITTED and leaks no hash`, () => {
      const r = probe(read({ ...spec, namedBy: PARTICIPANT_NAMED }), repo);
      assert.notEqual(r.outcome, "COMMITTED", `${JSON.stringify(spec)} -> ${JSON.stringify(r)}`);
      assert.ok(!leaksHash(r.evidence, secretSha), `${JSON.stringify(spec)} leaked the outside hash: ${r.evidence}`);
      assert.ok(!String(r.evidence).includes(SECRET), `${JSON.stringify(spec)} leaked the outside content: ${r.evidence}`);
    });
  }

  test("a `.` segment, an empty segment or a trailing slash is refused, whatever it names", () => {
    for (const path of ["innocent.txt//", "innocent.txt/.", "./innocent.txt", "./README.md", ".",
                        "sub/./x", "sub//x", "README.md/", "opdir/"]) {
      assert.throws(
        () => classify(read({ type: "file_exists", path }), { trusted: false, repo }),
        (err) => err instanceof UntrustedProbe,
        `${JSON.stringify(path)} must be refused`,
      );
    }
  });

  test("an lstat error other than ENOENT is UNKNOWN, never `not present`", () => {
    // Root reads a mode-000 directory: as root this runs as an unprivileged uid (test/helpers/unprivileged.js).
    if (measuredAsUnprivileged("an lstat error other than ENOENT is UNKNOWN, never `not present`", import.meta.url)) return;
    // A directory the runtime cannot search: lstat of a child throws EACCES.
    // Reading that as "not present" answered FAILED — "I checked, and it is not
    // there" — about a path nobody looked at.
    const locked = join(repo, "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "x.txt"), "hidden\n");
    chmodSync(locked, 0o000);
    try {
      for (const spec of [
        { type: "file_exists", path: "locked/x.txt" },
        { type: "file_sha", path: "locked/x.txt", expect: "0".repeat(64) },
      ]) {
        const r = probe(classify(read(spec), { trusted: false, repo }), repo);
        assert.equal(r.outcome, "UNKNOWN", `${JSON.stringify(spec)} -> ${JSON.stringify(r)}`);
        // §38 on the evidence, not only the outcome: `locked/x.txt` IS a file
        // inside this repository. The runtime could not look, so the ledger may
        // say it could not confirm the path — never that the path is not inside.
        assert.match(r.evidence, /could not be confirmed as a file inside this repository/,
          `${JSON.stringify(spec)} evidence: ${r.evidence}`);
        assert.doesNotMatch(r.evidence, /is not a file inside/,
          `${JSON.stringify(spec)} evidence states a falsehood about an in-repo file: ${r.evidence}`);
      }
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  test("every path the runtime declined to read gets the same evidence sentence", () => {
    // One sentence for the link that leaves the repository, the component that
    // is a link to an outside FILE (ENOTDIR), and the dangling link — so the
    // evidence cannot tell a participant which of those the outside target is,
    // and it is true of each: none could be confirmed as a file in the repository.
    for (const spec of [
      { type: "file_sha", path: "innocent.txt", expect: secretSha },
      { type: "file_exists", path: "innocent.txt/x" },
      { type: "file_exists", path: "dangling.txt" },
      { type: "file_exists", path: "opdir/token" },
    ]) {
      const r = probe(classify(read(spec), { trusted: false, repo }), repo);
      assert.equal(r.outcome, "UNKNOWN", `${JSON.stringify(spec)} -> ${JSON.stringify(r)}`);
      assert.equal(r.evidence,
        `not read: ${JSON.stringify(spec.path)} could not be confirmed as a file inside this repository`,
        `${JSON.stringify(spec)} -> ${JSON.stringify(r)}`);
    }
  });

  test("a path that only walks up on ENOENT still answers an absent in-repo file FAILED", () => {
    // The other side of the line above: ENOENT on a nested, not-yet-written
    // path is the ordinary case and must keep its FAILED.
    const r = probe(classify(read({ type: "file_sha", path: "not/yet/written.txt", expect: "0".repeat(64) }), { trusted: false, repo }), repo);
    assert.equal(r.outcome, "FAILED", JSON.stringify(r));
  });
});

// TRUSTED (RUNTIME-BUILT) PROBES KEEP TODAY'S BEHAVIOUR.
//
// The first cut of this guard held EVERY path probe to the repository, and a
// verifier measured what that broke: a hooked Claude Code Write to a file
// outside the repository — which policy ALLOWs as `file.write` — went from
// COMMITTED to UNKNOWN, `stwin effect resolve` exited 6, and the mission could
// no longer finish. These pin the hooked case through the hook's own spec
// builder, so that regression cannot come back unseen.
describe("a runtime-built probe is not held to the participant boundary", () => {
  const outsideScratch = join(base, "scratch.txt");
  writeFileSync(outsideScratch, "scratch\n");

  test("a hooked Write to a file outside the repository still resolves COMMITTED", () => {
    const spec = effectSpecForTool("Write", { file_path: outsideScratch, content: "scratch\n" }, repo);
    assert.ok(spec && spec.kind === "file.write", `expected a file.write spec, got ${JSON.stringify(spec)}`);
    assert.equal(spec.probe, undefined, "the hook names no probe; the adapter table builds it");
    const ef = classify({ id: "ef-hooked-write", ...spec }, { trusted: false, repo });
    const r = probe(ef, repo);
    assert.equal(r.outcome, "COMMITTED", JSON.stringify(r));
  });

  test("an adapter-built file_exists through an in-repo link resolves as it did", () => {
    const ef = classify({ id: "ef-adapter-link", kind: "file.write", target: { path: "innocent.txt" } }, { trusted: false, repo });
    assert.equal(ef.probe.namedBy, undefined, "an adapter-built probe must carry no participant stamp");
    assert.equal(probe(ef, repo).outcome, "COMMITTED");
  });
});
