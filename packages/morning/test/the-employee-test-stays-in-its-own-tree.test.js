// The harness may never reach outside its own process tree (stwin/CLAUDE.md rule 8).
//
// Found 2026-10-28 by audit (A5). test/the-employee-reaches-the-agent.test.js
// handed materializeEmployee a hostile repo path, `join(r, "..", "..", "etc")`,
// with `r` one level under tmpdir(). `join` normalises it, so with TMPDIR=/tmp
// the "hostile" repo was the real `/etc`, the call succeeded, and every run as
// root left `/etc/.claude/skills/employee/SKILL.md` and
// `/etc/.stwin/repo-understanding.json` behind — written by the suite, removed
// by nothing, owned by no one.
//
// The guard runs that file in a child whose TMPDIR is `<sandbox>/inner/tmp`.
// The distinguishing observable is the listing of `<sandbox>/inner`, the
// directory the old `..`-walk landed in: healthy is `["tmp"]`, the defect is
// `["etc", "tmp"]`. And the child's own TMPDIR must be empty afterwards — a
// test that cleans up leaves nothing there.
//
// Rule 5: a child that never ran also leaves `inner` as `["tmp"]`. So the child
// must exit 0 AND report the named test as passed, or this is a harness
// failure, never a pass.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MORNING_ROOT } from "./helpers/sibling.mjs";

const UNDER_TEST = join("test", "the-employee-reaches-the-agent.test.js");
const NAMED = "it writes nowhere but the repo's skills root";

describe("the employee test stays in its own tree", () => {
  test("running it writes nothing beside its TMPDIR and leaves its TMPDIR empty", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "harness-tree-"));
    try {
      const inner = join(sandbox, "inner");
      const tmp = join(inner, "tmp");
      mkdirSync(tmp, { recursive: true });

      // Under `node --test` this process carries NODE_TEST_CONTEXT, and a child
      // that inherits it reports into our channel instead of printing TAP.
      const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
      delete env.NODE_TEST_CONTEXT;
      const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", UNDER_TEST], {
        cwd: MORNING_ROOT, encoding: "utf8", timeout: 60_000, env,
      });
      const out = `${r.stdout || ""}\n${r.stderr || ""}`.slice(-4000);

      assert.equal(r.error, undefined, `harness failure: the child could not be spawned: ${r.error}`);
      assert.equal(r.status, 0, `harness failure: ${UNDER_TEST} did not pass in the child (status ${r.status}, signal ${r.signal}):\n${out}`);
      const ok = new RegExp(`^\\s*ok \\d+ - ${NAMED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
      assert.match(r.stdout || "", ok,
        `harness failure: the child never ran "${NAMED}" — an empty directory proves nothing:\n${out}`);

      assert.deepEqual(readdirSync(inner).sort(), ["tmp"],
        `${UNDER_TEST} wrote beside its TMPDIR (into ${inner}) — run as root with TMPDIR=/tmp that is /etc`);
      assert.deepEqual(readdirSync(sandbox), ["inner"],
        `${UNDER_TEST} wrote two levels above its TMPDIR`);
      assert.deepEqual(readdirSync(tmp), [],
        `${UNDER_TEST} left its temp directories behind`);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
