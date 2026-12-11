/**
 * A deploy build that cannot sign anyone in is refused before it ships.
 * 2026-09-29: a build from a clean worktree (no untracked .env.local) went to
 * production with VITE_SUPABASE_URL undefined, and every sign-in answered
 * "not configured here". See bin/build-env-check.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBuiltSupabaseConfig } from "../bin/build-env-check.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function fakeDist(chunkBody) {
  const dist = mkdtempSync(join(tmpdir(), "st-dist-"));
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "assets", "index-abc.js"), chunkBody);
  return dist;
}

test("a deploy build with no Supabase project in any chunk is refused", () => {
  const dist = fakeDist('const u = void 0; console.log("not configured here");');
  try {
    assert.throws(() => checkBuiltSupabaseConfig({ dist, required: true }), /DEPLOY BUILD REFUSED/);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test("a deploy build that carries the project URL passes and names the chunk", () => {
  const dist = fakeDist('const u = "https://exampleprojectref000.supabase.co";');
  try {
    const r = checkBuiltSupabaseConfig({ dist, required: true });
    assert.equal(r.ok, true);
    assert.equal(r.chunk, "index-abc.js");
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test("a test or plain build without the variables only reports, never throws", () => {
  const dist = fakeDist("const u = void 0;");
  try {
    assert.equal(checkBuiltSupabaseConfig({ dist, required: false }).ok, false);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test("an empty or missing assets directory is not a pass", () => {
  const dist = mkdtempSync(join(tmpdir(), "st-dist-"));
  try {
    assert.throws(() => checkBuiltSupabaseConfig({ dist, required: true }), /0 JavaScript chunk/);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test("prepare.js asks the built artifact on every path that publishes dist/", () => {
  const src = readFileSync(join(ROOT, "bin", "prepare.js"), "utf8");
  assert.match(src, /checkBuiltSupabaseConfig\(\{\s*dist: DIST,\s*required: STAMPING \|\| process\.argv\.includes\("--require-worker-bundle"\)/);
});
