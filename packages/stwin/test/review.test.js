// Review triage decides what a human looks at first thing in the morning.
//
// The asymmetry that shapes every heuristic here: calling a mechanical change
// "semantic" costs someone thirty seconds. Calling a semantic change
// "mechanical" ships a rounding bug. So anything the rules cannot account for
// is flagged, and every flag carries a reason a human can check.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { must } from "./helpers/spawn.js";

import { triage, render } from "../src/review.js";
import { scratch } from "./helpers/scratch.js";

function repo() {
  const dir = scratch("stwin-rev-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    spawnSync("git", a, { cwd: dir, stdio: "ignore" });
  return dir;
}
const commit = (dir, msg) => {
  spawnSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", msg], { cwd: dir, stdio: "ignore" });
  return must("git", ["rev-parse", "HEAD"], { cwd: dir }).stdout.trim();
};
const put = (dir, name, body) => {
  mkdirSync(join(dir, name, ".."), { recursive: true });
  writeFileSync(join(dir, name), body);
};

describe("a repeated substitution is a rename", () => {
  test("the same change across many files is mechanical, and none of it is flagged", () => {
    const dir = repo();
    for (let i = 0; i < 5; i++) put(dir, `m${i}.py`, "x = datetime.utcnow()\ny = 1\n");
    const base = commit(dir, "before");
    for (let i = 0; i < 5; i++) put(dir, `m${i}.py`, "x = datetime.now(timezone.utc)\ny = 1\n");
    commit(dir, "after");

    const t = triage(dir, base);
    assert.equal(t.semantic.length, 0, "a five-file rename should need no close review");
    assert.equal(t.mechanical.length, 5);
  });

  test("the same change in only one file is a decision, not a rename", () => {
    const dir = repo();
    put(dir, "a.py", "x = datetime.utcnow()\n");
    const base = commit(dir, "before");
    put(dir, "a.py", "x = datetime.now(timezone.utc)\n");
    commit(dir, "after");

    const t = triage(dir, base);
    assert.equal(t.semantic.length, 1);
    assert.match(t.semantic[0].reason, /only 1 file/);
  });

  test("the threshold is configurable, because 'many' is a judgement", () => {
    const dir = repo();
    for (let i = 0; i < 2; i++) put(dir, `f${i}.py`, "a = old()\n");
    const base = commit(dir, "before");
    for (let i = 0; i < 2; i++) put(dir, `f${i}.py`, "a = new()\n");
    commit(dir, "after");

    assert.equal(triage(dir, base, "HEAD", { repetitionThreshold: 3 }).semantic.length, 2);
    assert.equal(triage(dir, base, "HEAD", { repetitionThreshold: 2 }).semantic.length, 0);
  });
});

describe("anything that is not a substitution is flagged", () => {
  test("added lines are always reviewed", () => {
    const dir = repo();
    put(dir, "a.py", "def f():\n    return 1\n");
    const base = commit(dir, "before");
    put(dir, "a.py", "def f():\n    if x:\n        return 2\n    return 1\n");
    commit(dir, "after");

    const t = triage(dir, base);
    assert.ok(t.semantic.length >= 1);
    assert.match(t.semantic[0].reason, /adds lines/);
  });

  test("removed lines are always reviewed", () => {
    const dir = repo();
    put(dir, "a.py", "a = 1\nb = 2\nc = 3\n");
    const base = commit(dir, "before");
    put(dir, "a.py", "a = 1\n");
    commit(dir, "after");
    assert.match(triage(dir, base).semantic[0].reason, /removes lines/);
  });

  test("a hunk doing two different things at once is reviewed", () => {
    const dir = repo();
    put(dir, "a.py", "a = old()\nb = old()\n");
    const base = commit(dir, "before");
    put(dir, "a.py", "a = new()\nb = different()\n");
    commit(dir, "after");
    assert.match(triage(dir, base).semantic[0].reason, /more than one kind of change/);
  });

  test("an operator change is reviewed even when it repeats everywhere", () => {
    const dir = repo();
    for (let i = 0; i < 6; i++) put(dir, `f${i}.py`, "if a <= b:\n    pass\n");
    const base = commit(dir, "before");
    for (let i = 0; i < 6; i++) put(dir, `f${i}.py`, "if a < b:\n    pass\n");
    commit(dir, "after");

    const t = triage(dir, base);
    assert.equal(t.semantic.length, 6, "an off-by-one across six files is still an off-by-one");
    assert.match(t.semantic[0].reason, /operator or comparison/);
  });

  test("a protected path is flagged whatever the change is", () => {
    const dir = repo();
    for (let i = 0; i < 5; i++) put(dir, `vendor/v${i}.py`, "a = old()\n");
    const base = commit(dir, "before");
    for (let i = 0; i < 5; i++) put(dir, `vendor/v${i}.py`, "a = new()\n");
    commit(dir, "after");

    const t = triage(dir, base, "HEAD", { protectedPaths: ["vendor/"] });
    assert.equal(t.semantic.length, 5);
    assert.match(t.semantic[0].reason, /protected path/);
  });
});

describe("the real case this was built for", () => {
  test("a mechanical migration plus one genuine repair surfaces only the repair", () => {
    const dir = repo();
    for (const f of ["a.py", "b.py", "c.py", "d.py"]) put(dir, f, "t = datetime.utcnow()\n");
    put(dir, "token.py", "def is_expired(tok, now=None):\n    now = datetime.utcnow()\n    return now - tok > TTL\n");
    const base = commit(dir, "before");

    for (const f of ["a.py", "b.py", "c.py", "d.py"]) put(dir, f, "t = datetime.now(timezone.utc)\n");
    put(dir, "token.py",
      "def is_expired(tok, now=None):\n    now = datetime.now(timezone.utc)\n    issued = _as_aware(tok)\n    return now - issued > TTL\n");
    commit(dir, "after");

    const t = triage(dir, base);
    const files = new Set(t.semantic.map((h) => h.file));
    assert.ok(files.has("token.py"), "the repair must be surfaced");
    for (const f of ["a.py", "b.py", "c.py", "d.py"]) {
      assert.ok(!files.has(f), `${f} is a pure rename and must not be flagged`);
    }
  });
});

describe("reporting", () => {
  test("the headline says how many hunks matter", () => {
    const dir = repo();
    put(dir, "a.py", "x = 1\n");
    const base = commit(dir, "before");
    put(dir, "a.py", "x = 1\ny = 2\n");
    commit(dir, "after");
    assert.match(render(triage(dir, base)), /REVIEW THESE 1 HUNK/);
  });

  test("a purely mechanical change says so, rather than showing an empty list", () => {
    const dir = repo();
    for (let i = 0; i < 5; i++) put(dir, `f${i}.py`, "a = old()\n");
    const base = commit(dir, "before");
    for (let i = 0; i < 5; i++) put(dir, `f${i}.py`, "a = new()\n");
    commit(dir, "after");
    assert.match(render(triage(dir, base)), /Nothing needs close review/);
  });

  test("an unreachable revision is reported, not thrown", () => {
    const t = triage(repo(), "does-not-exist");
    assert.ok(t.error);
    assert.match(render(t), /cannot diff/);
  });

  test("no changes at all is stated plainly", () => {
    const dir = repo();
    put(dir, "a.py", "x = 1\n");
    const base = commit(dir, "before");
    assert.match(render(triage(dir, base)), /no changes to review/);
  });
});

describe("runtime state is never presented as work to review", () => {
  test("nothing under .stwin/ reaches the report", () => {
    const dir = repo();
    put(dir, "a.py", "x = 1\n");
    const base = commit(dir, "before");
    put(dir, ".stwin/events.jsonl", '{"seq":1}\n');
    put(dir, ".stwin/capability.key", "7872cb415140d797047b9d9643e2ee4e\n");
    put(dir, "a.py", "x = 2\n");
    commit(dir, "after");

    const t = triage(dir, base);
    const files = [...t.semantic, ...t.mechanical].map((h) => h.file);
    for (const f of files) assert.ok(!f.startsWith(".stwin/"), `${f} is runtime state, not work`);
    assert.ok(!render(t).includes("7872cb"), "a report must never quote the capability key");
  });

  test("vendored and generated directories are excluded too", () => {
    const dir = repo();
    put(dir, "a.py", "x = 1\n");
    const base = commit(dir, "before");
    put(dir, "node_modules/pkg/i.js", "module.exports = 1\n");
    put(dir, "a.py", "x = 2\n");
    commit(dir, "after");
    const files = [...triage(dir, base).semantic, ...triage(dir, base).mechanical].map((h) => h.file);
    for (const f of files) assert.ok(!f.startsWith("node_modules/"));
  });
});

// A deleted file emits `+++ /dev/null`; its name is only on the `---` line.
// Rescued from 4bb191f (2026-08-19, fourth adversarial pass), which found it
// and never reached main: the first-file case threw out of `stwin report`,
// and the later-file case filed the deleted lines under the file before it —
// so a deletion under a protected path was reported as somebody else's edit.
describe("a deleted file keeps its own name", () => {
  test("a deletion first in the diff does not throw, and is filed under its own name", () => {
    const dir = repo();
    put(dir, "AAA-stale.md", "stale\n");
    put(dir, "zzz-src.js", "export const a = 1;\n");
    const base = commit(dir, "before");
    rmSync(join(dir, "AAA-stale.md"));
    put(dir, "zzz-src.js", "export const a = 1;\nexport const b = 2;\n");
    commit(dir, "drop the stale doc");

    const t = triage(dir, base);                       // threw on main before the fix
    const all = [...t.semantic, ...t.mechanical];
    assert.ok(all.every((h) => typeof h.file === "string"), "a null file is what threw");
    const stale = all.find((h) => h.removed.some((l) => l.includes("stale")));
    assert.ok(stale, "the deleted line must reach the report at all");
    assert.equal(stale.file, "AAA-stale.md",
      "the removed line belongs to the file it came from, not to the one before it");
  });

  test("a deleted file under a protected path is flagged as that path, not as its neighbour", () => {
    const dir = repo();
    put(dir, "a.py", "x = 1\n");
    put(dir, "legal/terms.md", "clause\n");
    const base = commit(dir, "before");
    put(dir, "a.py", "x = 2\n");
    rmSync(join(dir, "legal/terms.md"));
    commit(dir, "after");

    const t = triage(dir, base, "HEAD", { protectedPaths: ["legal/"] });
    const hit = t.semantic.find((h) => h.file === "legal/terms.md");
    assert.ok(hit, `the deletion must be filed under legal/terms.md; got ${JSON.stringify(t.semantic.map((h) => h.file))}`);
    assert.match(hit.reason, /protected/);
    const a = [...t.semantic, ...t.mechanical].filter((h) => h.file === "a.py");
    assert.ok(a.every((h) => !h.removed.includes("clause")), "a.py must not carry the deleted file's lines");
  });

  test("a removed line that begins `-- a/` is content inside a hunk, not a file header", () => {
    const dir = repo();
    put(dir, "q.sql", "select 1;\n-- a/old-note\nselect 2;\n");
    const base = commit(dir, "before");
    put(dir, "q.sql", "select 1;\nselect 2;\n");
    commit(dir, "after");

    const all = [...triage(dir, base).semantic, ...triage(dir, base).mechanical];
    const h = all.find((x) => x.removed.includes("-- a/old-note"));
    assert.ok(h, "the removed comment must be reported as a removed line");
    assert.equal(h.file, "q.sql");
  });
});
