/**
 * /FORMATION TOLD THEM "THIS MAC IS NOT ONLINE" WHEN NOBODY HAD MEASURED THE MAC.
 *
 * `submitDirection` chose its done-screen sentence on
 * `health?.workspace?.worker_online`. When connection_health FAILED, `health`
 * is null — the page's own banner says "Nothing on this page is a measurement
 * of your machine" — and the falsy read printed "Objective recorded. This Mac
 * is not online — blocked honestly, not queued." That is a measurement nobody
 * took, and a status (blocked) the objective row does not have:
 * create_objective records it open and answers its own `next` sentence, which
 * the page threw away.
 *
 * The plane's `next` is always shown now. The Mac clause is added only when
 * the Mac was measured, and it says the objective waits — not that it is
 * blocked. (audit F173)
 *
 * THIS DRIVES THE REAL `submitDirection`, lifted out of `Formation.jsx`, with
 * the real `companyMacState`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { companyMacState } from "../src/lib/company-mac-state.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "src/pages/Formation.jsx"), "utf8");
const NEXT = "Nothing has run yet — the next tick picks this up if an employee, a repo, and this machine are online.";

function fnDecl(anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at > -1, `the anchor moved: ${anchor}`);
  let i = src.indexOf("{", src.indexOf(")", at));
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) break; }
  }
  return src.slice(at, i + 1);
}

async function noteFor(health) {
  let note = "";
  const names = [
    "client", "workspaceId", "busy", "objectiveStatement", "objectiveTarget", "setErr", "setBusy",
    "setObjectiveNote", "createObjective", "setObjectiveRecorded", "health", "setStep", "companyMacState",
  ];
  // eslint-disable-next-line no-new-func
  const submit = new Function(...names, `return (${fnDecl("async function submitDirection(e)")});`)(
    {}, "ws-1", false, "Ship the billing fix", "", () => {}, () => {},
    (t) => { note = t; },
    async () => ({ ok: true, objective: { id: "ob-1", status: "open" }, next: NEXT }),
    () => {}, health, () => {}, companyMacState,
  );
  await submit({ preventDefault() {} });
  return note;
}

test("connection_health FAILED: the note does not say the Mac is offline, and carries the plane's next", async () => {
  const note = await noteFor(null);
  assert.doesNotMatch(note, /not online/, `the Mac was never measured, yet the note reads: "${note}"`);
  assert.doesNotMatch(note, /blocked/, `the objective is open, yet the note reads: "${note}"`);
  assert.ok(note.includes(NEXT), `the plane's own next sentence was replaced: "${note}"`);
});

test("a measured offline Mac: the note keeps the plane's next and says the objective waits, not that it is blocked", async () => {
  const note = await noteFor({ workspace: { cli_linked: true, worker_online: false } });
  assert.ok(note.includes(NEXT), `the plane's own next sentence was replaced: "${note}"`);
  assert.match(note, /not online/, note);
  assert.doesNotMatch(note, /blocked/, note);
});

test("CONTROL: a measured online Mac reads the plane's next alone", async () => {
  const note = await noteFor({ workspace: { cli_linked: true, worker_online: true } });
  assert.equal(note, NEXT);
});
