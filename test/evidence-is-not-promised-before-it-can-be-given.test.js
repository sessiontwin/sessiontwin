/**
 * "JSON A STRANGER CAN RECOMPUTE" — ON A PLANE WITH NO SUCH HANDLER.
 *
 * `fetchEvidenceExport` already asks `planeRefusal(client, "export_evidence")`
 * and answers honestly: `supabase/functions/workspace/index.ts` contains no
 * `export_evidence` action at all, and `NOT_ON_SUPABASE_PLANE.export_evidence`
 * says so in words.
 *
 * `EvidenceDownload` asked nothing. It printed "JSON a stranger can recompute
 * (signatures, Merkle root, inclusion)" and enabled its button on
 * `!client || !workspaceId` alone — so on the production plane the promise was
 * made before the click and withdrawn after it.
 *
 * Evidence a stranger can recompute is this product's proof-of-honesty surface.
 * A founder showing this screen to a customer or an investor read a specific
 * claim about a downloadable signed bundle, clicked, and got a red sentence
 * saying the ledger it describes does not exist here — after the user had already
 * promised it out loud. The truth arrived; it arrived too late to be useful.
 *
 * The post-click refusal was already correct and is untouched. The same answer
 * is simply asked BEFORE the promise.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { planeRefusal } from "../src/lib/os-api.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const codeOf = (t) =>
  t.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

const VIEW = codeOf(read("src/components/os/EvidenceDownload.jsx"));

describe("PREMISE — the handler does not exist on the live plane", () => {
  it("no export_evidence action is served there", () => {
    assert.doesNotMatch(
      read("supabase/functions/workspace/index.ts"),
      /action === "export_evidence"/,
      "the handler exists now — this whole file should be re-read",
    );
  });

  it("and the refusal for it is already written and already answers", () => {
    const r = planeRefusal({ platform: "supabase" }, "export_evidence");
    assert.ok(r, "planeRefusal no longer answers for export_evidence");
    assert.equal(r.blocked.missing, "export_evidence");
    assert.ok(String(r.error).length > 20, "the refusal must say why, not just refuse");
  });

  it("a plane that is NOT known to lack it is not refused", () => {
    assert.equal(planeRefusal({ platform: "base44" }, "export_evidence"), null);
    assert.equal(planeRefusal({}, "export_evidence"), null);
    assert.equal(planeRefusal(null, "export_evidence"), null);
  });
});

describe("THE DEFECT — the promise came before the answer", () => {
  it("the component asks planeRefusal for itself", () => {
    assert.match(
      VIEW,
      /const refusal = planeRefusal\(client, "export_evidence"\)/,
      "the caption and the button still answer without asking the plane",
    );
  });

  it("the recompute claim is not printed when the plane cannot honour it", () => {
    const at = VIEW.indexOf("const caption =");
    assert.ok(at > 0, "HARNESS: the caption was not found");
    const caption = VIEW.slice(at, VIEW.indexOf('if (variant === "settings")', at));
    assert.match(caption, /refusal \?/, "the caption is unconditional again");
    assert.match(caption, /Not on this plane yet/);
    // The claim itself survives, for the planes that can keep it.
    assert.match(caption, /JSON a stranger can recompute/);
  });

  it("and the button is not offered when it cannot finish", () => {
    const buttons = [...VIEW.matchAll(/disabled=\{([^}]*)\}/g)].map((m) => m[1]);
    assert.ok(buttons.length >= 2, `expected both variants' buttons, found ${buttons.length}`);
    for (const b of buttons) {
      assert.match(b, /Boolean\(refusal\)/, `a download button ignores the plane: ${b}`);
    }
  });
});

describe("everything honest about it stays", () => {
  it("the does-not-prove list is still shown", () => {
    assert.match(VIEW, /EVIDENCE_CLAIMS\.does_not_prove/);
  });

  it("the label line is still shown in both branches", () => {
    assert.match(VIEW, /d4_6=/);
    assert.match(VIEW, /isolation_live=/);
  });

  it("the post-click refusals are untouched", () => {
    assert.match(VIEW, /Refused: bundle overclaims/);
    assert.match(VIEW, /Refused: D4\.6 must stay BLOCKED-ON-PLATFORM/);
  });

  it("and the success sentence still refuses to overclaim", () => {
    assert.match(VIEW, /they should not take our word/);
    assert.match(VIEW, /Isolation is not LIVE/);
  });
});
