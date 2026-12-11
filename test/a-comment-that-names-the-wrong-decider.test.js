/**
 * A comment that names the wrong decider.
 *
 * THE DEFECT (measured 2026-09-04). `HirePanel.jsx` returned `undefined` for a
 * department's executor with the comment "server resolves
 * DEFAULT_EXECUTOR_BY_DEPT". No server file has ever read that table — it is a
 * browser-side constant in `base44/shared/hire-agent.js`, imported only by the
 * two formation modules. The server calls `defaultExecutorForDepartment`
 * instead, which special-cases ONLY social and returns `cli://claude-code` for
 * every other department.
 *
 * The cost was not cosmetic. That comment is why a Legal hire from /os silently
 * becomes a Claude Code CLI runner pointed at a git repository, and why the
 * same department hired from /formation — which DOES send the browser table's
 * `agent://worker` — is refused in the chat instead. Two doors, opposite
 * outcomes, and the comment saying they agreed. An audit of this product spent
 * an hour reading the browser table as authoritative before the code disproved
 * it, which is exactly what a false citation buys.
 *
 * This is the same class as `a-citation-that-points-at-the-wrong-line-is-not-a-
 * citation.test.js`: a claim about the enforcement plane that resolves to
 * something real and says something untrue about it. A stale line number is
 * caught by rot; a wrong DECIDER is not, because nothing moves.
 *
 * WHAT THIS PROVES: no client file claims the server resolves a table the
 * server does not import.
 * WHAT IT DOES NOT PROVE: that the two hire doors now agree. They do not — that
 * divergence is real, open, and documented in the comment this guards.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TABLE = "DEFAULT_EXECUTOR_BY_DEPT";

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
}

describe("a comment that names the wrong decider", () => {
  it("no server file reads the browser's executor table — the fact the comment got wrong", () => {
    const server = walk(join(ROOT, "supabase/functions"));
    assert.ok(server.length > 20, `only ${server.length} server files walked; the search below would prove nothing`);
    const readers = server.filter((f) => readFileSync(f, "utf8").includes(TABLE));
    assert.deepEqual(readers.map((f) => f.slice(ROOT.length)), [],
      `${TABLE} is now read on the server. That would make the old comment true and this test's premise stale — ` +
      "re-derive which decider is authoritative before deleting anything.");
  });

  it("no client file claims the server resolves it", () => {
    /* The exact false sentence, and the shape of it. A future comment saying
     * "the server resolves DEFAULT_EXECUTOR_BY_DEPT" in any phrasing is the
     * same defect; this catches the claim, not the wording, by requiring the
     * two ideas not to appear in one line. */
    const client = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "base44"))];
    const offenders = [];
    for (const f of client) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!line.includes(TABLE)) return;
        if (/\bserver\b[^\n]*\bresolve/i.test(line) || /\bresolve[sd]?\b[^\n]*\bserver\b/i.test(line)) {
          offenders.push(`${f.slice(ROOT.length)}:${i + 1}`);
        }
      });
    }
    assert.deepEqual(offenders, [],
      "a client comment says the server resolves the browser's executor table. It does not: " +
      "workspace/index.ts calls defaultExecutorForDepartment (_shared/social-lead-edge.ts), which " +
      "special-cases only social and returns cli://claude-code for everything else.");
  });

  it("the real decider still special-cases social and nothing else", () => {
    /* If this stops being true the corrected comment is wrong in its turn, and
     * the point of the exercise was not to swap one false citation for another. */
    const src = readFileSync(join(ROOT, "supabase/functions/_shared/social-lead-edge.ts"), "utf8");
    assert.match(src, /export function defaultExecutorForDepartment/,
      "the function the corrected comment names is gone from the file it names");
    assert.match(src, /isSocialDepartment\(departmentId\)\s*\?/,
      "defaultExecutorForDepartment no longer branches on social alone; the comment describing it is now wrong");
  });
});
