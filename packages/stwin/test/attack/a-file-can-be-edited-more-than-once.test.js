// A governed agent must be able to edit the same file more than once.
//
// Found by a real live night, 2026-08-03. The participant made a partial edit
// to a file, it COMMITTED, and every later edit to that same file was refused —
// so the agent could neither finish the change nor revert it, and the mission
// abandoned with a correct fix stranded in its context. Real development edits
// a file many times; a runtime that allows one write per file per mission
// cannot govern real development. This was the single defect behind "it does
// not work at all."
//
// The cause is a one-line inconsistency. `effectSpecForTool` keys a shell
// effect on a hash of the COMMAND and an http effect on a hash of the URL — the
// content — so two different commands are two effects. A file write was keyed on
// the PATH ALONE, so two different edits to one file collided into a single
// identity, and "an identity names one effect" refused the second.
//
// The fix makes writes consistent with their siblings: the identity is the path
// AND what is being written. A retried identical edit still dedupes (same
// content, same key); two different edits to one file are two identities.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { effectSpecForTool } from "../../hooks/lib.mjs";

const REPO = "/repo";
const keyOf = (input) => effectSpecForTool("Edit", input, REPO).idempotencyKey;

describe("a file write's identity is the path AND the content, like every other effect", () => {
  // THREE-CASE OBSERVABLE — the value is the idempotencyKey:
  //   the SAME edit twice            -> same key   (a retry dedupes, unchanged)
  //   a DIFFERENT edit, same file    -> different key (the bug: these collided)
  //   a different FILE               -> different key (unchanged)

  test("two different edits to the same file are two different identities", () => {
    const first  = keyOf({ file_path: "/repo/app.py", old_string: "v=1", new_string: "v=2" });
    const second = keyOf({ file_path: "/repo/app.py", old_string: "v=2", new_string: "v=3" });
    assert.notEqual(first, second,
      "the second edit to a file must not collide with the first — that is the lock-out that abandoned a live mission");
  });

  test("the identical edit retried is the same identity — idempotency is preserved", () => {
    const a = keyOf({ file_path: "/repo/app.py", old_string: "v=1", new_string: "v=2" });
    const b = keyOf({ file_path: "/repo/app.py", old_string: "v=1", new_string: "v=2" });
    assert.equal(a, b,
      "a hook that fires twice for one tool call must still dedupe, or crash-recovery double-counts");
  });

  test("a Write of different content to the same path is a new identity too", () => {
    const one = effectSpecForTool("Write", { file_path: "/repo/a.txt", content: "one" }, REPO).idempotencyKey;
    const two = effectSpecForTool("Write", { file_path: "/repo/a.txt", content: "two" }, REPO).idempotencyKey;
    assert.notEqual(one, two, "overwriting a file with new content is a new effect, not a duplicate");
  });

  test("different files remain different identities", () => {
    const a = keyOf({ file_path: "/repo/a.py", old_string: "x", new_string: "y" });
    const b = keyOf({ file_path: "/repo/b.py", old_string: "x", new_string: "y" });
    assert.notEqual(a, b);
  });

  test("the key still names the path, so a human can read what it touched", () => {
    // The path must survive in the key: the ledger is evidence, and an opaque
    // hash of everything would make "what did it write" unanswerable.
    const k = keyOf({ file_path: "/repo/src/deep/mod.py", old_string: "a", new_string: "b" });
    assert.match(k, /src\/deep\/mod\.py/, "the path a write touched must stay legible in its identity");
  });
});
