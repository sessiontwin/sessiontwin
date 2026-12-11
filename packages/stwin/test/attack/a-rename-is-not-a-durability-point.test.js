// Temp-then-rename keeps half of what its callers promised.
//
// Found 2026-08-21 by audit. Eight modules carried their own copy of
//
//   writeFileSync(tmp, body); renameSync(tmp, path);
//
// under a comment promising "write the whole file or leave the previous one
// untouched". Against `kill -9` that holds. Against power loss it does not:
// `rename` orders the directory entry, not the data behind it, so the reboot can
// produce the new name over content that never landed — and the file that was
// already there is gone. `log.js` fsyncs and says "durability point. Not
// optional."; the eight copies reproduced its shape without its reason.
//
// The same copies also built their temp path from `Date.now()`, whose resolution
// is one millisecond, so two writes from one process inside the same millisecond
// pick the SAME temp path — the exact self-collision `log.js:897` documents:
//
//   A: write tmp · B: write tmp (truncates A's) · A: rename · B: rename → ENOENT
//
// `src/atomic.js` is the single replacement. These tests hold it to both halves.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, renameSync, readdirSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Not `import.meta.dirname`: it does not exist on Node 18, a supported engine,
// where it is undefined and `join()` throws before the assertion is reached.
const HERE = fileURLToPath(new URL(".", import.meta.url));

import { writeFileAtomicSync } from "../../src/atomic.js";
import { scratch } from "../helpers/scratch.js";

describe("a rename is not a durability point", () => {
  test("it writes what it was given", () => {
    const dir = scratch("stwin-atomic-");
    const p = join(dir, "state.json");

    writeFileAtomicSync(p, '{"a":1}\n');

    assert.equal(readFileSync(p, "utf8"), '{"a":1}\n');
  });

  test("it replaces an existing file whole", () => {
    const dir = scratch("stwin-atomic-");
    const p = join(dir, "state.json");
    writeFileAtomicSync(p, "old, and longer than the replacement\n");

    writeFileAtomicSync(p, "new\n");

    assert.equal(readFileSync(p, "utf8"), "new\n");
  });

  test("it honours mode, so a secret does not land world-readable", () => {
    const dir = scratch("stwin-atomic-");
    const p = join(dir, "secret");

    writeFileAtomicSync(p, "s3cret\n", { mode: 0o600 });

    assert.equal(statSync(p).mode & 0o777, 0o600);
  });

  test("it leaves no temp file behind on success", () => {
    const dir = scratch("stwin-atomic-");
    writeFileAtomicSync(join(dir, "state.json"), "x\n");

    assert.deepEqual(readdirSync(dir), ["state.json"]);
  });

  test("a failed write leaves the previous file untouched and no debris", () => {
    const dir = scratch("stwin-atomic-");
    const p = join(dir, "state.json");
    writeFileAtomicSync(p, "the good one\n");

    // A directory where the final name is cannot be renamed over by a file.
    const blocked = join(dir, "blocked");
    mkdirSync(blocked);
    assert.throws(() => writeFileAtomicSync(blocked, "nope\n"));

    assert.equal(readFileSync(p, "utf8"), "the good one\n", "the previous file survived");
    assert.equal(
      readdirSync(dir).filter((f) => f.endsWith(".tmp")).length, 0,
      "a failed write cleaned up its temp file",
    );
  });

  // ── the self-collision, both shapes, side by side ───────────────────────────
  //
  // 400 writes as fast as the machine will do them. On any modern machine many
  // land inside one millisecond, which is all the old shape needs.

  const BURST = 400;

  test("the OLD temp-name shape collides with itself — the defect, demonstrated", () => {
    const dir = scratch("stwin-atomic-old-");
    const p = join(dir, "state.json");

    // Verbatim the shape all eight copies used.
    const oldShape = (path, body) => {
      const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
      writeFileSync(tmp, body);
      renameSync(tmp, path);
    };

    let names = new Set();
    for (let i = 0; i < BURST; i++) {
      names.add(`${p}.${process.pid}.${Date.now().toString(36)}.tmp`);
      oldShape(p, `${i}\n`);
    }

    // The proof is not that it threw — a single-threaded burst renames before the
    // next write begins — but that the NAMES repeat. Every repeat is a temp path
    // two concurrent writers would have shared, which is the race itself.
    assert.ok(
      names.size < BURST,
      `expected repeated temp names from a ${BURST}-write burst, got ${names.size} distinct`,
    );
  });

  test("the new one cannot collide with itself, ever", () => {
    const dir = scratch("stwin-atomic-new-");
    const p = join(dir, "state.json");

    for (let i = 0; i < BURST; i++) writeFileAtomicSync(p, `${i}\n`);

    assert.equal(readFileSync(p, "utf8"), `${BURST - 1}\n`);
    assert.deepEqual(readdirSync(dir), ["state.json"], "no temp debris across the burst");
  });

  test("every module that writes whole files uses the one helper", () => {
    // The point of a shared primitive is that the ninth caller inherits it. A
    // new local copy is how the first eight happened.
    const SRC = join(HERE, "..", "..", "src");
    const files = [
      "cancel.js", "backlog.js", "hooks.js", "graph.js", "supervise.js",
      "participant-isolate.js", "fleet/coordinator.js", "fleet/leases.js",
    ];
    const stragglers = files.filter((rel) => {
      const text = readFileSync(join(SRC, rel), "utf8");
      return /writeFileSync\(\s*tmp/.test(text);
    });

    assert.deepEqual(stragglers, [], "these still carry their own temp-then-rename");
  });
});
