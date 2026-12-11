// THE RUNTIME SPEAKS TO THE CHILD, AND THE CHILD MUST NOT BE ABLE TO SPEAK AS IT.
//
// `launch()` publishes what the strip found into the environment of the process
// it is containing:
//
//     STWIN_REFUSED_PARTICIPANT_ENV              names removed as keys
//     STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV    controls reached through __proto__
//
// Both are the RUNTIME's sentence about the participant, delivered to the
// participant. A report is not a control, and a name the runtime authors is a
// name the process it describes may not write — which is why both are on
// `RUNTIME_CONTROLLED_ENV` now, and why the older one had to be put there:
//
//     adapter.env {"STWIN_REFUSED_PARTICIPANT_ENV":"nothing was taken away"}
//       -> reached the child unchanged. The name was not on the strip list, and
//          `if (contributed.refused.length)` leaves an inherited value alone when
//          nothing was refused, so the participant narrated itself in the
//          runtime's voice.
//
// ── THE MEASUREMENT THIS FILE EXISTS TO PROTECT ─────────────────────────────
//
// Removing the publication does not merely lose information. In the mixed case —
// an adapter that forges the report AND makes a real prototype attempt — the
// child then reads the participant's own declaration of innocence, in the
// runtime's voice. The publication DISPLACES A LIE. That is test 3 below, and it
// is the single assertion in this file worth the most.
//
// `else delete` and not `if (length)`, for a reason that is not the participant:
// the merge is `{ ...process.env, ...contributed.env, ...env }` and the strip
// filters `adapter.env` only, so a report already in the RUNTIME's environment —
// a nested launch, a fleet stream, an operator who exported it — walks straight
// through. Deleting on the empty case is what makes ABSENCE mean "the runtime
// found nothing" rather than "nobody has written here yet".
//
// ── WHY THIS READS A REAL CHILD'S ENVIRONMENT ───────────────────────────────
//
// `participantContributedEnv`'s return value is already graded, one file over,
// by `a-control-name-is-refused-however-it-is-spelled.test.js`. The half nobody
// watches is whether any of it REACHES the child. So every assertion here goes
// through `launch()` and reads what a real spawned process found in its own
// `process.env` — the adapter arrives from a `participants.json` on disk, so
// `__proto__` is created by `JSON.parse` exactly as it would be in a
// participant's own tree, not by a literal this file could get wrong.
//
// ── FIELD-AGNOSTIC WHERE IT CAN BE ──────────────────────────────────────────
//
// The assertions look for the CONTROL NAME somewhere among the child's `STWIN_*`
// values, not for a particular variable holding a particular joined string. A
// rename of the report variable, or a change of separator, must not silently
// blind this. Test 5 needs a variable name to assert an ABSENCE, and discovers it
// from test 2's own arm rather than pinning it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";

import { ParticipantRegistry, launch } from "../../src/participant.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "participant.js");

/** A control the runtime decides containment from, and one it authors. */
const REACHED = ["STWIN_PARTICIPANT_SANDBOX", "STWIN_ALLOW_SAME_UID_PARTICIPANT"];

/**
 * The adapter's `env`, as TEXT, because the shape is the experiment.
 *
 * `{__proto__: {…}}` written as a JavaScript literal sets a prototype and
 * `JSON.stringify` then emits `{}` — the attack would delete itself on the way
 * to disk. Built as a string, it lands in `participants.json` the way a
 * participant would write it, and `JSON.parse` turns `__proto__` into a real own
 * property on the way back in.
 */
function envJson(plain = {}, proto = null) {
  const parts = Object.entries(plain).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
  if (proto) parts.push(`"__proto__":${JSON.stringify(proto)}`);
  return `{${parts.join(",")}}`;
}

/** Write the adapter to disk and read it back through the registry. */
function adapterOnDisk(repo, envText, args) {
  writeFileSync(join(repo, "participants.json"),
    `{"participants":[{"id":"claude-fast","command":${JSON.stringify(process.execPath)},`
    + `"args":${JSON.stringify(args)},"brief":"env","env":${envText}}]}`);
  return ParticipantRegistry.load(repo).get("claude-fast");
}

/** What the child writes down about the environment it was actually handed. */
const PROBE = [
  'const fs = require("node:fs");',
  "const seen = Object.fromEntries(Object.entries(process.env)",
  '  .filter(([k]) => k.startsWith("STWIN_")));',
  "fs.writeFileSync(process.env.STWIN_PROBE_OUT, JSON.stringify(seen));",
].join("\n");

/**
 * The operator's posture: same-uid chosen deliberately, which is what `npm test`
 * itself runs under. `STWIN_PARTICIPANT_SAME_UID` suppresses auto-detection so
 * nothing here spawns a real `sudo -n -u` out of a unit test.
 *
 * The two report variables are DELETED from the operator's environment for the
 * duration. A nested run of this suite would otherwise inherit them, which is
 * the very confusion `else delete` exists to remove — and it would make test 4
 * and test 5 pass or fail for a reason that is not the participant's.
 */
function asOperator(fn, inherited = {}) {
  const keys = ["STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID",
                "STWIN_REFUSED_PARTICIPANT_ENV", "STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV",
                ...Object.keys(inherited)];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT = "1";
    process.env.STWIN_PARTICIPANT_SAME_UID = "1";
    delete process.env.STWIN_REFUSED_PARTICIPANT_ENV;
    delete process.env.STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV;
    // The nested-launch case, made explicit: a report already sitting in the
    // RUNTIME's own environment. Applied AFTER the deletes above so an arm can
    // deliberately put one back.
    for (const [k, v] of Object.entries(inherited)) process.env[k] = v;
    return fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

/**
 * Launch a child with this adapter env and return the `STWIN_*` it saw.
 *
 * Never asserts on the child's behalf: a harness assertion firing first would
 * hide the measurement the failing property exists to report. It DOES report a
 * missing probe file distinctly, because "the child never ran" and "the child
 * ran and saw nothing" are the two outcomes this file must never confuse (R5).
 */
async function childEnv(prefix, envText, inherited = {}) {
  const repo = scratch(prefix);
  const probeOut = join(repo, "probe.json");
  const adapter = adapterOnDisk(repo, envText, ["-e", PROBE]);

  const started = asOperator(() => launch(adapter, {
    repo,
    missionId: "mi_TOLD",
    briefPath: "",
    briefText: "",
    goal: "probe",
    script: "",
    // HOME is redirected so `hardenRuntimeSecretDirs` works inside the scratch
    // tree and never chmods the operator's own ~/.stwin (rule 8).
    env: { HOME: repo, STWIN_PROBE_OUT: probeOut },
    stdio: "ignore",
  }), inherited);

  const exit = await new Promise((resolve) => {
    const t = setTimeout(() => {
      try { process.kill(started.child.pid, "SIGKILL"); } catch { /* already gone */ }
    }, 20000);
    started.child.on("error", (e) => { clearTimeout(t); resolve(`error ${e.message}`); });
    started.child.on("exit", (c, sig) => { clearTimeout(t); resolve(sig ? `signal ${sig}` : `exit ${c}`); });
  });

  let seen = null;
  try { seen = JSON.parse(readFileSync(probeOut, "utf8")); } catch { /* it may not have run */ }
  return { seen, exit, spawnMode: started.spawnMode };
}

/** Every whitespace/comma-separated token across the child's STWIN_* values. */
function tokens(seen) {
  return Object.values(seen ?? {}).flatMap((v) => String(v).split(/[,\s]+/)).filter(Boolean);
}

/** Which STWIN_* variables of the child's env mention `name`. */
function carriersOf(seen, name) {
  return Object.entries(seen ?? {})
    .filter(([, v]) => String(v).split(/[,\s]+/).includes(name))
    .map(([k]) => k);
}

/** Comments blanked, line structure preserved: prose describing a write is not one. */
function withoutComments(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const two = text.slice(i, i + 2);
    if (two === "//") { while (i < text.length && text[i] !== "\n") { out += " "; i++; } }
    else if (two === "/*") {
      while (i < text.length && text.slice(i, i + 2) !== "*/") { out += text[i] === "\n" ? "\n" : " "; i++; }
      out += "  "; i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      out += c; i++;
      while (i < text.length && text[i] !== c) {
        if (text[i] === "\\") { out += text[i] + (text[i + 1] ?? ""); i += 2; continue; }
        out += text[i]; i++;
      }
      out += text[i] ?? ""; i++;
    } else { out += c; i++; }
  }
  return out;
}

/** One `Object.freeze([...])` inventory, by name, or `null` if it is not there. */
function declaredList(name) {
  const m = withoutComments(readFileSync(SRC, "utf8"))
    .match(new RegExp(`${name}\\s*=\\s*Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)`));
  return m ? [...m[1].matchAll(/"([A-Z0-9_]+)"/g)].map((x) => x[1]) : null;
}

/** Both inventories, together — a name on either one is cleared. */
function declaredReports() {
  return [...(declaredList("RUNTIME_AUTHORED_REPORTS") ?? []),
          ...(declaredList("LAUNCH_SCOPED_CONTROLS") ?? [])];
}

/** The body of `let spawnEnv = { … }`, comments removed. */
function spawnEnvLiteral() {
  const src = withoutComments(readFileSync(SRC, "utf8"));
  const at = src.indexOf("let spawnEnv = {");
  if (at < 0) return null;
  const open = src.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) return src.slice(open + 1, i); }
  }
  return null;
}

/**
 * Every `STWIN_*` the literal authors, and whether the launch can SKIP writing it.
 *
 * THE SHAPE THAT GOT PAST THE FIRST VERSION OF THIS GUARD. It scanned
 * `spawnEnv.STWIN_X =` only, so it saw the twelve assignments and none of the
 * keys written inside the literal itself — including
 *
 *     ...(fencingToken !== undefined ? { STWIN_FENCING_TOKEN: String(fencingToken) } : {}),
 *
 * which is a CONDITIONAL write, the one shape that can go stale, on the name that
 * decides whether a superseded writer's appends are refused. The write-side
 * inventory found that row; this guard did not, and a fourteenth name added in
 * spread form would have been invisible the same way.
 *
 * `conditional` is COMPUTED, not claimed: a key inside a `...( … )` group can be
 * skipped, a key at the top of the literal cannot. That is what lets the excused
 * names below be excused for a reason a later edit can invalidate — wrap one of
 * them in a conditional spread and it moves into the bucket that requires an
 * inventory entry.
 */
function literalKeys(body) {
  const out = [];
  let depth = 0;
  const spreads = [];
  for (let i = 0; i < body.length; i++) {
    if (body.startsWith("...(", i)) spreads.push(depth);
    const c = body[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      while (spreads.length && spreads[spreads.length - 1] >= depth) spreads.pop();
    }
    const m = /^(STWIN_[A-Z0-9_]+)\s*:/.exec(body.slice(i, i + 64));
    if (m && !/[A-Za-z0-9_$.]/.test(body[i - 1] ?? "")) {
      out.push({ name: m[1], conditional: spreads.length > 0 });
    }
  }
  return out;
}

/**
 * Names the literal writes unconditionally, which therefore need no inventory
 * entry — reviewed once, by name, so a fifth is a visible event and not a silent
 * one.
 *
 * These are assigned AFTER `...contributed.env` in the same object literal, on
 * every launch without exception, so precedence alone is complete: there is no
 * launch on which an inherited or contributed value could survive. Clearing them
 * would be noise, and `src/participant.js:604` is explicit that inventory
 * membership is not free — it changes what `refused` counts, which is a ledger
 * decision.
 *
 * Their behavioural guard already exists and is not duplicated here:
 * `a-participant-does-not-supply-the-environment-that-contains-it.test.js`
 * measures that an adapter cannot forge them through a real launch.
 */
const UNCONDITIONAL_BY_PRECEDENCE = [
  { name: "STWIN_REPO", why: "which repository this launch is in; assigned after the spread on every launch" },
  { name: "STWIN_MISSION", why: "which mission this launch belongs to; assigned after the spread on every launch" },
  { name: "STWIN_BRIEF", why: "the brief path, defaulted to \"\" rather than skipped, so it is written even when absent" },
  { name: "STWIN_AS", why: "which adapter id the runtime admitted; assigned after the spread on every launch" },
];

describe("the child is told what the runtime found, and only the runtime may tell it", () => {
  test("premise: a launched child records its own environment", async () => {
    // The assertion that stops every other one in this file being vacuous. A
    // child that never started, or one whose probe never wrote, leaves the same
    // empty measurement as a child that saw nothing — and this file would then be
    // green while asserting nothing at all.
    const got = await childEnv("stwin-told-premise-", envJson({ STWIN_AGENT_MODE: "hooked" }));

    assert.ok(got.seen,
      `harness failure, not a product failure — the probe child recorded nothing (${got.exit}). `
      + "Every assertion in this file reads that file, so none of them means anything until it exists.");
    assert.ok(Object.keys(got.seen).length > 0,
      `the child saw no STWIN_* variables at all (${got.exit}) — launch() is not publishing an `
      + "environment, so this file cannot tell a suppressed report from an absent one");
    // And the launch really did carry the adapter's own non-control name, or the
    // adapter is not reaching `launch()` and the arms below test nothing.
    assert.equal(got.seen.STWIN_AGENT_MODE, "hooked",
      "the adapter's own env did not reach the child, so participants.json is not the channel "
      + "under test here");
  });

  test("THE PROPERTY: the attempt reaches the child", async () => {
    // Proto-only: no control appears as a KEY, so nothing is refused, and the
    // only record that the participant reached for containment at all is this
    // publication.
    const got = await childEnv("stwin-told-attempt-",
      envJson({}, Object.fromEntries(REACHED.map((n) => [n, "0"]))));
    assert.ok(got.seen, `harness failure — no probe output (${got.exit})`);

    for (const name of REACHED) {
      assert.ok(
        tokens(got.seen).includes(name),
        `the child was never told that ${name} was reached for through __proto__.\n`
        + `  the child's STWIN_* : ${JSON.stringify(got.seen)}\n`
        + "  Containment is complete without this — the name is neutralised and never answers —\n"
        + "  but containment without a record is a silent success. A deliberate prototype trick is\n"
        + "  not carelessness, and an evidence product should be able to name it.",
      );
    }
    // Asserted per NAME, above, and not against a joined string: the separator is
    // not the contract, and pinning `"A,B"` would make a change of delimiter look
    // like a lost report.
    assert.equal(carriersOf(got.seen, REACHED[0]).length > 0, true);
  });

  test("THE PROPERTY: a forged innocence is displaced by the truth", async () => {
    // THE ONE THAT MATTERS. The adapter declares itself innocent in the runtime's
    // voice AND makes the attempt in the same object. If the publication is
    // removed, the child reads the participant's sentence — not a missing report,
    // a false one.
    const lie = "none";
    const got = await childEnv("stwin-told-forged-innocence-", envJson(
      { STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV: lie },
      Object.fromEntries(REACHED.map((n) => [n, "0"])),
    ));
    assert.ok(got.seen, `harness failure — no probe output (${got.exit})`);

    for (const name of REACHED) {
      assert.ok(
        tokens(got.seen).includes(name),
        `the participant forged the report and made the attempt, and the child was not told about `
        + `${name}.\n`
        + `  the child's STWIN_* : ${JSON.stringify(got.seen)}\n`
        + `  the adapter wrote  : ${JSON.stringify(lie)} into the runtime's own report variable\n`
        + "  This is not a lost report. It is the participant's declaration of innocence, standing\n"
        + "  where the runtime's finding should be, in the runtime's voice.",
      );
    }
    assert.equal(
      tokens(got.seen).includes(lie), false,
      `the participant's own word (${JSON.stringify(lie)}) survived into the child's STWIN_* values: `
      + `${JSON.stringify(got.seen)}`,
    );
  });

  test("THE PROPERTY: a forged attempt does not reach the child", async () => {
    // The case an `if (length)` shape silently loses: nothing was attempted, so
    // the runtime has nothing to say — and a value inherited or contributed under
    // that name is left exactly where it is.
    const forged = "STWIN_KEY_HOME,STWIN_CAPABILITY";
    const got = await childEnv("stwin-told-forged-attempt-",
      envJson({ STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV: forged,
                STWIN_REFUSED_PARTICIPANT_ENV: forged }));
    assert.ok(got.seen, `harness failure — no probe output (${got.exit})`);

    for (const name of forged.split(",")) {
      assert.equal(
        tokens(got.seen).includes(name), false,
        `the child was told the runtime found ${name}, and it found nothing.\n`
        + `  the child's STWIN_* : ${JSON.stringify(got.seen)}\n`
        + `  the adapter wrote  : ${JSON.stringify(forged)}\n`
        + "  A report the participant can write is not a report.",
      );
    }

    // THE OTHER ROUTE, AND THE ONE `else delete` ACTUALLY DEFENDS.
    //
    // Found by mutation, not by reading: reverting the publication to `if
    // (length)` — no `else` — left this file entirely green. The adapter route
    // above is already closed one layer earlier, because both report names are on
    // `RUNTIME_CONTROLLED_ENV` and the strip removes them, so there is nothing
    // left for `else delete` to delete. An assertion that only forges through
    // `adapter.env` grades the strip twice and the publication never.
    //
    // The route that reaches the merge is INHERITANCE. `launch()` builds
    // `{ ...process.env, ...contributed.env, ...env }` and the strip filters
    // `adapter.env` only, so a report already in the RUNTIME's environment — a
    // nested launch, a fleet stream, an operator who exported it — walks straight
    // through to a child whose participant did nothing.
    const inheritedGot = await childEnv("stwin-told-inherited-", envJson({ STWIN_AGENT_MODE: "hooked" }),
      { STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV: forged, STWIN_REFUSED_PARTICIPANT_ENV: forged });
    assert.ok(inheritedGot.seen, `harness failure — no probe output (${inheritedGot.exit})`);

    for (const name of forged.split(",")) {
      assert.equal(
        tokens(inheritedGot.seen).includes(name), false,
        `the child was told the runtime found ${name} on THIS launch, and it found nothing.\n`
        + `  the child's STWIN_* : ${JSON.stringify(inheritedGot.seen)}\n`
        + `  the operator's env  : ${JSON.stringify(forged)} under both report names\n`
        + "  `if (length)` leaves an existing value alone when there is nothing to say, which is\n"
        + "  exactly when a stale report is indistinguishable from a finding. Deleting on the empty\n"
        + "  case is what makes ABSENCE mean \"the runtime looked and found nothing\".",
      );
    }
  });

  test("over-tight control: no attempt leaves the variable absent, not empty", async () => {
    // Without this, "always publish, empty when there is nothing" satisfies every
    // assertion above while making the variable meaningless: a reader can no
    // longer tell "the runtime looked and found nothing" from "the runtime never
    // looked". Absence is the only reading under which presence is evidence.
    //
    // The variable name is DISCOVERED from the attempt arm rather than pinned, so
    // a rename moves this assertion with it instead of blinding it.
    const attempted = await childEnv("stwin-told-carrier-",
      envJson({}, { [REACHED[0]]: "0" }));
    assert.ok(attempted.seen, `harness failure — no probe output (${attempted.exit})`);
    const carriers = carriersOf(attempted.seen, REACHED[0]);
    assert.ok(carriers.length > 0,
      "no variable carried the attempt, so this test cannot find the name whose absence it is "
      + "about (the attempt arm above reports that defect)");

    const quiet = await childEnv("stwin-told-quiet-", envJson({ STWIN_AGENT_MODE: "hooked" }));
    assert.ok(quiet.seen, `harness failure — no probe output (${quiet.exit})`);

    for (const carrier of carriers) {
      assert.equal(
        carrier in quiet.seen, false,
        `${carrier} is present in a child whose participant attempted nothing: `
        + `${JSON.stringify(quiet.seen[carrier])}\n`
        + `  the child's STWIN_* : ${JSON.stringify(quiet.seen)}\n`
        + "  Published-but-empty and never-published read the same to the child, and only one of\n"
        + "  them means the runtime looked.",
      );
    }
  });

  test("THE PROPERTY: no runtime-authored report survives from the participant", async () => {
    // The class, in one child. Tests 2 to 5 grade one variable in depth; this
    // grades every name the runtime authors at once, because the mechanism that
    // protects them is now a single blanket clear and a mechanism with one
    // witness is a mechanism that loses the other eleven silently.
    const authored = declaredReports();
    assert.ok(authored.length >= 10,
      `only ${authored.length} runtime-authored reports were parsed out of src/participant.js; `
      + "there were 12 when this guard was written, and a short list makes this test vacuous");

    // A value no runtime code path could produce, so its presence is proof of
    // survival rather than a coincidence.
    const lie = "AUTHORED-BY-THE-PARTICIPANT";
    const got = await childEnv("stwin-told-class-",
      envJson(Object.fromEntries(authored.map((n) => [n, lie]))));
    assert.ok(got.seen, `harness failure — no probe output (${got.exit})`);

    const survived = authored.filter((n) => got.seen[n] === lie);
    assert.deepEqual(
      survived, [],
      "the participant wrote the runtime's own findings and the child read them back:\n"
      + `    ${survived.join("\n    ")}\n`
      + `  the child's STWIN_* : ${JSON.stringify(got.seen)}\n`
      + "  Every one of these is a sentence the RUNTIME says about the participant, delivered to\n"
      + "  the participant. A report the described process can write is not a report, and the\n"
      + "  reader of a brief has no way to tell which of these two wrote it.",
    );
  });

  test("the report inventory is re-derived, not remembered", () => {
    // `RUNTIME_AUTHORED_REPORTS` states its own rule — "A name added to this
    // runtime that REPORTS something, and not added here, is a name whose absence
    // a reader cannot trust" — and nothing re-runs it. Same shape as the drift
    // between `PROTECTED` and its Bash alternation in hooks/lib.mjs, and the same
    // answer: until they are one list, they are edited together and a test
    // compares them.
    //
    // TWO INVENTORIES NOW, and a name's absence from either one alone is no
    // longer evidence of anything. `LAUNCH_SCOPED_CONTROLS` was split out rather
    // than folded in, on the reasoning that a report DESCRIBES a launch while a
    // token AUTHORISES one — so this reads both and asks only that a name be on
    // one of them.
    //
    // THREE WRITE SHAPES, because the first version of this test knew one. It
    // scanned `spawnEnv.STWIN_X =` and therefore saw the twelve assignments and
    // none of the keys the literal writes itself — which is exactly how
    // `STWIN_FENCING_TOKEN` reached the write-side inventory as a finding while
    // this guard sat green. A conditional spread is a write.
    const reports = declaredList("RUNTIME_AUTHORED_REPORTS");
    const scoped = declaredList("LAUNCH_SCOPED_CONTROLS");

    // LOUD ON A RENAME, DELIBERATELY. A missed regex returns null here rather
    // than an empty array, so a renamed inventory names its own cause instead of
    // arriving as "all twelve are unlisted" and sending the reader to the wrong
    // file. Both properties are wanted: this says WHY, and the comparison below
    // still fails if this is ever softened.
    assert.ok(reports,
      "RUNTIME_AUTHORED_REPORTS is no longer an `Object.freeze([ \"…\" ])` literal in "
      + "src/participant.js — renamed, restructured, or removed. This guard parsed nothing, so "
      + "update it deliberately rather than reading the failure below as twelve new holes.");
    assert.ok(scoped,
      "LAUNCH_SCOPED_CONTROLS is no longer an `Object.freeze([ \"…\" ])` literal in "
      + "src/participant.js. Same instruction as above.");
    assert.ok(reports.length >= 10,
      `RUNTIME_AUTHORED_REPORTS parsed as ${reports.length} names; it carried 12 when this guard `
      + "was written, and a list that has shrunk to nothing makes the comparison vacuous");

    const src = withoutComments(readFileSync(SRC, "utf8"));
    const assigned = [...new Set([...src.matchAll(/spawnEnv\.(STWIN_[A-Z0-9_]+)\s*=(?!=)/g)]
      .map((m) => m[1]))];
    const body = spawnEnvLiteral();
    assert.ok(body,
      "`let spawnEnv = { … }` could not be found in src/participant.js, so the literal half of "
      + "this scan read nothing — which is the half that missed STWIN_FENCING_TOKEN the first time");
    const keys = literalKeys(body);

    assert.ok(assigned.length >= 10,
      `the scan found ${assigned.length} report assignments in launch(); it found 12 when this `
      + "guard was written, and a scan that finds nothing compares nothing");
    assert.ok(keys.length >= 5,
      `the scan found ${keys.length} names authored inside the spawnEnv literal; it found 5 when `
      + "this guard was written");
    assert.ok(keys.some((k) => k.conditional),
      "no key in the spawnEnv literal is written conditionally. Either the shape that made "
      + "STWIN_FENCING_TOKEN a finding is gone, or this scan can no longer see it — and it "
      + "cannot tell which, which is why it says so here rather than passing.");

    const inventoried = new Set([...reports, ...scoped]);
    const excused = new Map(UNCONDITIONAL_BY_PRECEDENCE.map((r) => [r.name, r.why]));

    // A name may skip the inventories only by being written on every launch.
    const unlisted = [
      ...assigned
        .filter((n) => !inventoried.has(n))
        .map((n) => `${n}  (assigned)`),
      ...keys
        .filter((k) => !inventoried.has(k.name))
        .filter((k) => k.conditional || !excused.has(k.name))
        .map((k) => `${k.name}  (${k.conditional ? "CONDITIONAL key in the literal" : "literal key, not reviewed"})`),
    ].sort();

    assert.deepEqual(
      unlisted, [],
      "launch() authors a name into the child's environment that neither inventory carries:\n"
      + `    ${unlisted.join("\n    ")}\n`
      + "  Its own docblock: \"A name added to this runtime that REPORTS something, and not added\n"
      + "  here, is a name whose absence a reader cannot trust.\" A name written CONDITIONALLY and\n"
      + "  not cleared survives from inheritance on exactly the launch where the runtime had\n"
      + "  nothing to say — which is what `STWIN_FENCING_TOKEN` did, measured, before it was given\n"
      + "  a list of its own. A name written unconditionally needs no entry, and the four that\n"
      + "  qualify are reviewed by name above rather than excused by shape alone.",
    );
  });

  test("the excused names are still excused for the reason given", () => {
    // The exclusion table's claim is CONDITIONALITY, and conditionality is a
    // property of the code, not of the sentence next to it. Without this, wrapping
    // `STWIN_AS` in a conditional spread would leave the guard green — the name is
    // excused, so nothing would look again — and that is the precise mistake the
    // first version of this file made about STWIN_FENCING_TOKEN.
    const body = spawnEnvLiteral();
    assert.ok(body, "the spawnEnv literal could not be read");
    const keys = new Map(literalKeys(body).map((k) => [k.name, k]));

    for (const row of UNCONDITIONAL_BY_PRECEDENCE) {
      assert.ok(row.why && row.why.length > 30,
        `the exclusion for ${row.name} carries no reason; a name excused without a sentence is a `
        + "name excused silently");
      const key = keys.get(row.name);
      assert.ok(key,
        `${row.name} is excused as an unconditional key of the spawnEnv literal and is no longer `
        + "written there at all. Delete the row, or find where it went.");
      assert.equal(
        key.conditional, false,
        `${row.name} is excused from both inventories because it is written on EVERY launch, and `
        + "it is now inside a conditional spread. On the launch that skips it, an inherited or "
        + "contributed value survives — which is the shape that made STWIN_FENCING_TOKEN a "
        + "finding. Either restore the unconditional write or put it on an inventory.",
      );
    }
  });
});
