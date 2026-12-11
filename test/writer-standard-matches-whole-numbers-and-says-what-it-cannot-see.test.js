/**
 * W2 MATCHES A NUMBER, NOT A SUBSTRING — AND W2/W4 SAY WHAT THEY CANNOT SEE.
 *
 * Audit F29 (2026-09-29), on `src/lib/writer-standard.js`, the module all three
 * department graders (content, marketing, sales) rest on through `checkAll`.
 *
 * 1. W2 asked `printed.includes(d)`, so "We onboarded 300 companies." passed
 *    when the only printed output was "3000 users.csv", and any one-digit claim
 *    passed if a date sat anywhere in a fence. A number is now evidence only
 *    where the printed output carries that WHOLE number (commas normalised on
 *    both sides).
 *
 * 2. A fence is not required to be command output: "The billing path is
 *    verified and 4,000 customers use it." followed by a fence the writer typed,
 *    "4,000 verified", clears W2 and W4. Deciding provenance would mean
 *    re-running the command, which this module does not do. So the header no
 *    longer calls W2 and W4 DECIDED without qualification, and `checkAll`
 *    returns `fences: "PARTIAL"` — a string, like `W6: "NOT_MEASURED"`, so no
 *    caller can read a green W2/W4 as "these numbers were measured".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkAll, checkW2, checkW4 } from "../src/lib/writer-standard.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("W2 — a number is evidence only where it was printed whole", () => {
  it("refuses 300 when the only printed number is 3000", () => {
    const doc = "2026-09-29 REPORT\n\nWe onboarded 300 companies.\n\n```\n$ wc -l users.csv\n3000 users.csv\n```\n";
    const r = checkW2(doc);
    assert.equal(r.ok, false, "W2 accepted 300 because '3000' contains it");
    assert.deepEqual(r.unsupported, ["300"]);
  });

  it("refuses a one-digit claim that only a printed date contains", () => {
    const doc = "2026-09-29 REPORT\n\nIt took 9 attempts.\n\n```\n$ date -I\n2026-09-29\n```\n";
    assert.deepEqual(checkW2(doc).unsupported, ["9"], "a date in a fence vouched for a one-digit claim");
  });

  it("still accepts the same number printed with or without its thousands separator", () => {
    assert.equal(checkW2("2026-09-29 REPORT\n\n4,000 rows.\n\n```\n$ wc -l x\n4000 x\n```\n").ok, true);
    assert.equal(checkW2("2026-09-29 REPORT\n\n4000 rows.\n\n```\n$ wc -l x\n4,000 x\n```\n").ok, true);
  });

  it("still accepts a number the output prints next to a unit", () => {
    const doc = "2026-09-29 REPORT\n\nThe run took 45 seconds and cost $0.1702.\n\n```\nexit 0 · 45s · $0.1702\n```\n";
    assert.equal(checkW2(doc).ok, true, checkW2(doc).detail);
  });
});

describe("W2/W4 — a fence the writer typed is not a command it ran", () => {
  it("checkAll says the fences are PARTIAL evidence, as a string a caller cannot mistake for a pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "writer-standard-f29-"));
    const p = join(dir, "self-typed.md");
    writeFileSync(p, "2026-09-29 REPORT\n\nThe billing path is verified and 4,000 customers use it.\n\n```\n4,000 verified\n```\n");
    const r = checkAll(p, ROOT);
    assert.equal(typeof r.fences, "string", "checkAll carries no word for what a fence proves");
    assert.match(r.fences, /^PARTIAL\b/);
    assert.match(r.W2.detail, /not decided|NOT decided/i, `W2 detail: ${r.W2.detail}`);
    assert.match(checkW4("2026-09-29 REPORT\n\nIt is verified.\n\n```\nverified\n```\n").detail, /not decided|NOT decided/i);
  });

  it("the module's header no longer calls W2 and W4 plainly DECIDED", () => {
    const src = readFileSync(join(ROOT, "src/lib/writer-standard.js"), "utf8");
    const header = src.slice(0, src.indexOf("*/"));
    for (const rule of ["W2", "W4"]) {
      const line = header.split("\n").find((l) => l.includes(` ${rule} `));
      assert.ok(line, `HARNESS: no ${rule} line in the header`);
      const tail = header.slice(header.indexOf(line)).split("\n").slice(0, 3).join("\n");
      assert.match(tail, /PARTIAL/, `${rule} is still advertised as DECIDED: ${tail}`);
    }
  });
});
