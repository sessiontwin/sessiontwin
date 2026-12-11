/**
 * NO TWO MIGRATIONS SHARE A VERSION.
 *
 * The Supabase CLI keys a migration by the digits before its first `_`, and
 * records each one it applies as a row of `supabase_migrations.schema_migrations`
 * whose primary key is that version. Two files with one version cannot both be
 * recorded: the push that meets the second stops on deploy day, against the
 * live plane, after everything before it has been applied.
 *
 * It happened in this repository on 2026-10-21. Two lanes branched from one
 * commit each wrote a migration stamped `20261020120000` (department bars and
 * sales drafts); the merge had no conflict, because the file names differed
 * after the stamp, and `scripts/migrations-apply-check.sh` applied both —
 * it globs files, it does not record versions — so nothing here went red.
 *
 * Only this repository's own files are read. Nothing is pushed or applied.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const VERSIONED = /^(\d{14})_[a-z0-9_]+\.sql$/;

describe("supabase/migrations", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

  it("every migration is named <14-digit version>_<name>.sql, so its version is what the CLI reads", () => {
    assert.ok(files.length > 0, "HARNESS: no migration was read — this file proved nothing");
    assert.deepEqual(files.filter((f) => !VERSIONED.test(f)), []);
  });

  it("no two migrations share a version", () => {
    const byVersion = new Map();
    for (const f of files) {
      const v = f.slice(0, f.indexOf("_"));
      byVersion.set(v, [...(byVersion.get(v) || []), f]);
    }
    assert.ok(byVersion.size > 0, "HARNESS: no version was read — this file proved nothing");
    assert.deepEqual([...byVersion].filter(([, fs]) => fs.length > 1), []);
  });
});
