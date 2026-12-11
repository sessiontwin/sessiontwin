/**
 * The MCP server offers exactly the step kinds the plane keeps.
 *
 * `sessiontwin_append_steps` (mcp/src/tools.js) declares `kind` as a zod enum.
 * The MCP server cannot import `supabase/functions/_shared/step-kind.ts` (Deno,
 * TypeScript), so it carries a literal list — the shape that drifts, and did:
 * until 2026-10-01 it offered `read`, `edit` and `test`, none of which is in
 * `STEP_KINDS`. `report` runs every step through `coerceStepKind`, which turns
 * an unknown kind into `note` without an error — so a client that trusted the
 * tool's own schema had its `test` step stored as a plain note, and nothing in
 * the response said so. The same list refused `assistant`, which the plane
 * accepts and the SPA renders as the model's own words by that kind alone.
 *
 * Two kinds in `STEP_KINDS` are NOT offered, on purpose, and named here so the
 * exclusion cannot rot into a silent hole:
 *   · `ledger_head` — `report` writes it itself on close (the bound head the
 *     verifier compares against, `storedHeadFromSteps` in verdict-write.ts).
 *     A tool that let a client append one would invite it to author the very
 *     row the cross-check reads as the stored side.
 *   · `completed` — listed by step-kind.ts among the kinds `report` writes
 *     itself; no client (morning's ledger, the MCP server) emits it.
 *
 * So the binding is: offered = STEP_KINDS − PLANE_WRITTEN, exactly. Every
 * offered kind must survive `coerceStepKind` unchanged (the laxer direction,
 * which loses data silently), and every kind a caller may send must be offered
 * (the stricter direction, which refuses a kind the plane would keep). The
 * enum is read out of the MCP source as text, the way done-when-drift.test.js
 * reads the done_when enum — mcp/ has no node_modules in every checkout.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");

const sk = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/step-kind.ts")).href
);

/** Kinds the plane writes itself and no caller may append through the tool. */
const PLANE_WRITTEN = ["completed", "ledger_head"];

/** The literal values of the `kind: z.enum([...])` inside sessiontwin_append_steps. */
function declaredStepKinds() {
  const src = readFileSync(join(ROOT, "mcp/src/tools.js"), "utf8");
  const tool = src.indexOf('"sessiontwin_append_steps"');
  assert.ok(tool > -1, "MCP no longer registers sessiontwin_append_steps");
  // The tool's own registration ends where the next one begins.
  const next = src.indexOf("server.registerTool(", tool);
  const body = src.slice(tool, next > -1 ? next : undefined);
  const at = body.search(/kind:\s*z\s*\.enum\(\[/);
  assert.ok(at > -1, "sessiontwin_append_steps no longer declares kind as a z.enum — a free string would reach coerceStepKind unchecked");
  const open = body.indexOf("[", at);
  const arr = body.slice(open + 1, body.indexOf("]", open));
  return [...arr.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
}

describe("the MCP server offers only step kinds the plane keeps", () => {
  it("the enum can be read at all", () => {
    const declared = declaredStepKinds();
    assert.ok(declared.length > 0, "read an empty enum — the extraction is broken, not the list");
  });

  it("every kind the MCP tool offers survives coerceStepKind unchanged", () => {
    const silentlyNoted = declaredStepKinds().filter((k) => sk.coerceStepKind(k) !== k);
    assert.deepEqual(
      silentlyNoted,
      [],
      `MCP offers ${JSON.stringify(silentlyNoted)}, which report stores as "note" without an error`,
    );
  });

  it("the plane-written kinds are real kinds, and the tool does not offer them", () => {
    for (const k of PLANE_WRITTEN) {
      assert.ok(sk.STEP_KINDS.includes(k), `PLANE_WRITTEN names "${k}", which STEP_KINDS no longer holds — this list has rotted`);
    }
    const offered = declaredStepKinds().filter((k) => PLANE_WRITTEN.includes(k));
    assert.deepEqual(offered, [], `MCP lets a client append ${JSON.stringify(offered)}, which only the plane writes`);
  });

  it("every kind a caller may send is offered — exactly STEP_KINDS minus the plane-written ones", () => {
    const expected = sk.STEP_KINDS.filter((k) => !PLANE_WRITTEN.includes(k));
    assert.deepEqual(
      [...declaredStepKinds()].sort(),
      [...expected].sort(),
      "MCP's append_steps kind enum has drifted from supabase/functions/_shared/step-kind.ts",
    );
  });
});
