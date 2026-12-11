// THE INSTRUCTION THE RUNTIME PRINTS AND THE FIELD ITS SUCCESSOR READS.
//
// `stwin record` validated nothing but an assumption's expiry, so `{}` and
// `{"foo":1}` were hash-chained into an append-only ledger and folded into
// `s.decisions` — a claim carrying no field any reader shows, that nobody can
// ever contradict. The CLI printed `{"text":"…"}` as the way to write one while
// `brief.js` rendered `d.choice`, so a participant that obeyed the runtime's own
// instruction produced, end to end on 2026-08-30:
//
//     $ stwin record decision '{"text":"use sqlite, not postgres, …"}'   → exit 0
//     ## DECISIONS ALREADY MADE — do not relitigate
//     - seq 6: undefined
//              ↳ undefined
//
// And `stwin record toString '{"choice":"x"}'` exited 0 and appended an event
// whose `type` was `Object.prototype.toString` — which serialises to nothing, so
// the record entered the hash chain with no `type` field at all, invisible to
// every reader of the ledger forever. The mirror image of the `ADAPTERS[kind]`
// hole, in the `record` end of the same runtime, and closed the same way
// (`Object.hasOwn`, src/state.js:117).
//
// The third face of it was the handover gate: `gateQuestions` built its answer
// key from the field that was missing, `gradeGate` stringifies the key, and
// `[undefined]` became the string `"undefined"` — so `gradeGate(q, ["u","u"])`
// returned `{passed: true, vacuous: false}`. A gate any prefix of the word
// "undefined" cleared, while reporting that it had asked something real.
//
// Fixed in `976bfa5`. Ungraded until this file.
//
// ── WHY THIS ITERATES THE TABLE AND NEVER NAMES A FIELD ─────────────────────
//
// The specification for this guard was written by the agent that made the fix,
// and its closing note is the whole shape: renaming `choice` to `verdict` must
// keep every assertion below meaningful, and a grep for `"text"` does not
// survive assertion 3. So nothing here spells a field name. Every body is built
// from `recordUsage(kind)` — the string the CLI itself prints — and every head
// value is whatever `readRecord()` says the head is. The guard asks the runtime
// what it advertises and then holds it to it; it does not carry a second copy of
// the vocabulary, because a second copy is the defect.
//
// ── WHAT THIS FILE FOUND, AND WHERE IT WENT ────────────────────────────────
//
// ASSERTION 2 WAS RED WHEN IT WAS WRITTEN, on the commit that specified this
// guard. The CLI printed, as the way to write an assumption, a body it then
// refused:
//
//     $ stwin record assumption '{"claim":"…","expiresAt":"…"}'
//     ✗ expiresAt must be a timestamp Date can parse (ISO 8601), got "…"
//
// The original defect with its sign flipped. `{"text":"…"}` was an instruction
// the CLI accepted and no reader could render; this was one no CLI would accept.
// The other three kinds passed, so it was not the generator that was wrong — it
// was that one kind has a second validator (`bin/stwin.js`) that `usage` had
// never been checked against. Closed in `d5d8023`, which made the example carry a
// live timestamp; the assertion stays, because the next field with a validator
// will arrive the same way.
//
// TEST 8 ASSERTS A PRECONDITION, NOT A DEFECT, and the defect is recorded in its
// comment. `gradeGate`'s `includes(given.slice(0, 12))` is cleared by four single
// letters across three real questions while `vacuous` reports `false` — measured,
// and a genuine defect. It is also unreachable: every path into the grader hands
// it the runtime's own answer key, `answeredBy` is `"supervisor"`, and
// `src/participant.js` launches `claude -p "<brief>"` and reads no structured
// reply. `REJECTED.md` carries the real comprehension gate as REJECTED until a
// participant reply protocol exists, with the grader named as a precondition on
// moving that row.
//
// So the assertion is the precondition — no call site supplies the grader with an
// answer the participant authored — which is true today and goes red on the exact
// day the reply channel lands. A permanent red for something nobody intends to
// reach is a red people learn to step over; this fires when it matters. The
// measurement that made it worth writing is in the test, so the next reader meets
// the evidence and not just a rule.
//
// It is derived from the call graph rather than from line numbers, and that was
// not academic: the three call sites this file was handed had already become two
// by the time it was written, `bin/stwin.js:733` and `:1396` having moved behind
// one helper. The seam that will wire it is already in the tree —
// `runGate(log, participant, answerFn)` writes `answeredBy: "human"` the moment
// its third parameter is supplied, and nothing supplies it — so the guard watches
// that parameter by name rather than trusting it to stay unused.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";

import { RECORD_KINDS, recordUsage, readRecord, fold, UNREADABLE_RECORD } from "../../src/state.js";
import { compileBrief } from "../../src/brief.js";
import { gateQuestions, gradeGate } from "../../src/recover.js";
import { startedMission } from "../helpers/mission.js";

const KINDS = Object.keys(RECORD_KINDS);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const GRADED_DIRS = ["src", "bin"];

/** Missions this file started, torn down together. */
const missions = [];
after(() => { for (const m of missions) { try { m.cleanup(); } catch { /* already gone */ } } });
function mission(prefix) {
  const m = startedMission({ prefix });
  missions.push(m);
  return m;
}

/**
 * The CLI's own printed example, with every placeholder replaced by a value
 * unique to this run.
 *
 * Field-agnostic on purpose: it walks the example's own entries rather than
 * naming any of them, so the substitution survives a rename of every key in the
 * table. `readRecord` is then asked which of those values the readers treat as
 * the head — the runtime answers, this file does not guess.
 */
function filledExample(kind, tag = "SENTINEL") {
  const example = JSON.parse(recordUsage(kind));
  let i = 0;
  for (const [key, value] of Object.entries(example)) {
    if (typeof value === "string") example[key] = `${tag}-${kind}-${i++}`;
  }
  return { example, head: readRecord(kind, example).head };
}

/**
 * Does a recorded body reach a successor's brief intact?
 *
 * A NAMED FUNCTION, and not four inline assertions, because assertion 7 of the
 * specification exists: the guard has to be watched refusing. Returning the
 * reason rather than asserting is what makes it possible to feed it a
 * deliberately mis-generated example and check that it says no.
 *
 * @returns {string|null} the reason it did not, or null if it did
 */
function roundTripFailure(kind, example) {
  const spec = RECORD_KINDS[kind];
  const head = readRecord(kind, example).head;
  if (head === null) {
    return `${kind}: no reader renders anything from ${JSON.stringify(example)} — `
      + "the fold's own readRecord() returns a null head, so this body reaches a successor as "
      + "the unreadable-record placeholder";
  }
  const events = [
    { seq: 1, ts: new Date().toISOString(), type: "MissionCreated",
      payload: { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} } },
    { seq: 2, ts: new Date().toISOString(), type: spec.event, payload: example },
  ];
  const brief = compileBrief(events);
  if (!brief.includes(head)) {
    return `${kind}: the brief does not contain the value the fold calls this record's head `
      + `(${JSON.stringify(head)}). The record was accepted and the successor cannot see it.`;
  }
  if (brief.includes("undefined")) {
    return `${kind}: the brief contains the string "undefined" — on a successor's screen that is `
      + "indistinguishable from \"there was nothing to say\", which is the one thing it does not mean";
  }
  if (brief.includes(UNREADABLE_RECORD)) {
    return `${kind}: the brief shows the unreadable-record placeholder for a body the CLI itself `
      + "prints as the way to write this kind";
  }
  return null;
}

/* ── The call graph around `gradeGate`, read rather than remembered ──────────
 *
 * Small, and deliberately not a general analyser. It answers two questions and
 * says which ones it cannot: where is `gradeGate` called, and can any caller
 * substitute the answers it grades.
 */

/** Every .js/.mjs under a directory. */
function jsFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      jsFiles(p, out);
    } else if (/\.(js|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * The top-level arguments of the call whose `(` is at `open`.
 *
 * Depth-counted rather than split on commas: `gradeGate(qs, qs.map((q) => …))`
 * has two arguments and four commas, and a guard that miscounts them is reading
 * a different call than the one that runs.
 */
function callArgs(text, open) {
  let depth = 0;
  let start = open + 1;
  const args = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) { args.push(text.slice(start, i).trim()); return args; }
    } else if (c === "," && depth === 1) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return null;                       // unbalanced — the caller must notice
}

/**
 * Source with comments blanked, line structure preserved.
 *
 * MEASURED, and the reason this exists: without it the scan read
 * `src/recover.js:100-102` — three lines of DOCBLOCK recording
 * `gradeGate(q, ["u","u"])` as evidence — as three call sites handing the grader
 * foreign answers, and the guard went red for prose describing the very defect
 * it was written about. In the sibling drift guard, counting a comment is the
 * safe direction: it can only demand that MORE names be listed. Here it is the
 * unsafe one — a comment invents a violator, and a guard that cries at prose is
 * a guard people switch off.
 *
 * Quote-aware, because `"http://…"` is not the start of a comment. Characters
 * are replaced with spaces rather than removed so every reported line number
 * still points at the real line.
 */
function withoutComments(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const two = text.slice(i, i + 2);
    if (two === "//") {
      while (i < text.length && text[i] !== "\n") { out += " "; i++; }
    } else if (two === "/*") {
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

/** Every call to `name(` in `text` that is not its own declaration. */
function callsTo(text, name) {
  const out = [];
  const re = new RegExp(`(^|[^A-Za-z0-9_$.])(function\\s+)?${name}\\s*\\(`, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[2]) continue;                         // `function gradeGate(` is the declaration
    const open = text.indexOf("(", m.index + m[0].length - 1);
    out.push({ open, args: callArgs(text, open) });
  }
  return out;
}

/** The `function NAME(a, b, c)` declaration that most closely precedes `at`. */
function enclosingDeclaration(text, at) {
  const re = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/g;
  let best = null;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > at) break;
    best = { name: m[1], params: m[2].split(",").map((x) => x.trim().split(/[\s=]/)[0]).filter(Boolean) };
  }
  return best;
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/**
 * Where `gradeGate` is called, what it is handed, and whether anyone can swap it.
 *
 * WHAT IT APPROXIMATES, said plainly (rule 10). A bare identifier is resolved to
 * the nearest preceding `const`/`let` assignment in the same file, and an
 * injection seam is an identifier in that expression that is also a parameter of
 * the nearest preceding function declaration. That is not dataflow: an answers
 * expression built across two files, or through a method on a class rather than a
 * `function`, would be resolved as UNDERIVED — which is the safe direction, since
 * UNDERIVED is what this guard refuses.
 */
function gradeGateCallSites(dirs) {
  const sites = [];
  const sources = dirs.flatMap((d) => jsFiles(d))
    .map((f) => ({ file: f, text: withoutComments(readFileSync(f, "utf8")) }));

  for (const { file, text } of sources) {
    for (const call of callsTo(text, "gradeGate")) {
      // The declaration itself, and the re-export line, are not call sites.
      if (call.args === null) {
        sites.push({ where: `${relative(ROOT, file)}:${lineOf(text, call.open)}`, answers: null, resolved: null, seams: [] });
        continue;
      }
      if (call.args.length < 2) continue;          // `export function gradeGate(questions, answers)` has no call shape here
      const answers = call.args[1];
      let resolved = answers;
      if (/^[A-Za-z0-9_$]+$/.test(answers)) {
        const assign = [...text.slice(0, call.open).matchAll(
          new RegExp(`(?:const|let|var)\\s+${answers}\\s*=([^;]*);`, "g"))].pop();
        if (assign) resolved = assign[1].trim();
      }
      const decl = enclosingDeclaration(text, call.open);
      const seams = (decl?.params ?? []).filter((param) =>
        new RegExp(`(^|[^A-Za-z0-9_$])${param}([^A-Za-z0-9_$]|$)`).test(resolved));
      sites.push({
        where: `${relative(ROOT, file)}:${lineOf(text, call.open)}`,
        answers, resolved, seams, enclosing: decl?.name ?? null, sources,
      });
    }
  }
  return sites;
}

/** Callers of `fn` that actually supply the parameter at `index`. */
function seamSuppliedBy(sources, fn, index) {
  const supplied = [];
  for (const { file, text } of sources) {
    for (const call of callsTo(text, fn)) {
      if (!call.args) continue;
      if (call.args.length > index && call.args[index]) {
        supplied.push(`${relative(ROOT, file)}:${lineOf(text, call.open)}  ${fn}(… , ${call.args[index]})`);
      }
    }
  }
  return supplied;
}

describe("what the CLI tells you to write is what the successor reads", () => {
  test("premise: there is a table to iterate, and it is not empty", () => {
    // A guard that iterates an empty table is green and dead. Everything below
    // is a `for` loop over these keys, so this is the assertion that makes the
    // rest mean anything.
    assert.ok(RECORD_KINDS && typeof RECORD_KINDS === "object",
      "RECORD_KINDS is not an object; every loop below iterates nothing and passes");
    assert.ok(KINDS.length >= 4,
      `RECORD_KINDS carries ${KINDS.length} kinds; it carried 4 when this guard was written, and a `
      + "table that has shrunk to nothing is how this file goes green without asking anything");
    for (const kind of KINDS) {
      const spec = RECORD_KINDS[kind];
      assert.ok(spec && typeof spec.event === "string" && spec.event,
        `${kind} names no event type, so nothing it records can be folded`);
      assert.ok(typeof spec.head === "string" && spec.head,
        `${kind} names no head field, so no reader knows what to show for it`);
      assert.ok(spec.usage && typeof spec.usage === "object",
        `${kind} carries no usage example, so the CLI has nothing to print and this guard has `
        + "nothing to hold it to");
      assert.ok(recordUsage(kind), `recordUsage(${kind}) produced nothing`);
    }
  });

  test("THE PROPERTY: the body the CLI prints is a body the CLI accepts", () => {
    // The defect this whole fix is about, asked of the runtime's own words: a
    // participant copies the instruction it was given and runs it.
    const m = mission("stwin-record-usage-");
    const refused = [];
    for (const kind of KINDS) {
      const r = m.cli("record", kind, recordUsage(kind));
      if (r.status !== 0) {
        refused.push(`    stwin record ${kind} '${recordUsage(kind)}'\n`
          + `      exit ${r.status}: ${(r.stderr || r.stdout).trim().split("\n")[0]}`);
      }
    }
    assert.deepEqual(
      refused, [],
      "the runtime prints, as the way to write a record, a body it then refuses:\n"
      + `${refused.join("\n")}\n`
      + "  `recordUsage()` is generated from the fields the READERS read, which is what closed the\n"
      + "  `{\"text\":\"…\"}` drift — but nothing checks it against the fields the WRITER validates.\n"
      + "  A participant that obeys the instruction the runtime just printed gets exit 1, which is\n"
      + "  the same defect as `- seq 6: undefined` with its sign flipped: the two halves of one\n"
      + "  vocabulary, still not compared.",
    );
  });

  test("THE PROPERTY: every printed example reaches a successor's brief intact", () => {
    // Round-trip, not spelling: append the example, fold it, compile the brief a
    // successor is handed, and look for the value the fold itself calls the head.
    // Nothing here knows what that field is called.
    const failures = [];
    for (const kind of KINDS) {
      const { example } = filledExample(kind);
      const why = roundTripFailure(kind, example);
      if (why) failures.push(`    ${why}`);
    }
    assert.deepEqual(
      failures, [],
      "a body the CLI prints as the way to write a record does not survive to the brief:\n"
      + `${failures.join("\n")}\n`
      + "  This is the exact path a participant walked on 2026-08-30. The CLI accepted the record,\n"
      + "  the hash chain kept it, and the successor read `undefined`.",
    );
  });

  test("THE PROPERTY: the kinds the CLI accepts are exactly the table's keys", () => {
    // Driven from the CLI's own refusals, so a fifth kind added to the table and
    // not to the command — or to the command and not to the table — is red.
    //
    // The observable that separates "this kind does not exist" from "this body is
    // wrong" is the refusal itself: an unknown kind is the only one that prints
    // the list of kinds. Exit status cannot separate them — `assumption` exits 1
    // today for an entirely different reason (the test above) — so keying on the
    // status would make this assertion report that defect a second time.
    const m = mission("stwin-record-kinds-");
    const kindList = KINDS.join("|");
    const known = (kind) => {
      const r = m.cli("record", kind, recordUsage(kind) ?? '{"a":"b"}');
      return r.status === 0 || !(r.stderr + r.stdout).includes(kindList);
    };

    // `kind` is a string the participant chooses, and an object literal answers
    // to eight names nobody put in it. `stwin record toString '{"choice":"x"}'`
    // exited 0 and wrote an event with no `type` field at all.
    const inherited = ["toString", "constructor", "__proto__", "valueOf",
                       "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString"];
    for (const kind of inherited) {
      assert.ok(kind in {}, `${kind} is no longer inherited, so this input class no longer exists`);
      assert.ok(Object.hasOwn(RECORD_KINDS, kind) === false,
        `${kind} is now a real record kind — the premise of this assertion is inverted`);
    }

    const accepted = [...KINDS, ...inherited].filter(known).sort();
    assert.deepEqual(
      accepted, [...KINDS].sort(),
      "the kinds `stwin record` accepts are not the kinds the fold has a table for.\n"
      + `  table : ${JSON.stringify([...KINDS].sort())}\n`
      + `  CLI   : ${JSON.stringify(accepted)}\n`
      + "  A name only the CLI accepts is a record the fold will never read; a name only the table\n"
      + "  carries is a record nobody can write. And a name off Object.prototype is worse than\n"
      + "  either: `stwin record toString` appended an event whose `type` serialised to nothing, so\n"
      + "  it entered the hash chain invisible to every reader of the ledger.",
    );
  });

  test("THE PROPERTY: a body carrying nothing any reader reads is refused, and the ledger does not grow", () => {
    // R5 — never assert only on the side effect. "The CLI refused" and "the CLI
    // never ran" leave the same ledger, so both halves are checked: a non-zero
    // exit AND an append-only log that did not move.
    const m = mission("stwin-record-unread-");
    const unread = { zzz: 1 };
    for (const kind of KINDS) {
      assert.equal(readRecord(kind, unread).head, null,
        `the fixture is wrong for ${kind}: the fold DOES read something out of `
        + `${JSON.stringify(unread)}, so this test would be refusing a valid record`);

      const before = m.events().length;
      const r = m.cli("record", kind, JSON.stringify(unread));
      const after = m.events().length;

      assert.notEqual(r.status, 0,
        `stwin record ${kind} '${JSON.stringify(unread)}' exited 0. In a runtime whose whole claim `
        + "is evidence, a record that asserts nothing and that nobody can ever contradict is worse "
        + `than a bad help string — and this one is now in the hash chain forever.\n  ${r.stdout}`);
      assert.equal(after, before,
        `the ledger grew from ${before} to ${after} events on a record ${kind} that was refused — `
        + "the refusal is decoration if the entry lands anyway");
    }
  });

  test("THE PROPERTY: an old-shaped ledger still yields an answer key made of sentences", () => {
    // Appended directly, bypassing the CLI, because that is what an OLD ledger
    // is: written before the gate existed, and a fix that blanks it is worse
    // than the bug. Generous on the way in, strict on the way out.
    //
    // The bodies below are every shape this runtime has advertised or accepted:
    // an old alias, an empty object, and a body with only an unread key.
    const events = [
      { type: "MissionCreated", payload: { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} } },
      { type: RECORD_KINDS["decision"].event, payload: { text: "use sqlite, not postgres, for the cache" } },
      { type: RECORD_KINDS["decision"].event, payload: {} },
      { type: RECORD_KINDS["decision"].event, payload: { foo: 1 } },
      { type: RECORD_KINDS["ruled-out"].event, payload: { summary: "a second daemon" } },
      { type: RECORD_KINDS["constraint"].event, payload: { text: "vendor/**" } },
    ].map((e, i) => ({ seq: i + 1, ts: new Date().toISOString(), ...e }));

    const questions = gateQuestions(fold(events));
    assert.ok(questions.length > 0,
      "the old ledger produced no questions at all, so the assertions below grade nothing "
      + "(and `gradeGate` reports `vacuous` for exactly this case)");

    for (const q of questions) {
      for (const a of q.accept) {
        assert.equal(typeof a, "string",
          `the answer key for "${q.id}" contains ${JSON.stringify(a)} — \`gradeGate\` stringifies `
          + "the key, so a non-string becomes a word the participant can guess");
        assert.ok(a.trim().length > 0,
          `the answer key for "${q.id}" contains an empty string, which every answer contains`);
      }
    }

    const graded = gradeGate(questions, questions.map(() => "undefined"));
    assert.equal(graded.passed, false,
      "answering \"undefined\" to every question passed the handover gate. That is what a key built "
      + `from a missing field grades as: ${JSON.stringify(graded)}`);
  });

  test("rule 13 — the round-trip check is watched refusing a mis-generated example", () => {
    // A gate you have not watched refuse is not a gate, and the check above is a
    // gate. The input that would make it stop being one is a `recordUsage()` that
    // drifts back to naming a field no reader reads — which is precisely the
    // defect it exists to catch, so it is planted here rather than trusted.
    //
    // The key is chosen by asking the runtime, not by picking one: `readRecord`
    // must return a null head for it, or the plant is not mis-generated at all
    // and this test would be watching the gate accept something valid.
    const kind = KINDS[0];
    const planted = { zzz: `SENTINEL-${kind}-planted` };
    assert.equal(readRecord(kind, planted).head, null,
      "the planted example is readable after all, so this test is not planting a defect");

    const why = roundTripFailure(kind, planted);
    assert.ok(why,
      "the round-trip check accepted a body no reader renders. Every green result it has ever "
      + "produced means nothing: it is not checking, it is agreeing.");
    assert.match(why, /readRecord|renders/,
      `the check refused, but for a reason that does not name what it saw: ${why}`);

    // And the positive half, or "always refuse" would satisfy the line above.
    const { example } = filledExample(kind);
    assert.equal(roundTripFailure(kind, example), null,
      "the round-trip check refuses the CLI's own example, so it refuses everything and its "
      + "refusal of the plant proves nothing");
  });

  test("THE PRECONDITION: nothing the participant authored reaches the grader", () => {
    // WHY THIS IS THE ASSERTION AND THE DEFECT IS THE COMMENT.
    //
    // `gradeGate` grades by containment:
    //
    //     q.accept.some((a) => given && String(a).toLowerCase().includes(given.slice(0, 12)))
    //
    // It asks whether the ANSWER is a substring of the KEY, so any single
    // character appearing in every key clears every question. MEASURED on a
    // mission with three ordinary records:
    //
    //     keys  [["a second daemon process"], ["vendor/**"], ["use sqlite, not postgres"]]
    //     "e" -> passed true    "n" -> passed true    "o" -> passed true    "r" -> passed true
    //     "zzz" -> passed false
    //
    // `{passed: true, vacuous: false}` on a one-character answer — the gate
    // certifying that it asked something real and was answered. That is a real
    // defect and it is why this test exists. It is also INERT: every path into
    // `gradeGate` hands it the runtime's own answer key, `answeredBy` is
    // `"supervisor"`, and `src/participant.js` launches `claude -p "<brief>"` and
    // reads no structured reply, so no adversary-authored string can arrive.
    // `REJECTED.md` carries the real comprehension gate as REJECTED until a
    // participant reply protocol exists, with the grader named as a precondition
    // on moving that row.
    //
    // So asserting the defect would leave a permanent red for something nobody
    // intends to reach, and a permanent red is a red people step over. This
    // asserts the PRECONDITION instead: it is true today, and it goes red on the
    // day the reply channel lands — the day the substring rule stops being inert
    // and becomes a grader for text an adversary wrote.
    //
    // DERIVED FROM THE CALL GRAPH, not from a list of line numbers: when this was
    // written the three call sites named in the handover had already become two,
    // `bin/stwin.js:733` and `:1396` having been refactored behind one helper. A
    // guard that spelled them would already have been describing a tree that no
    // longer exists.
    const sites = gradeGateCallSites(GRADED_DIRS.map((d) => join(ROOT, d)));

    // Premise. A scanner that finds nothing asserts nothing, and would be green
    // the day someone renames the function it is looking for.
    assert.ok(sites.length >= 2,
      `the scan found ${sites.length} calls to gradeGate; it found 2 when this guard was written. `
      + "A guard that cannot find the function it is about is green for the wrong reason.");
    for (const site of sites) {
      assert.ok(site.answers !== null,
        `the arguments at ${site.where} could not be parsed, so this guard cannot say what that `
        + "call site grades");
    }

    // 1. The answers must come from the key the runtime itself built.
    const foreign = sites.filter((site) => !/\baccept\b/.test(site.resolved ?? ""));
    assert.deepEqual(
      foreign.map((f) => `${f.where}  gradeGate(…, ${f.answers})`), [],
      "a call site hands `gradeGate` answers that do not come from the questions' own accept list.\n"
      + "  That is the day the containment rule above stops being inert: `includes(given.slice(0, 12))`\n"
      + "  is not a grader for text an adversary wrote, and four single letters clear three real\n"
      + "  questions while `vacuous` reports false. Whoever wired this must replace the grader in the\n"
      + "  same change — REJECTED.md carries that as a precondition, not as a follow-up.",
    );

    // 2. And nobody may substitute them. `runGate(log, participant, answerFn)`
    //    already takes an injection seam — `answeredBy` becomes `"human"` the
    //    moment it is supplied — and it is unwired today. This is the mechanism
    //    the reply channel will arrive through, so it is watched by name rather
    //    than trusted to stay unused.
    const wired = [];
    for (const site of sites) {
      for (const seam of site.seams) {
        const decl = site.enclosing;
        const params = site.sources
          .map(({ text }) => text.match(new RegExp(`function\\s+${decl}\\s*\\(([^)]*)\\)`)))
          .find(Boolean);
        if (!params) continue;
        const index = params[1].split(",").map((x) => x.trim().split(/[\s=]/)[0]).indexOf(seam);
        if (index < 0) continue;
        wired.push(...seamSuppliedBy(site.sources, decl, index).map(
          (w) => `${w}\n      reached by ${site.where}, whose answers are \`${site.resolved}\``));
      }
    }
    assert.deepEqual(
      wired, [],
      "a caller supplies the parameter that substitutes the answers `gradeGate` grades:\n"
      + `    ${wired.join("\n    ")}\n`
      + "  The seam exists on purpose and has been unwired since it was written. Wiring it is what\n"
      + "  turns the substring rule from inert into load-bearing, and the grader has to be replaced\n"
      + "  in the same change.",
    );
  });

  test("rule 13 — the precondition guard is watched catching a violator it has never seen", () => {
    // A precondition guard that cannot see a new violator is worse than the red
    // test it replaced, because it is green. Both shapes of violation are planted
    // in a directory this test writes, and the SAME scanner is pointed at it:
    //
    //   a fourth call site   gradeGate(qs, JSON.parse(reply).answers)
    //   the seam wired       runGate(log, who, (q) => reply[q.id])
    //
    // Neither exists in this repository, which is the point — the assertion above
    // is green today, and green has to be earned.
    const dir = scratch("stwin-gradegate-selftest-");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "planted-foreign.js"), [
      "function planted(log, reply) {",
      "  const qs = gateQuestions(fold(log.read()));",
      "  const graded = gradeGate(qs, JSON.parse(reply).answers);",
      "  return graded;",
      "}",
    ].join("\n"));

    const found = gradeGateCallSites([join(dir, "src")]);
    assert.equal(found.length, 1, `the scanner did not find the planted call site: ${JSON.stringify(found)}`);
    assert.ok(!/\baccept\b/.test(found[0].resolved ?? ""),
      "the scanner read a call that grades `JSON.parse(reply).answers` as deriving from the answer "
      + "key. Every green result the assertion above has ever produced means nothing: it is not "
      + `checking, it is agreeing. (read: ${JSON.stringify(found[0])})`);

    // The seam half: the same helper shape this repository actually has, with a
    // caller that supplies the substitution.
    mkdirSync(join(dir, "seam"), { recursive: true });
    writeFileSync(join(dir, "seam", "planted-seam.js"), [
      "function runGate(log, participant, answerFn) {",
      "  const qs = gateQuestions(fold(log.read()));",
      "  const answers = qs.map((q, i) => (answerFn ? answerFn(q, i) : q.accept[0]));",
      "  return gradeGate(qs, answers);",
      "}",
      "function caller(log, who, reply) {",
      "  return runGate(log, who, (q) => reply[q.id]);",
      "}",
    ].join("\n"));

    const seamSites = gradeGateCallSites([join(dir, "seam")]);
    assert.equal(seamSites.length, 1, "the scanner lost the seam fixture's call site");
    assert.ok(/\baccept\b/.test(seamSites[0].resolved ?? ""),
      "the seam fixture must LOOK derived from the key — that is what makes it the hard case, and "
      + "what assertion 1 alone would wave through");
    assert.deepEqual(seamSites[0].seams, ["answerFn"],
      `the scanner did not see the injection seam: ${JSON.stringify(seamSites[0])}`);
    assert.ok(
      seamSuppliedBy(seamSites[0].sources, "runGate", 2).length > 0,
      "the scanner cannot tell that a caller supplied the substitution parameter, so the second "
      + "half of the precondition is decoration: a reply channel could be wired through this exact "
      + "seam and the guard would stay green.",
    );

    // And the negative half, or "flag everything" satisfies both lines above.
    assert.equal(seamSuppliedBy(seamSites[0].sources, "runGate", 9).length, 0,
      "the scanner reports a parameter nobody passes as supplied, so it would refuse every tree "
      + "including this one");
  });
});
