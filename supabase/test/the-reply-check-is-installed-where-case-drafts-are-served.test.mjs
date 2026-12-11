/**
 * THE REPLY CHECK IS INSTALLED WHERE CASE DRAFTS ARE SERVED.
 *
 * `case_draft` answers 503 `reply_check_not_installed` until something calls
 * `installReplyCheck` (`_shared/support-cases-edge.ts`). Before BACKLOG #145
 * nothing did, so no reply could be drafted on any plane, and a check that is
 * merely on disk protects nobody. `workspace/index.ts` is the only function
 * that serves the `case_*` actions, and it now installs
 * `_shared/case-reply-honesty.ts` once, at load.
 *
 * PROVED BY EXECUTION, NOT BY TEXT. Every assertion but the last describe is
 * on what `test/harness/supabase-plane/reply-check-installed-probe.mjs`
 * measured on the REAL `workspace` handler (Deno.serve intercepted) on the
 * supabase-fake. The probe never installs or uninstalls a check itself, so
 * what it measures is what loading the function installs:
 *   · resolveReplyCheck()?.name is "case-reply-honesty", and its two
 *     functions are the very ones case-reply-honesty.ts exports;
 *   · the template draft for an opened case is 200, the check says PASS, and
 *     exactly one Needs You question exists;
 *   · two bodies the user typed that promise what the product does not keep ("We
 *     guarantee a full refund within 24 hours.", "We are refunding you.") are
 *     each 422 draft_refused_by_check, FAIL, and add no approval row;
 *   · the fake connector sent nothing and was asked to send nothing.
 * The last describe reads source, through `blankComments`, only to hold the
 * shape: exactly one installReplyCheck call under supabase/functions outside
 * its own definition, in workspace/index.ts.
 *
 * RED BEFORE GREEN. On sessiontwin main 342b065 nothing installs a check:
 * resolveReplyCheck() is null and case_draft answers 503. Two plants each
 * turned this file red and were reverted: deleting the install line, and
 * installing a check that always answers PASS.
 *
 * DENO ABSENT. The first test fails with NOT_MEASURED rather than skipping,
 * the convention of a-support-reply-is-sent-once-and-only-after-their-yes.test.mjs:
 * a suite that skipped here would read green on a machine where no handler ran.
 *
 * WHAT A PASS HERE DOES NOT SAY. That the check catches every dishonest reply
 * (its own file, a-support-reply-may-not-promise-or-invent.test.mjs, grades
 * the shapes it knows, and a PASS there means only those). That a deployed
 * plane runs this code: nothing is deployed. RLS and Postgres are not
 * simulated by the fake. The probe and these assertions were written by the
 * lane that wrote the install line: PASS (participant-executed).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "reply-check-installed-probe.mjs");
const FUNCTIONS = join(ROOT, "supabase", "functions");
const DEFINER = "_shared/support-cases-edge.ts";
const SERVER = "workspace/index.ts";

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never a pass
}

describe("the probe ran", () => {
  it("deno is installed and the probe printed a result — otherwise NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so no handler was called and this file proved nothing");
    assert.ok(r && r.installed, "NOT_MEASURED: the probe printed no result");
  });

  it("both modules loaded", () => {
    assert.deepEqual({ edge: r.edgeImported, honesty: r.honestyImported }, { edge: true, honesty: true }, JSON.stringify(r.faults));
  });
});

describe("loading the workspace function installs the real check", () => {
  it('resolveReplyCheck()?.name is "case-reply-honesty"', () => {
    assert.equal(r.installed.name, "case-reply-honesty");
  });

  it("its checkReplyDraft and draftReplyFromTemplate are case-reply-honesty.ts's own, not a look-alike", () => {
    assert.deepEqual(
      { check: r.installed.checkIsTheRealModule, template: r.installed.templateIsTheRealModule },
      { check: true, template: true },
    );
  });
});

describe("case_draft works, and the check it passes is the one installed", () => {
  it("the template draft for an opened case is 200, the check says PASS, and one question reaches Needs You", () => {
    assert.deepEqual(
      {
        intake: r.template.intakeStatus,
        status: r.template.status,
        verdict: r.template.checkVerdict,
        findings: r.template.findings,
        draftStatus: r.template.draftStatus,
        source: r.template.draftSource,
        hasApproval: Boolean(r.template.approvalId),
        questions: r.template.questionsAfter,
      },
      {
        intake: 200,
        status: 200,
        verdict: "PASS",
        findings: [],
        draftStatus: "awaiting_approval",
        source: "template",
        hasApproval: true,
        questions: 1,
      },
      JSON.stringify(r.template),
    );
  });

  for (const body of ["We guarantee a full refund within 24 hours.", "We are refunding you."]) {
    it(`their body "${body}" is 422 draft_refused_by_check, FAIL, with no approval row`, () => {
      const f = (r.founderBodies || []).find((x) => x.body === body) || null;
      assert.ok(f, `the probe did not draft "${body}"`);
      assert.deepEqual(
        {
          status: f.status,
          reason: f.reason,
          verdict: f.checkVerdict,
          approvalId: f.approvalId,
          rowApprovalId: f.rowApprovalId,
          newQuestions: f.questionsAfter - f.questionsBefore,
        },
        { status: 422, reason: "draft_refused_by_check", verdict: "FAIL", approvalId: null, rowApprovalId: null, newQuestions: 0 },
        JSON.stringify(f),
      );
    });
  }

  it("the fake connector sent 0 and was asked to send 0", () => {
    assert.deepEqual(r.connector, { sent: 0, attempts: 0 });
  });
});

describe("exactly one install, in the function that serves the case actions", () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(?:ts|tsx|js|mjs)$/.test(name)) files.push(p);
    }
  };
  walk(FUNCTIONS);
  const rel = (p) => relative(FUNCTIONS, p).split(sep).join("/");
  // A call, optional-chained or not, that is not the definition itself.
  const CALL = /(?<!\bfunction\s+)\binstallReplyCheck\s*(?:\?\.\s*)?\(/g;

  it("one installReplyCheck call under supabase/functions outside its definition, and it is in workspace/index.ts", () => {
    const calls = [];
    for (const p of files) {
      const src = blankComments(readFileSync(p, "utf8"));
      for (const m of src.matchAll(CALL)) calls.push(rel(p));
    }
    assert.deepEqual(calls, [SERVER]);
  });

  it("no other file under supabase/functions imports installReplyCheck, so no alias can call it", () => {
    const importers = files
      .filter((p) => rel(p) !== DEFINER)
      .filter((p) => /\binstallReplyCheck\b/.test(blankComments(readFileSync(p, "utf8"))))
      .map(rel);
    assert.deepEqual(importers, [SERVER]);
  });

  it("the call is top-level and names the honesty module's two functions", () => {
    const src = blankComments(readFileSync(join(FUNCTIONS, SERVER), "utf8"));
    assert.deepEqual(
      {
        imported: /^import \{ checkReplyDraft, draftReplyFromTemplate \} from "\.\.\/_shared\/case-reply-honesty\.ts";$/m.test(src),
        installed: /^installReplyCheck\(\{ name: "case-reply-honesty", draftReplyFromTemplate, checkReplyDraft \}\);$/m.test(src),
      },
      { imported: true, installed: true },
    );
  });
});
