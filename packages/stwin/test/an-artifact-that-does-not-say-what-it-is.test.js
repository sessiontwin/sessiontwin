/**
 * FOURTEEN OF FIFTEEN JSON ARTIFACTS ON DISK CARRIED NO VERSION.
 *
 * Their readers did a bare `JSON.parse`. The ledger is the single exception —
 * `LEDGER_FORMAT = 1` in `src/log.js`, enforced on read — and it is the
 * exception because that file learned this the hard way.
 *
 * A missing version costs nothing until the day a format changes, and on that
 * day it costs everything: an old reader handed a new file does not FAIL, it
 * MISREADS. A field that moved reads as absent. A field whose meaning changed
 * reads at its old meaning. And the run carries on, producing verdicts.
 *
 * THE TWO DIRECTIONS ARE DELIBERATELY NOT SYMMETRIC:
 *
 *   · no version at all means version 1 — it predates versioning, exactly as
 *     `src/log.js` reads an unmarked ledger as format 1 rather than as
 *     tampering. Refusing would brick every artifact already on every disk,
 *     which is a worse failure than the one being prevented;
 *   · a version from the FUTURE is refused by name and number, because an old
 *     reader cannot know what it does not know.
 *
 * The fleet manifest is converted first because it is the file a fleet reads to
 * know what it is resuming: misread it and it resumes the wrong work.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeJsonArtifactSync, readJsonArtifactSync } from "../src/atomic.js";
import { loadManifest, saveManifest, MANIFEST_SCHEMA, MANIFEST_VERSION } from "../src/fleet/coordinator.js";

const made = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), "stwin-artifact-")); made.push(d); return d; };
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const SPEC = { schema: "test.thing", version: 3 };

describe("an artifact says what it is", () => {
  test("the stamps are written, and the body survives", () => {
    const p = join(dir(), "a.json");
    writeJsonArtifactSync(p, { hello: "world", n: 1 }, SPEC);
    const raw = JSON.parse(readFileSync(p, "utf8"));
    assert.equal(raw.schema, "test.thing");
    assert.equal(raw.schema_version, 3);
    assert.equal(raw.hello, "world");
  });

  test("a body cannot lie about what it is", () => {
    // The stamps are spread OVER the body, not under it.
    const p = join(dir(), "b.json");
    writeJsonArtifactSync(p, { schema: "something.else", schema_version: 99 }, SPEC);
    const r = readJsonArtifactSync(p, SPEC);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.version, 3);
  });

  test("writing without naming a schema is refused outright", () => {
    assert.throws(() => writeJsonArtifactSync(join(dir(), "c.json"), {}), /must name its schema/);
    assert.throws(() => readJsonArtifactSync(join(dir(), "c.json")), /name the schema you expect/);
  });
});

describe("reading, in both directions", () => {
  test("an OLD artifact with no version is version 1, not tampering", () => {
    const p = join(dir(), "old.json");
    writeFileSync(p, JSON.stringify({ hello: "from before versioning" }));
    const r = readJsonArtifactSync(p, SPEC);
    assert.equal(r.ok, true, `every artifact already on disk was just bricked: ${r.error}`);
    assert.equal(r.version, 1);
    assert.equal(r.body.hello, "from before versioning");
  });

  test("an artifact from the FUTURE is refused, by name and number", () => {
    const p = join(dir(), "future.json");
    writeJsonArtifactSync(p, { hello: "hi" }, { schema: "test.thing", version: 9 });
    const r = readJsonArtifactSync(p, SPEC);
    assert.equal(r.ok, false, "an older reader read a newer artifact — it would misread, not fail");
    assert.equal(r.reason, "from_the_future");
    assert.match(r.error, /version 9/);
    assert.match(r.error, /understands 3/);
    assert.match(r.error, /misread it, not fail on it/);
  });

  test("the WRONG schema is a wiring problem and says so", () => {
    const p = join(dir(), "other.json");
    writeJsonArtifactSync(p, {}, { schema: "some.other.thing", version: 1 });
    const r = readJsonArtifactSync(p, SPEC);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "wrong_schema");
    assert.match(r.error, /wired to the wrong file/);
  });

  test("a torn artifact is reported, never replaced with an empty object", () => {
    const p = join(dir(), "torn.json");
    writeFileSync(p, '{"hello": "wor');
    const r = readJsonArtifactSync(p, SPEC);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "unparseable");
  });

  test("an absent artifact is absent, which is not the same as broken", () => {
    const r = readJsonArtifactSync(join(dir(), "nope.json"), SPEC);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "absent");
  });
});

describe("THE PROOF — the fleet manifest carries it", () => {
  const repoWith = (m) => {
    const repo = dir();
    mkdirSync(join(repo, ".stwin", "fleet"), { recursive: true });
    if (m) writeFileSync(join(repo, ".stwin", "fleet", "manifest.json"), JSON.stringify(m, null, 2));
    return repo;
  };

  test("a saved manifest round-trips and is stamped", () => {
    const repo = repoWith(null);
    saveManifest(repo, { fleet_id: "fi_x", streams: [{ id: "alpha" }] });
    const raw = JSON.parse(readFileSync(join(repo, ".stwin", "fleet", "manifest.json"), "utf8"));
    assert.equal(raw.schema, MANIFEST_SCHEMA);
    assert.equal(raw.schema_version, MANIFEST_VERSION);
    assert.equal(loadManifest(repo).fleet_id, "fi_x");
  });

  test("a manifest written BEFORE this change still loads", () => {
    const repo = repoWith({ fleet_id: "fi_old", streams: [] });
    assert.equal(loadManifest(repo).fleet_id, "fi_old", "existing fleets on disk were bricked");
  });

  test("a manifest from the future does NOT say 'run fleet init'", () => {
    // That advice would overwrite the very file the user needed to keep.
    const repo = repoWith({ schema: MANIFEST_SCHEMA, schema_version: 99, fleet_id: "fi_new" });
    assert.throws(() => loadManifest(repo), (e) => {
      assert.match(e.message, /version 99/);
      assert.doesNotMatch(e.message, /fleet init/);
      return true;
    });
  });

  test("a genuinely missing manifest still says run fleet init", () => {
    assert.throws(() => loadManifest(repoWith(null)), /run `stwin fleet init` first/);
  });
});
