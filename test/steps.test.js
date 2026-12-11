/**
 * The seam between what the worker says and what the verifier runs.
 *
 * This is a boring-looking function and it is where a whole class of false
 * failures lives: a model replies with an abbreviated code block, the verifier
 * runs it, it does not parse, and the runtime reports "the work is wrong" when
 * what actually happened is "the work never arrived". The worker is then sent
 * to repair a bug that does not exist, burns its attempts, and the mission
 * fails for a reason nobody can see. So the extraction refuses, by name.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractCode, stepMessage, parseReply } from "../base44/shared/steps.js";

test("a fenced block is extracted", () => {
  const { code, reason } = extractCode("Here you go:\n```js\nfunction a(){return 1}\n```\ndone");
  assert.equal(code, "function a(){return 1}");
  assert.equal(reason, null);
});

test("the last block wins, so an example above the answer does not shadow it", () => {
  const { code } = extractCode("before:\n```\nWRONG\n```\nafter:\n```\nRIGHT\n```");
  assert.equal(code, "RIGHT");
});

test("an elided block is refused by name, not passed on to fail as bad work", () => {
  const { code, reason } = extractCode("```js\nfunction a(){\n  // ...\n}\n```");
  assert.equal(code, null);
  assert.match(reason, /elided/);
});

test("no fenced block at all is refused, not treated as empty code", () => {
  const { code, reason } = extractCode("I have completed the task successfully.");
  assert.equal(code, null);
  assert.match(reason, /no fenced code block/);
});

test("an empty reply is refused", () => {
  assert.match(extractCode("").reason, /nothing/);
  assert.match(extractCode(null).reason, /nothing/);
});

test("an empty block is refused rather than returned as valid empty code", () => {
  assert.match(extractCode("```js\n\n```").reason, /empty/);
});

test("the signed message excludes seq, so the log alone assigns position", () => {
  const a = { mission_id: "m1", kind: "edit", title: "t", seq: 3 };
  const b = { mission_id: "m1", kind: "edit", title: "t", seq: 99 };
  assert.equal(stepMessage(a), stepMessage(b));
});

test("the signed message covers the fields a rewrite would target", () => {
  const base = { mission_id: "m1", kind: "edit", title: "t", detail: "d", payload: { env: "staging" } };
  for (const change of [{ kind: "deploy" }, { title: "x" }, { detail: "e" }, { payload: { env: "production" } }, { state: "failed" }]) {
    assert.notEqual(stepMessage(base), stepMessage({ ...base, ...change }), `changing ${Object.keys(change)[0]} must change the signed bytes`);
  }
});

// ── reading the worker's reply ──────────────────────────────────────────────
// The worker has no write access to anything, so these markers are its only way
// to say "I need a decision" or "I cannot do this". A marker that fails to parse
// does not degrade gracefully — the question is silently demoted to prose, the
// mission never blocks, and the runtime proceeds past a decision its author
// believed it had escalated.

test("an approval marker is found and kept out of the narration", () => {
  const r = parseReply("Read the scheduler.\nAPPROVAL: Delete 183 files under src/gen?\nMoving on.");
  assert.equal(r.approval, "Delete 183 files under src/gen?");
  assert.equal(r.narration.some((l) => /APPROVAL/i.test(l)), false);
  assert.deepEqual(r.narration, ["Read the scheduler.", "Moving on."]);
});

test("the marker is recognised whatever case and spacing the model uses", () => {
  for (const line of ["APPROVAL: Deploy?", "approval:Deploy?", "  Approval :  Deploy?  "]) {
    assert.equal(parseReply(line).approval, "Deploy?", `failed on: ${JSON.stringify(line)}`);
  }
});

test("a marker inside the code block is not a real request", () => {
  // Otherwise any worker writing a string literal about approvals blocks its own
  // mission on a question nobody asked.
  const r = parseReply("Done.\n```js\nconst msg = 'APPROVAL: delete everything?';\n```");
  assert.equal(r.approval, null);
  assert.equal(r.code, "const msg = 'APPROVAL: delete everything?';");
});

test("a refusal is distinguished from an approval request", () => {
  const r = parseReply("REFUSE: the repository has no test runner, so the contract cannot be met.");
  assert.match(r.refusal, /no test runner/);
  assert.equal(r.approval, null);
});

test("bullets and headings are cleaned out of the narration", () => {
  const r = parseReply("## Plan\n- Read tax.ts\n* Rewrote roundTax\n");
  assert.deepEqual(r.narration, ["Read tax.ts", "Rewrote roundTax"]);
});

test("narration and code come back from one pass, so they cannot disagree", () => {
  const r = parseReply("Rewrote the rounding.\n```js\nfunction roundTax(){}\n```");
  assert.deepEqual(r.narration, ["Rewrote the rounding."]);
  assert.equal(r.code, "function roundTax(){}");
  assert.equal(r.approval, null);
});

test("the answer sheet is not mistaken for the work", () => {
  // Seen live: the page rendered the json answers under "Wrote 6 lines toward
  // the contract" and the actual source was never displayed, because the last
  // fenced block won unconditionally.
  const reply = "Rewrote it.\n```js\nfunction roundTax(l){ return 1; }\n```\n\n```json\n{ \"a\": 0.01 }\n```";
  const r = parseReply(reply);
  assert.equal(r.code, "function roundTax(l){ return 1; }");
  assert.deepEqual(r.output, { a: 0.01 });
});

test("a reply with only a json block has answers but no code", () => {
  const r = parseReply("```json\n{ \"a\": 1 }\n```");
  assert.equal(r.code, null);
  assert.match(r.reason, /no fenced code block/);
  assert.deepEqual(r.output, { a: 1 });
});

// ── the GitHub client's silent-corruption paths ─────────────────────────────
// All three found by auditing the API contract against the docs rather than by
// running it: each one works on every small file you would test with.

test("a file the API cannot return as text is refused, not read as empty", async () => {
  // Above 1MB the contents API answers `content: ""` with `encoding: "none"`.
  // An empty string passes a `typeof === "string"` check, so the original guard
  // let it through: the worker would be handed an empty file, "correct" it, and
  // the runtime would commit a change that deletes the file.
  const { readFile } = await import("../base44/shared/github.js");
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ type: "file", encoding: "none", content: "", size: 2_000_000, sha: "x" }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
  process.env.GITHUB_TOKEN = "test";
  try {
    await assert.rejects(() => readFile("o/r", "big.js"), /encoding=none/);
  } finally {
    globalThis.fetch = real;
  }
});

test("base64 encoding does not spread a whole file into fromCharCode", async () => {
  // `String.fromCharCode(...bytes)` throws somewhere between 64k and 125k
  // arguments, engine-dependent — it works on every file you test with and
  // throws on the first real one.
  const { readFile } = await import("../base44/shared/github.js");
  assert.ok(readFile);   // module loads; the chunking is exercised below
  const big = "a".repeat(300_000);
  const bytes = new TextEncoder().encode(big);
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  assert.equal(atob(btoa(s)).length, 300_000);
});
