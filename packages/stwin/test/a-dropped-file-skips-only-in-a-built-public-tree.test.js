// A test may skip for a missing file only where the release drop list removed
// it. W2.4 dropped internal docs, the Cursor record and two hook wiring files
// from the public tree (tools/release/public-tree.manifest.json), and the tests
// that read them skip there with a NOT_MEASURED reason. The risk is the other
// direction (CLAUDE.md rule 11): "skip when absent" stops being a check the day
// the file is deleted in the private repository. These cases pin when
// droppedFromPublicTree() must refuse to grant a skip.
//
// The observable: the helper's return value. null means the caller reads the
// file and fails loudly. A string means skip, and it must name the file.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers/scratch.js";
import { droppedFromPublicTree, MANIFEST_REL } from "./helpers/public-tree.js";

function tree({ drop, files = [], manifest = true }) {
  const root = scratch("stwin-dropped-");
  if (manifest) {
    mkdirSync(join(root, "tools", "release"), { recursive: true });
    writeFileSync(join(root, ...MANIFEST_REL.split("/")),
      typeof manifest === "string" ? manifest : JSON.stringify({ drop }));
  }
  for (const f of files) {
    mkdirSync(join(root, ...f.split("/").slice(0, -1)), { recursive: true });
    writeFileSync(join(root, ...f.split("/")), "x\n");
  }
  return root;
}

const DROP = [
  { path: "tools/release/private-patterns.json", reason: "private" },
  { path: "STATE.md", decision: "D7", reason: "internal" },
  { path: "internal/", reason: "a dropped directory" },
];

describe("a missing file is a skip only in a tree the drop list was applied to", () => {
  test("built public tree: every drop path absent, so a dropped file skips and the reason names it", () => {
    const root = tree({ drop: DROP });
    const why = droppedFromPublicTree("STATE.md", root);
    assert.equal(typeof why, "string", "a file the public tree drops on purpose was not granted a skip");
    assert.match(why, /^NOT_MEASURED: /, "the skip reason must start with NOT_MEASURED");
    assert.match(why, /STATE\.md/, "the skip reason must name the file that was not read");
    assert.match(why, /D7/, "the skip reason must name the decision that dropped the file");
  });

  test("a file under a dropped directory skips too", () => {
    const root = tree({ drop: DROP });
    assert.match(String(droppedFromPublicTree("internal/notes.md", root)), /^NOT_MEASURED: internal\/notes\.md/);
  });

  test("private repository: the file was deleted but the drop list was not applied, so there is no skip", () => {
    // Only STATE.md is gone; private-patterns.json (dropped from every public
    // tree) is still here. That is a deletion in the private repo, not a release.
    const root = tree({ drop: DROP, files: ["tools/release/private-patterns.json"] });
    assert.equal(droppedFromPublicTree("STATE.md", root), null,
      "a file deleted from the private repository was excused as a public-tree drop");
  });

  test("a file that is present is read, whatever the manifest says", () => {
    const root = tree({ drop: DROP, files: ["STATE.md"] });
    assert.equal(droppedFromPublicTree("STATE.md", root), null);
  });

  test("a missing file the drop list does not name is not excused", () => {
    const root = tree({ drop: DROP });
    assert.equal(droppedFromPublicTree("NEXT.md", root), null,
      "a file nobody decided to drop was excused because it is missing");
    assert.equal(droppedFromPublicTree("STATE.md.bak", root), null, "a prefix match is not a match");
  });

  test("no manifest, an unreadable manifest, or an empty drop list grants no skip", () => {
    assert.equal(droppedFromPublicTree("STATE.md", tree({ manifest: false })), null, "no manifest");
    assert.equal(droppedFromPublicTree("STATE.md", tree({ manifest: "{ not json" })), null, "torn manifest");
    assert.equal(droppedFromPublicTree("STATE.md", tree({ drop: [] })), null, "empty drop list");
    assert.equal(droppedFromPublicTree("STATE.md", tree({ manifest: JSON.stringify({}) })), null, "no drop key");
  });
});
