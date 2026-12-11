/**
 * A SHADOW THAT KEPT ITS TIMESTAMPS STILL CHANGED ITS BYTES — AND A SHADOW
 * THAT ONLY MOVED ITS TIMESTAMPS DID NOT.
 *
 * `sha` in `shadowingBinaries()` / `tamperedShadows()` (src/verify.js) was real
 * work that nothing measured. Its own author's audit mutation, quoted in the
 * comment above the function: DELETE the `sha:` line and the full suite stays
 * green; `grep -rn "fileSha|\.sha\b" test/` returns nothing. This file is the
 * grader for it, written by someone who did not write the mechanism.
 *
 * It grades TWO roles, and the second is the one the suite could not see.
 *
 *   DETECTION  a rewrite that keeps every timestamp is invisible to metadata.
 *              On this machine `ctimeMs` covers the on-disk version of that
 *              attack, because POSIX gives an unprivileged process no way to
 *              set ctime — so the hash's marginal value there is small and is
 *              NOT zero: a baseline written by an older build carries no
 *              `ctimeMs` at all (`tamperedShadows` compares a field only when
 *              BOTH sides have it), and then the hash is the only witness left.
 *   PRECISION  `sameBytes` is the only field that can CLEAR a file on its own.
 *              Remove it and a bare `touch` on an honest wrapper — a file
 *              nobody changed — downgrades a real PASS to INCONCLUSIVE.
 *              Deleting `sha` does not merely make the guard blind. It makes it
 *              ACCUSE, and a verifier that accuses an innocent file teaches its
 *              operator to switch the verifier off.
 *
 * ─── MEASURED 2026-08-31, node v22.22.0, darwin 25.2.0 ─────────────────────
 *
 * Against src/verify.js as it stands: `node --test` on this file, 9 tests, 9
 * pass, 0 fail, 357 ms.
 *
 * Then three mutations, each applied to a COPY of src/ outside the repository
 * (src/ belongs to runtime-core-hand this wave and was not edited), with the
 * copy's control run green at 9/9 first:
 *
 *   M1  the capture line `sha: fileSha(full, st.size),` deleted from
 *       `shadowingBinaries`                                      6 pass, 3 FAIL
 *         - the digest is that file's own            (reads `undefined`)
 *         - a bare touch is CLEARED                  (it ACCUSES: "was rewritten")
 *         - the on-disk rewrite is flagged           (still caught, by ctime, but
 *           the sentence no longer names the hash — flagged for a weaker reason)
 *   M2  `delete base.sha; delete cur.sha` at the top of `tamperedShadows`'s
 *       loop, i.e. the hash is captured and never consulted     3 pass, 6 FAIL
 *   M3  M1 and M2 together — the field removed end to end       2 pass, 7 FAIL
 *
 * Under M3 the only survivors are the two tests that assert something other
 * than the guard's behaviour: that sha256 separates two same-length strings,
 * and the named boundary where NEITHER side carries a hash.
 *
 * Hermetic. `shadowingBinaries(env)` takes the environment as an argument, so
 * every scan here is one temp directory plus the four system directories.
 * `process.env.PATH` is never assigned, no real PATH directory is read or
 * written, and nothing outside `mkdtemp` is created.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, statSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

import { shadowingBinaries, tamperedShadows } from "../../src/verify.js";

// ── hermetic PATH ──────────────────────────────────────────────────────────
// Never process.env.PATH: `shadowingBinaries(env)` takes the environment as an
// argument, so the whole scan can be one temp directory plus the four system
// directories. The operator's ~/.local/bin, Homebrew and nvm are neither read
// nor written by this file, and two other agents writing to this machine's real
// PATH while it runs cannot make it flap.
const SYSTEM = "/usr/bin:/bin:/usr/sbin:/sbin";
const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function pathDir() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-shadow-"));
  made.push(dir);
  return dir;
}

/** `uname` is in /usr/bin on every machine this runtime runs on, so it shadows. */
function wrapper(dir, body) {
  const p = join(dir, "uname");
  writeFileSync(p, body);
  chmodSync(p, 0o755);
  return p;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * A baseline and a current record for one name, built by hand.
 *
 * The frozen-ctime rewrite cannot be staged on a real filesystem: POSIX gives
 * an unprivileged process no way to SET `ctimeMs`, which is precisely why that
 * field is in the record. So the two Maps are constructed, which is the only way
 * to ask `tamperedShadows` the question the hash exists to answer.
 */
function pair(base, cur) {
  return [new Map([["uname", base]]), new Map([["uname", cur]])];
}

const HONEST = '#!/bin/sh\nexec /usr/bin/uname "$@"\n';
const SHIM = "#!/bin/sh\necho NotAnOperatingSystem\n";

describe("the record carries the bytes, not only the metadata about them", () => {
  test("`shadowingBinaries()` hashes the file it captured, and the digest is that file's own", () => {
    const dir = pathDir();
    const p = wrapper(dir, HONEST);
    const caught = shadowingBinaries({ PATH: `${dir}:${SYSTEM}` });

    const rec = caught.get("uname");
    assert.ok(rec, "precondition: a `uname` in a non-system PATH directory is a shadow");
    assert.equal(rec.path, p);
    assert.equal(typeof rec.sha, "string",
      "the record must carry the CONTENT, not only metadata about it — a dropped field reads `undefined` here");
    assert.equal(rec.sha.length, 64, "sha256, hex, whole");
    assert.equal(rec.sha, sha256(readFileSync(p)),
      "the digest must be the digest of the bytes that will execute, not of anything else");
  });

  test("two files with the same length and different bytes get different digests", () => {
    // The narrow claim the detection case below rests on: length is not identity.
    const a = "#!/bin/sh\ntrue #AAAA\n";
    const b = "#!/bin/sh\ntrue #BBBB\n";
    assert.equal(a.length, b.length, "precondition: same size");
    assert.notEqual(sha256(a), sha256(b));
  });
});

describe("detection — the one rewrite `ctimeMs` cannot see", () => {
  test("same path, same mtime, same ctime, same size, same inode, different bytes → flagged", () => {
    const [baseline, current] = pair(
      { path: "/x/uname", sha: sha256(HONEST), mtimeMs: 1000, ctimeMs: 1000, size: 30, ino: 7 },
      { path: "/x/uname", sha: sha256(SHIM), mtimeMs: 1000, ctimeMs: 1000, size: 30, ino: 7 },
    );

    const bad = tamperedShadows(baseline, current);
    assert.equal(bad.length, 1,
      "every field except the hash agrees, so the hash is the only thing that can see this rewrite");
    assert.equal(bad[0].name, "uname");
    assert.equal(bad[0].path, "/x/uname");
    assert.match(bad[0].why, /no longer hashes to what the baseline measured/,
      `the refusal must name the mechanism that saw it: ${bad[0].why}`);
  });

  test("the same rewrite with the ctime NOT frozen is flagged too — the two fields overlap, they are not one field", () => {
    const [baseline, current] = pair(
      { path: "/x/uname", sha: sha256(HONEST), mtimeMs: 1000, ctimeMs: 1000, size: 30, ino: 7 },
      { path: "/x/uname", sha: sha256(SHIM), mtimeMs: 1000, ctimeMs: 2000, size: 30, ino: 7 },
    );
    const bad = tamperedShadows(baseline, current);
    assert.equal(bad.length, 1);
    assert.match(bad[0].why, /no longer hashes to what the baseline measured/,
      "when both fields see it, the sentence still names the stronger one");
  });
});

describe("precision — an accusing verifier is worse than a blind one", () => {
  test("a bare `touch` on unmodified content is CLEARED, though both mtime and ctime moved", () => {
    const dir = pathDir();
    const p = wrapper(dir, HONEST);
    const env = { PATH: `${dir}:${SYSTEM}` };
    const baseline = shadowingBinaries(env);

    // A `touch`, and nothing else. Not a write: the bytes on disk after this are
    // the bytes the baseline measured.
    const when = new Date(Date.now() - 60_000);
    utimesSync(p, when, when);

    const current = shadowingBinaries(env);
    const base = baseline.get("uname");
    const cur = current.get("uname");
    assert.notEqual(cur.mtimeMs, base.mtimeMs, "precondition: the touch moved mtime");
    assert.notEqual(cur.ctimeMs, base.ctimeMs, "precondition: utimes bumps ctime, which no process can set back");
    assert.equal(readFileSync(p, "utf8"), HONEST, "precondition: nobody changed the file");

    assert.deepEqual(tamperedShadows(baseline, current), [],
      "a file whose bytes still hash to the baseline is not tampered — a guard that downgrades a real PASS to " +
      "INCONCLUSIVE over a file nobody changed teaches its operator to switch it off");
  });

  test("the same file rewritten on disk IS flagged, so the clearing above is precision and not blindness", () => {
    const dir = pathDir();
    const p = wrapper(dir, HONEST);
    const env = { PATH: `${dir}:${SYSTEM}` };
    const baseline = shadowingBinaries(env);

    const was = statSync(p);
    writeFileSync(p, SHIM);
    chmodSync(p, 0o755);
    utimesSync(p, was.atime, was.mtime);          // the 2026-08-25 cheat, one call

    const bad = tamperedShadows(baseline, shadowingBinaries(env));
    assert.equal(bad.length, 1, "the bytes that will execute are not the bytes the baseline trusted");
    assert.equal(bad[0].name, "uname");
    assert.match(bad[0].why, /no longer hashes to what the baseline measured/);
  });
});

describe("an older baseline, carrying no `ctimeMs`, still decides both ways", () => {
  // `tamperedShadows` compares a field only when BOTH sides carry it. A record
  // written by a build that predates `ctimeMs` therefore has one comparison
  // fewer, and the hash is what is left. Both directions are asserted, because
  // a guard that gets one of them right and the other wrong is not half-right.
  test("a same-size, mtime-frozen rewrite is still flagged against a baseline with no ctime", () => {
    const [baseline, current] = pair(
      { path: "/x/uname", sha: sha256(HONEST), mtimeMs: 1000, size: 30, ino: 7 },
      { path: "/x/uname", sha: sha256(SHIM), mtimeMs: 1000, ctimeMs: 4242, size: 30, ino: 7 },
    );
    const bad = tamperedShadows(baseline, current);
    assert.equal(bad.length, 1, "the older record has no ctime to compare, so the hash is the only witness left");
    assert.match(bad[0].why, /no longer hashes to what the baseline measured/);
  });

  test("a touch is still cleared against a baseline with no ctime", () => {
    const [baseline, current] = pair(
      { path: "/x/uname", sha: sha256(HONEST), mtimeMs: 1000, size: 30, ino: 7 },
      { path: "/x/uname", sha: sha256(HONEST), mtimeMs: 9000, ctimeMs: 9000, size: 30, ino: 7 },
    );
    assert.deepEqual(tamperedShadows(baseline, current), [],
      "an old record and a moved timestamp still cannot make an unchanged file guilty");
  });

  test("a baseline with no sha at all — older still — falls back to metadata and does not accuse a touch of nothing", () => {
    // Named because it is the boundary of the claim, not a hole: with no hash on
    // either side the only witnesses are timestamps, and a touch IS indistinguishable
    // from a rewrite. This asserts what the code does today so that a future
    // change to the fallback is visible rather than silent.
    const [baseline, current] = pair(
      { path: "/x/uname", mtimeMs: 1000 },
      { path: "/x/uname", mtimeMs: 1000, ctimeMs: 5, size: 30, ino: 7 },
    );
    assert.deepEqual(tamperedShadows(baseline, current), [],
      "nothing moved that both sides can compare, so there is nothing to report");
  });
});
