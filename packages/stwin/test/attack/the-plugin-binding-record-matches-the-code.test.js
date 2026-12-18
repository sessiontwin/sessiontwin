// The plugin-binding design record says what the code does — hook gap 6 of
// 2026-10-24 ("a design record contradicts the code"), re-checked 2026-12-18.
//
// `docs/design/plugin-binding.md` said "Nothing here has been built", rejected
// deduplicating hook registrations in the runtime — which is exactly what
// `claimCall` does — and its §4 table answered `null` (not refused) for writes
// that `touchesRuntime` now refuses. The code is the side that is right (the
// comment above `CALL_CLAIM_FRESH_MS` says why the static rule could not pass
// the record's own red tests), so the record was corrected.
//
// Rule 9, prose is code. THE DISTINGUISHING OBSERVABLE: every row of the
// record's machine-read verdict table is put to `touchesRuntime`, and a row
// whose stated verdict is not the code's fails, naming the row. The §3 check
// is on meaning, not formatting: the passage that rejects runtime
// deduplication must carry a supersession that names the function doing it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { touchesRuntime } from "../../hooks/lib.mjs";

const RECORD = join(import.meta.dirname, "..", "..", "docs", "design", "plugin-binding.md");
const text = readFileSync(RECORD, "utf8");

function verdictRows() {
  const m = /<!--\s*verdicts:begin\s*-->([\s\S]*?)<!--\s*verdicts:end\s*-->/.exec(text);
  assert.ok(m, "the record has no machine-read verdict table (<!-- verdicts:begin --> … <!-- verdicts:end -->)");
  const rows = m[1].split("\n").map((l) => l.trim()).filter((l) => l.startsWith("|") && !/^\|\s*-/.test(l) && !/^\|\s*tool\s*\|/i.test(l));
  return rows.map((l) => {
    const [tool, input, verdict] = l.split("|").slice(1, -1).map((c) => c.trim().replace(/^`|`$/g, ""));
    return { tool, input, verdict: verdict.toLowerCase(), line: l };
  });
}

describe("hook gap 6: the plugin-binding record and the code agree", () => {
  test("every verdict in the record's table is the code's verdict", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "stwin-record-")));
    try {
      const rows = verdictRows();
      assert.ok(rows.length >= 5, `the verdict table has ${rows.length} rows`);
      for (const r of rows) {
        const input = r.input.replaceAll("<home>", homedir());
        const got = r.tool === "Bash"
          ? touchesRuntime("Bash", { command: input }, repo)
          : touchesRuntime(r.tool, { file_path: input, content: "x" }, repo);
        assert.ok(r.verdict === "refused" || r.verdict === "not refused", `unreadable verdict in: ${r.line}`);
        assert.equal(got ? "refused" : "not refused", r.verdict, `the record says "${r.verdict}" for: ${r.line}`);
      }
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("the record does not say that nothing has been built", () => {
    assert.doesNotMatch(text.replace(/\s+/g, " "), /nothing here has been built\./i,
      "the status still says nothing has been built, while plugin/ and the choke point exist");
  });

  test("§3's rejection of runtime deduplication carries the supersession that names claimCall", () => {
    const s3 = /## 3\.[\s\S]*?(?=\n## 4\.)/.exec(text)?.[0] || "";
    assert.ok(s3, "no §3 in the record");
    assert.match(s3, /superseded/i, "§3 rejects runtime deduplication and does not say it was superseded");
    assert.match(s3, /claimCall/, "§3's supersession does not name the code that superseded it");
  });
});
