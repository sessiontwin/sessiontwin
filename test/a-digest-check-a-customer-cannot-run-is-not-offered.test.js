/**
 * A DIGEST CHECK A CUSTOMER CANNOT RUN IS NOT OFFERED.
 *
 * Until 2026-10-11 the mission page printed, under "Skill pack digest":
 * "Check it yourself: from the sessiontwin repo root run
 * scripts/local-plane/recompute-digest.sh <repo>". Every customer saw it. None
 * could follow it: the sessiontwin repository is private, and that script
 * ships in no customer package — not the Connect download, not the worker
 * tarball, not the site. A verification claim that names a program the reader
 * does not have is the writer's word dressed as a check.
 *
 * It was worse than unrunnable for anyone who could run it. The script sorted
 * the pack's files bytewise (LC_ALL=C) while morning's `readPackFiles` sorts
 * with `localeCompare`, so a pack holding `x/SKILL.md` beside `x/reference.md`
 * hashed in a different order and printed a different digest — a false tamper
 * alarm from the feature built to detect tampering. The ordering half is
 * graded in `a-pack-digest-recomputed-in-shell-sorts-the-way-morning-does`.
 *
 * What this file holds the page to (§38, the honest-display vocabulary):
 *   - no path under `scripts/` is rendered, in the source or in the built bundle;
 *   - the panel says the digest is recorded, and that recomputing it outside
 *     SessionTwin is NOT_MEASURED because no customer-runnable tool exists yet.
 *
 * Comments are blanked before any source assertion (`tests-source-block.js`),
 * so a sentence quoted in a comment cannot keep this green.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = "src/components/os/views/MissionDetailView.jsx";
const SRC = readFileSync(join(ROOT, VIEW), "utf8");
const CODE = blankComments(SRC);
const ASSETS = join(ROOT, "dist", "assets");

/** The digest's own `<dd>`: from its `<dt>` to the next `</dd>`. */
function digestBlock() {
  const at = CODE.indexOf("<dt>Skill pack digest</dt>");
  assert.ok(at >= 0, "the Skill pack digest row is gone from the mission page");
  const end = CODE.indexOf("</dd>", at);
  assert.ok(end > at, "the Skill pack digest row has no closing </dd>");
  return CODE.slice(at, end);
}

/** The branch shown for a recorded, well-formed digest — the one customers see. */
function wellFormedBranch(block) {
  const at = block.indexOf("pack.recorded && pack.wellFormed &&");
  assert.ok(at >= 0, "the well-formed digest branch is gone");
  const next = block.indexOf("pack.recorded && !pack.wellFormed", at);
  return block.slice(at, next > at ? next : undefined);
}

describe("the mission page offers no check a customer cannot run", () => {
  it("no path under scripts/ survives outside a comment in the view", () => {
    const hits = [...CODE.matchAll(/scripts\/[\w./<>-]*/g)].map((m) => {
      const line = CODE.slice(0, m.index).split("\n").length;
      return `${VIEW}:${line} ${m[0]}`;
    });
    assert.deepEqual(hits, [], "a repository-internal script path is still in rendered code");
  });

  it("the digest row neither names the script nor tells them to run anything", () => {
    const block = digestBlock();
    assert.doesNotMatch(block, /recompute-digest/, "the digest row still names recompute-digest.sh");
    assert.doesNotMatch(block, /PACK_DIGEST_CHECK_CMD/, "the digest row still renders the internal command");
    assert.doesNotMatch(block, /Check it yourself/i, "the digest row still offers a check");
    assert.doesNotMatch(block, /repo root|\brun\b/i, "the digest row still instructs them to run something");
  });

  it("the well-formed branch says the digest is recorded and cannot yet be recomputed outside SessionTwin", () => {
    /* JSX text collapses runs of whitespace, so the sentence is matched the way it renders. */
    const branch = wellFormedBranch(digestBlock()).replace(/\s+/g, " ");
    assert.match(branch, /\{NOT_MEASURED\}/, "the absence is not spoken in the honest-display word");
    assert.match(branch, /recorded/i, "the branch does not say the digest is recorded");
    assert.match(branch, /cannot yet be recomputed outside SessionTwin/, "the branch does not say it cannot be recomputed outside SessionTwin");
    assert.match(branch, /no tool[^<]*ships to customers/i, "the branch does not say why — no customer-runnable tool");
  });

  it("NOT_MEASURED is the honest-display constant, not a word minted on this screen", () => {
    assert.match(CODE, /import \{[^}]*\bNOT_MEASURED\b[^}]*\} from "\.\.\/\.\.\/\.\.\/lib\/honest-display\.js";/);
  });
});

describe("the built bundle agrees — guard the artifact, not the component", () => {
  const files = existsSync(ASSETS) ? readdirSync(ASSETS).filter((f) => f.endsWith(".js")) : [];

  it("dist/assets has JS to scan (run `node bin/prepare.js` first if this fails)", () => {
    assert.ok(files.length > 0, "no dist/assets/*.js");
  });

  it("no shipped chunk carries the repository-internal digest script", () => {
    const carriers = files.filter((f) => {
      const s = readFileSync(join(ASSETS, f), "utf8");
      return s.includes("recompute-digest") || s.includes("scripts/local-plane");
    });
    assert.deepEqual(carriers, [], "a shipped chunk still names scripts/local-plane/recompute-digest.sh");
  });

  it("the marker the code-split test reads still lives in MissionDetailView's own chunk", () => {
    /* `the-office-does-not-ship-every-room-on-first-paint` proves the room is
     * not in the main chunk by the ABSENCE of `content_only_digest` there.
     * If the string left the bundle altogether that absence would hold for
     * every build and its assertion would stop being a check. */
    const chunk = files.find((f) => f.startsWith("MissionDetailView-"));
    assert.ok(chunk, "MissionDetailView has no chunk of its own");
    assert.match(readFileSync(join(ASSETS, chunk), "utf8"), /content_only_digest/);
  });
});
