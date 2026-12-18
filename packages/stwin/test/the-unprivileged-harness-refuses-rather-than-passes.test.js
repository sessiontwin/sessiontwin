/**
 * test/helpers/unprivileged.js is how a permission-dependent test measures when
 * the suite runs as root: it re-runs the test in a child as an unprivileged uid
 * and requires each named arm back `ok`. A harness like that is a gate, and a
 * gate nobody has watched refuse is not a gate (CLAUDE.md rule 13). Each way it
 * could report "measured" without measuring is driven here and must throw:
 *
 *   - no unprivileged user exists                      → refused, by name
 *   - a refused identity handed to runArmsAs           → HARNESS
 *   - an arm the child never reaches (misspelt name)   → HARNESS "never reached"
 *   - an arm that fails in the child                   → named as failed
 *   - an arm that SKIPS in the child                   → not ok (a skip is not a measurement)
 *   - the child itself running as root                 → refuses to run at all
 *
 * and the positive control: as root, the uid it hands out was measured to be
 * refused a 0000 file, and a passing arm comes back ok.
 *
 * The root-only arms skip, by name, off root: there the helper never spawns,
 * because permissions already hold in-process (`{ already: true }`).
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

import { measuredAsUnprivileged, runArmsAs, unprivileged } from "./helpers/unprivileged.js";

const ROOT = typeof process.getuid === "function" && process.getuid() === 0;
const NOT_ROOT = !ROOT && "not root: permissions already hold in this process, so the helper never spawns a child";

const dir = mkdtempSync(join(tmpdir(), "stwin-unprivileged-gate-"));
chmodSync(dir, 0o755);
after(() => rmSync(dir, { recursive: true, force: true }));

/** A node:test file the child runs: one arm that passes, one that fails, one that skips. */
const FIXTURE = join(dir, "fixture.test.mjs");
writeFileSync(FIXTURE, [
  'import { test } from "node:test";',
  'test("arm that passes", () => { if (process.getuid() === 0) throw new Error("ran as root"); });',
  'test("arm that fails", () => { throw new Error("planted failure"); });',
  'test("arm that skips", (t) => { t.skip("planted skip"); });',
  "",
].join("\n"));
chmodSync(FIXTURE, 0o644);
const FIXTURE_URL = pathToFileURL(FIXTURE).href;
const only = (name) => ({ extraArgs: [`--test-name-pattern=^${name}$`] });

describe("the unprivileged harness refuses rather than passes", () => {
  test("no unprivileged user to be had is a refusal that names who was looked for", { skip: NOT_ROOT }, () => {
    const r = unprivileged({ users: ["stwin-no-such-user-ever"] });
    assert.equal(r.uid, undefined, `a uid was handed out for a user that does not exist: ${JSON.stringify(r)}`);
    assert.match(String(r.refused), /names none of stwin-no-such-user-ever/);
  });

  test("a refused identity handed to runArmsAs throws HARNESS, never returns", () => {
    assert.throws(() => runArmsAs({ refused: "planted refusal" }, FIXTURE_URL, ["arm that passes"]),
      /HARNESS: .*planted refusal/);
  });

  test("as root, the uid handed out is not root and was measured to be refused a 0000 file", { skip: NOT_ROOT }, () => {
    const who = unprivileged();
    assert.ok(!who.refused, `HARNESS: ${who.refused}`);
    assert.ok(Number.isInteger(who.uid) && who.uid > 0, JSON.stringify(who));
    // Independent of the helper's own probe: this file makes a 0000 file and asks.
    const secret = join(dir, "secret");
    writeFileSync(secret, "x");
    chmodSync(secret, 0o000);
    const r = spawnSync(process.execPath, ["-e", `try { require("fs").readFileSync(${JSON.stringify(secret)}); console.log("READ"); } catch (e) { console.log(e.code); }`],
      { uid: who.uid, gid: who.gid, encoding: "utf8" });
    assert.equal(r.stdout.trim(), "EACCES", `the child as ${who.name} ran (${r.status}) and said ${r.stdout}${r.stderr}`);
    assert.equal(readFileSync(secret, "utf8"), "x", "and this process, root, still reads it — the premise of this whole helper");
  });

  test("as root, a passing arm comes back ok from the child (the control)", { skip: NOT_ROOT }, () => {
    const out = runArmsAs(unprivileged(), FIXTURE_URL, ["arm that passes"], only("arm that passes"));
    assert.match(out, /^ok \d+ - arm that passes$/m);
  });

  test("as root, an arm the child never reaches is HARNESS 'never reached', not a pass", { skip: NOT_ROOT }, () => {
    assert.throws(() => runArmsAs(unprivileged(), FIXTURE_URL, ["arm that is spelt wrong"], only("arm that passes")),
      /HARNESS, not a product failure — the nested run as \S+ never reached "arm that is spelt wrong"/);
  });

  test("as root, an arm that fails in the child is reported as failed", { skip: NOT_ROOT }, () => {
    assert.throws(() => runArmsAs(unprivileged(), FIXTURE_URL, ["arm that fails"], only("arm that fails")),
      /"arm that fails" failed/);
  });

  test("as root, an arm that skips in the child is not a measurement", { skip: NOT_ROOT }, () => {
    assert.throws(() => runArmsAs(unprivileged(), FIXTURE_URL, ["arm that skips"], only("arm that skips")),
      /"arm that skips" SKIPPED in the child — a skip is not a measurement/);
  });

  test("as root, measuredAsUnprivileged reports the arm as handled only after the child ran it", { skip: NOT_ROOT }, () => {
    assert.equal(measuredAsUnprivileged("arm that passes", FIXTURE_URL), true);
    assert.throws(() => measuredAsUnprivileged("arm that fails", FIXTURE_URL), /"arm that fails" failed/);
  });

  test("a child marked unprivileged that is root refuses to run at all", { skip: NOT_ROOT }, () => {
    const helper = fileURLToPath(new URL("./helpers/unprivileged.js", import.meta.url));
    const r = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { isUnprivilegedChild } from ${JSON.stringify(pathToFileURL(helper).href)}; isUnprivilegedChild(); console.log("RAN ON");`],
      { encoding: "utf8", env: { ...process.env, STWIN_TEST_UNPRIVILEGED_CHILD: "1" } });
    assert.equal(r.error, undefined, `HARNESS: the probe child did not start: ${r.error?.message}`);
    assert.notEqual(r.status, 0, `a root child marked unprivileged ran on: ${r.stdout}`);
    assert.doesNotMatch(r.stdout, /RAN ON/);
    assert.match(r.stderr, /this process is root, so it would measure nothing/);
  });
});
