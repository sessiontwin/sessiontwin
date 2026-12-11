/**
 * A citation that points at the wrong line is not a citation.
 *
 * THE DEFECT (measured 2026-09-03). `bin/check-secrets.js` explains WHY it may
 * call `workspace/social_accounts` with a service token, and it does the honest
 * thing: it cites the enforcement code rather than asserting a conclusion.
 *
 *     ... It is NOT in
 *     OWNER_ONLY_WORKSPACE_ACTIONS (`_shared/iam.ts`, the frozen array ...), so
 *     requireOwner returns ok at its `!isOwnerOnlyAction(action)` early return ...
 *
 * Both numbers were correct when written and rotted three times in one day, as
 * lane after lane inserted into `_shared/iam.ts`. Nothing conflicted, git
 * reported nothing, every suite stayed green: each lane was right alone, and
 * merging them made this comment wrong.
 *
 * That is worse than an uncited claim. A stale pin still resolves to a real line
 * of real code; it is simply a different line, and a reader following it to check
 * the reasoning is shown something that does not support it.
 *
 * REVISED 2026-09-04, after the pins rotted a THIRD time in one day. The first
 * version required line numbers and checked they pointed at the right content.
 * That is strictly better than checking the numbers are unchanged, and it still
 * failed the same way: every insertion into `_shared/iam.ts` moved them, and
 * renumbering bought hours. The array closed at :165, :186, :191, :209;
 * requireOwner's early return sat at :209, :229, :234, :252.
 *
 * So the comment now cites SYMBOLS, and this checks the symbols exist where the
 * sentence says they are — same claim, on the one coordinate that has not moved.
 * The old version's own failure text said an uncited claim about the enforcement
 * plane is a step down. It is. This is not that: a symbol is a citation, and a
 * better one than a number that is wrong by lunchtime.
 *
 * WHAT THIS PROVES: check-secrets.js's two claims about the enforcement plane
 * name things that exist in the file it names.
 * WHAT IT DOES NOT PROVE: that the reasoning they support is sound, or that
 * any other citation anywhere in this repository resolves. It guards two
 * claims in one file.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CHECK_SECRETS = join(ROOT, "bin/check-secrets.js");
const IAM = join(ROOT, "supabase/functions/_shared/iam.ts");

describe("a citation that points at the wrong line is not a citation", () => {
  let secrets;
  let iam;

  before(() => {
    secrets = readFileSync(CHECK_SECRETS, "utf8");
    iam = readFileSync(IAM, "utf8");
  });

  it("check-secrets.js still cites _shared/iam.ts for the owner-only array", () => {
    assert.match(secrets, /OWNER_ONLY_WORKSPACE_ACTIONS \(`_shared\/iam\.ts`/,
      "the claim that social_accounts is absent from the owner-only list must name where that list lives");
  });

  it("the array it names is really there, and really frozen", () => {
    assert.match(iam, /export const OWNER_ONLY_WORKSPACE_ACTIONS = Object\.freeze\(\[/,
      "check-secrets.js cites a frozen array in _shared/iam.ts; if it stops being frozen the citation is describing something else");
  });

  it("social_accounts is genuinely absent from it — the claim, not the citation", () => {
    const open = iam.indexOf("OWNER_ONLY_WORKSPACE_ACTIONS = Object.freeze([");
    const close = iam.indexOf("] as const)", open);
    assert.ok(open !== -1 && close > open, "could not read the array's bounds");
    const arr = iam.slice(open, close);
    assert.doesNotMatch(arr, /"social_accounts"/,
      "check-secrets.js calls workspace/social_accounts with a service token BECAUSE it is not owner-only. " +
      "If it has been added to the list, that call now needs an owner and the comment is false.");
  });

  it("requireOwner's early return is named, and exists", () => {
    assert.match(secrets, /!isOwnerOnlyAction\(action\)` early return/,
      "the comment must name the branch that lets a non-owner-only action through");
    /* Matched loosely on purpose. The first version pinned the exact source line
     * `if (!isOwnerOnlyAction(action)) return { ok: true };` and a mutation that
     * only added braces — identical semantics, ordinary formatting — walked past
     * it green. That is the same defect as the line numbers this test was
     * rewritten to escape, wearing a string instead of an integer: pinning how
     * the code is written rather than what it does. What must hold is that
     * requireOwner has a branch keyed on !isOwnerOnlyAction that returns ok. */
    /* Scoped to requireOwner's own body. A whole-file match found
     * `isOwnerOnlyAction` in its own declaration and passed even with the branch
     * deleted — loosening the pin far enough to survive reformatting had
     * loosened it far enough to survive removal, which is the opposite failure
     * and the worse one. Both mutations are run in the commit that landed this. */
    const start = iam.indexOf("export function requireOwner");
    assert.ok(start !== -1, "requireOwner is gone from _shared/iam.ts entirely");
    const body = iam.slice(start, iam.indexOf("\nexport ", start + 10));
    const branch = /!isOwnerOnlyAction\(action\)[\s\S]{0,40}?ok:\s*true/;
    assert.match(body, branch,
      "the branch check-secrets.js names must exist in _shared/iam.ts: a guard on " +
      "!isOwnerOnlyAction(action) that returns ok. Formatting may change; the branch may not vanish.");
  });

  it("no line number crept back into either citation", () => {
    assert.doesNotMatch(secrets, /_shared\/iam\.ts:\d/,
      "line pins into iam.ts rotted three times on 2026-09-04; the comment cites symbols now, and a returning pin is a regression");
  });
});
