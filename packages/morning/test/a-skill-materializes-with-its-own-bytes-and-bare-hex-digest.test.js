/**
 * `materializeSkills` measures its own write, so the carriage report built
 * from its return value can never disagree with what actually landed on
 * disk.
 *
 * Two facts this file protects, both load-bearing for `lib/skill-carriage.js`:
 *
 *   1. `written[].bytes` is the BYTE length (not the character length) of the
 *      exact string just written, and matches the file `wc -c` would report.
 *   2. `written[].digest` is BARE hex sha256 — no `sha256:` prefix — the
 *      opposite convention from `packDigest()` two functions up in the same
 *      file. A worker that reused that function by habit would send a string
 *      the cloud's `reported_digest ~ '^[0-9a-f]{64}$'` CHECK refuses outright.
 *
 * Neither field is ever attached to a `refused` entry — a refusal has no
 * bytes to report and no file to hash.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

import { materializeSkills } from "../lib/knowledge-pack.js";

function repoDir() {
  return mkdtempSync(join(tmpdir(), "morning-skill-digest-"));
}

const graphify = {
  slug: "graphify-first",
  title: "Read the graph before reading the files",
  trigger: "Any question about where code lives",
  body: "Run `graphify query` before broad reads.",
};

test("bytes is the exact byte length of the file just written", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([graphify], repo);
    const dest = join(repo, ".claude", "skills", "graphify-first", "SKILL.md");
    const onDisk = readFileSync(dest);
    assert.equal(out.written[0].bytes, onDisk.length,
      "reported_bytes must be wc -c of the file this process actually wrote");
    assert.ok(Number.isInteger(out.written[0].bytes));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("digest is BARE hex — no sha256: prefix, unlike packDigest", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([graphify], repo);
    const digest = out.written[0].digest;
    assert.match(digest, /^[0-9a-f]{64}$/, "must be exactly 64 lowercase hex characters, no prefix");
    assert.doesNotMatch(digest, /^sha256:/, "the opposite convention from packDigest() — bare hex only");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("digest matches an independent sha256 of the exact bytes on disk", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([graphify], repo);
    const dest = join(repo, ".claude", "skills", "graphify-first", "SKILL.md");
    const onDisk = readFileSync(dest);
    const independent = createHash("sha256").update(onDisk).digest("hex");
    assert.equal(out.written[0].digest, independent,
      "a founder must be able to recompute this with shasum -a 256 and get the same answer");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("two different skill bodies produce two different digests", () => {
  const repo = repoDir();
  try {
    const a = materializeSkills([graphify], repo);
    const b = materializeSkills([{ ...graphify, body: "A completely different instruction." }], repo);
    assert.notEqual(a.written[0].digest, b.written[0].digest);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a refused skill carries neither bytes nor digest — there is no file to measure", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([{ ...graphify, slug: "Not A Valid Slug" }], repo);
    assert.equal(out.written.length, 0);
    assert.equal(out.refused[0].reason, "bad_slug");
    assert.equal("bytes" in out.refused[0], false);
    assert.equal("digest" in out.refused[0], false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
