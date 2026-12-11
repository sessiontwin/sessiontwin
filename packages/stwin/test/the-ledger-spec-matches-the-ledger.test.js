// The ledger spec matches the ledger.
//
// docs/spec/ledger/EFFECT-LEDGER-v0.md describes the on-disk ledger, and
// tools/spec/validate-ledger.mjs implements that description WITHOUT the
// runtime's code. This file holds the two to each other, at three layers:
//
//   1. a ledger the demo just produced — real processes, a real kill -9, a
//      keyed head minted in a scratch HOME — is VALID, and the validator's head
//      and record count equal the reference reader's (`Log.verifyChain()`);
//   2. a copy with one byte changed is INVALID — once through the CLI, as the
//      plan states it, and then for every byte of three whole records and a
//      sample of every other record, in-process;
//   3. the validator imports only `node:` built-ins. A second reader that
//      borrowed the first one's hashing could never disagree with it, which is
//      the only thing a second reader is for.
//
// The distinguishing observable for (2) is the verdict on the SAME bytes with
// and without the change: the unchanged copy must be VALID in the same test, or
// "INVALID" could be a validator that rejects everything.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { Log, hashEvent } from "../src/log.js";
import { validateLedger } from "../tools/spec/validate-ledger.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VALIDATOR = join(ROOT, "tools", "spec", "validate-ledger.mjs");
const SPEC = join(ROOT, "docs", "spec", "ledger", "EFFECT-LEDGER-v0.md");

function validate(args) {
  return ran(process.execPath, [VALIDATOR, ...args], { encoding: "utf8" }, "validate-ledger.mjs");
}

let base, stwinDir, keyFile, events, head, key;

before(() => {
  base = mkdtempSync(join(tmpdir(), "stwin-ledger-spec-"));
  const home = join(base, "home");
  mkdirSync(home, { recursive: true });
  // A scratch HOME, so the ledger key the demo mints is ours to read and is
  // never written into the operator's ~/.stwin. No env key and no unkeyed
  // opt-out: the demo must take the production path and sign its head.
  const env = scrubbedStwinEnv({
    HOME: home,
    STWIN_KEY_HOME: join(base, "keys"),
    STWIN_REPO: join(base, "repo"),
    DEMO_LOG: join(base, "demo.log"),
    FAST: "1",
    STWIN_STEP_MS: "60",
  });
  delete env.STWIN_LEDGER_HMAC_KEY;
  delete env.STWIN_ALLOW_UNKEYED_LEDGER;
  const r = must("bash", [join(ROOT, "demo", "run.sh")], { cwd: ROOT, env, timeout: 240000 },
    { what: "bash demo/run.sh" });
  // The demo exits 0 on paths that never reach the end; insist it did.
  assert.match(r.stdout, /chain intact · keyed head auth/,
    "harness failure — the demo did not reach its final chain check:\n" + r.stdout.slice(-1200));

  stwinDir = join(base, "repo", ".stwin");
  keyFile = join(home, ".stwin", "keys", "ledger-hmac");
  assert.ok(existsSync(keyFile), `harness failure — the demo minted no ledger key at ${keyFile}`);
  events = readFileSync(join(stwinDir, "events.jsonl"));
  head = readFileSync(join(stwinDir, "head.json"));
  key = readFileSync(keyFile, "utf8").trim();
  assert.ok(events.length > 0, "harness failure — the demo left an empty ledger");
});

after(() => { if (base) rmSync(base, { recursive: true, force: true }); });

describe("the ledger spec matches the ledger", () => {
  test("the spec exists and names the validator that implements it", () => {
    const spec = readFileSync(SPEC, "utf8");
    assert.match(spec.split("\n").slice(0, 6).join("\n"), /PRIVATE DRAFT/,
      "the status banner belongs in the first lines, where a reader looks first");
    assert.match(spec, /tools\/spec\/validate-ledger\.mjs/);
  });

  test("the validator accepts a ledger the demo just produced, and agrees with the reference reader", () => {
    const r = validate([stwinDir, "--hmac-key-file", keyFile]);
    assert.equal(r.status, 0, `expected VALID, got exit ${r.status}:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^VALID {2}\d+ records .* head authenticated \(HMAC-SHA256\)/);

    const j = validate([stwinDir, "--hmac-key-file", keyFile, "--json"]);
    assert.equal(j.status, 0);
    const mine = JSON.parse(j.stdout);
    const lines = events.toString("utf8").split("\n").filter(Boolean).length;
    assert.equal(mine.records, lines, "the validator walked every line");
    assert.equal(mine.headAuthenticated, true);

    const ref = new Log(stwinDir, { hmacKey: key }).verifyChain();
    assert.equal(ref.ok, true, `harness: the reference reader rejects the demo ledger: ${ref.reason}`);
    assert.equal(mine.head, ref.head, "two implementations of the hash disagree on the chain head");
    assert.equal(mine.records, ref.events);
  });

  test("it rejects a copy with one byte changed — and accepts the same copy unchanged", () => {
    const dir = mkdtempSync(join(base, "copy-"));
    cpSync(join(stwinDir, "events.jsonl"), join(dir, "events.jsonl"));
    cpSync(join(stwinDir, "head.json"), join(dir, "head.json"));

    const control = validate([dir, "--hmac-key-file", keyFile]);
    assert.equal(control.status, 0, `the unchanged copy must be VALID first:\n${control.stdout}${control.stderr}`);

    // One byte inside the payload of the middle record: the `type` member's
    // value is chained but no lookup ever reads it back, so this is the edit a
    // careless or motivated reader is likeliest to make and least likely to see.
    const bytes = Buffer.from(events);
    const lines = bytes.toString("utf8").split("\n").filter(Boolean);
    const mid = Math.floor(lines.length / 2);
    let at = 0;
    for (let i = 0; i < mid; i++) at += Buffer.byteLength(lines[i], "utf8") + 1;
    const off = at + Buffer.from(lines[mid]).indexOf('"type":"') + '"type":"'.length;
    bytes[off] = bytes[off] ^ 0x01;
    writeFileSync(join(dir, "events.jsonl"), bytes);

    const r = validate([dir, "--hmac-key-file", keyFile]);
    assert.equal(r.status, 1, `one changed byte must be INVALID (exit 1):\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, new RegExp(`^INVALID {2}hash-mismatch at record ${mid + 1} `));

    // And without the key: the chain alone still catches it.
    const unkeyed = validate([dir]);
    assert.equal(unkeyed.status, 1);
  });

  test("every one-byte change to a record is refused (three whole records, a sample of the rest)", () => {
    const text = events.toString("utf8");
    const lines = text.split("\n").filter(Boolean);
    const starts = [];
    let at = 0;
    for (const l of lines) { starts.push(at); at += Buffer.byteLength(l, "utf8") + 1; }
    const ends = starts.map((s, i) => s + Buffer.byteLength(lines[i], "utf8") + 1); // incl. the LF

    const positions = new Set();
    for (const i of [0, 1, lines.length - 1]) for (let p = starts[i]; p < ends[i]; p++) positions.add(p);
    for (let i = 2; i < lines.length - 1; i++) {
      const len = ends[i] - starts[i];
      for (let k = 0; k < 12; k++) positions.add(starts[i] + Math.floor((len - 1) * k / 11));
    }

    const survivors = [];
    let tried = 0;
    for (const p of positions) {
      for (const flip of [0x01, 0x20]) {
        const b = Buffer.from(events);
        b[p] = b[p] ^ flip;
        tried++;
        const v = validateLedger(b, { head, hmacKey: key });
        if (v.verdict !== "INVALID") {
          survivors.push(`offset ${p} ^0x${flip.toString(16)}: ${JSON.stringify(String.fromCharCode(events[p]))} → ${v.verdict}`);
        }
      }
    }
    assert.ok(tried > 1000, `harness: only ${tried} edits were tried`);
    assert.deepEqual(survivors, [], `one-byte edits the validator accepted:\n${survivors.slice(0, 20).join("\n")}`);
    // The control: the bytes themselves, unedited, are VALID under the same call.
    assert.equal(validateLedger(events, { head, hmacKey: key }).verdict, "VALID");
  });

  test("a re-chained forgery passes the chain and fails the head — in both implementations", () => {
    // The attacker the threat model names: can rewrite events.jsonl and every
    // hash after the edit, cannot sign. Edit one payload, re-chain, rewrite the
    // head's seq/hash, keep the old head_hmac.
    const lines = events.toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const k = Math.floor(lines.length / 2);
    lines[k].type = lines[k].type + "X";
    let prev = lines[k - 1].hash;
    for (let i = k; i < lines.length; i++) {
      const { prev: _p, hash: _h, ...core } = lines[i];
      lines[i] = { ...core, prev, hash: hashEvent(prev, core) };
      prev = lines[i].hash;
    }
    const forged = Buffer.from(lines.map((e) => JSON.stringify(e)).join("\n") + "\n");
    const oldHead = JSON.parse(head.toString("utf8"));
    const forgedHead = Buffer.from(JSON.stringify({ ...oldHead, hash: prev }));

    const keyed = validateLedger(forged, { head: forgedHead, hmacKey: key });
    assert.equal(keyed.code, "head-auth-mismatch");

    const unkeyed = validateLedger(forged, { head: forgedHead });
    assert.equal(unkeyed.verdict, "VALID", "without a key, a re-chained forgery IS a valid chain — the spec says so");
    assert.equal(unkeyed.headAuthenticated, false);

    const stripped = { ...oldHead, hash: prev };
    delete stripped.head_hmac;
    assert.equal(validateLedger(forged, { head: Buffer.from(JSON.stringify(stripped)), hmacKey: key }).code,
      "head-auth-missing", "stripping the MAC must not read as an unsigned-but-fine head");

    const dir = mkdtempSync(join(base, "forged-"));
    writeFileSync(join(dir, "events.jsonl"), forged);
    writeFileSync(join(dir, "head.json"), forgedHead);
    const ref = new Log(dir, { hmacKey: key }).verifyChain();
    assert.equal(ref.ok, false, "the reference reader accepted the forgery the validator refused");
    assert.equal(ref.reason, "head auth mismatch");
  });

  test("a head from a newer format is UNSUPPORTED (exit 3), never INVALID", () => {
    const dir = mkdtempSync(join(base, "newer-"));
    cpSync(join(stwinDir, "events.jsonl"), join(dir, "events.jsonl"));
    writeFileSync(join(dir, "head.json"), JSON.stringify({ ...JSON.parse(head.toString("utf8")), format: 2 }));
    const r = validate([dir, "--hmac-key-file", keyFile]);
    assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^UNSUPPORTED/);
    assert.doesNotMatch(r.stdout, /INVALID|mismatch/);
    assert.match(r.stdout, /not tampering/, "the verdict must say what it is NOT, not merely avoid the word");
  });

  test("values whose canonical form is easy to get wrong hash the same in both implementations", () => {
    const dir = mkdtempSync(join(base, "hard-"));
    const log = new Log(dir, { hmacKey: null });
    // UTF-16 vs code-point key order differs for these two keys: U+1F600 is
    // D83D DE00 in UTF-16, which sorts BEFORE U+FF61, though its code point is
    // larger. A reader that sorts by code point computes a different hash.
    log.append("Probe", { "｡": 1, "\u{1F600}": 2, b: 3, "10": 4, "9": 5, a: { z: [1, null, "x"], y: true } });
    log.append("Probe", { ctl: "a\u001fb\n\t\"\\", lone: "\ud800", big: 1e21, tiny: 5e-324, neg: -0, frac: 0.1,
      when: new Date(0), dropped: undefined, arr: [undefined, 2] }, "claude-code");
    log.append("Probe", { nested: [[[]], {}, ""], max: Number.MAX_SAFE_INTEGER + 2 }, "human");
    const bytes = readFileSync(join(dir, "events.jsonl"));
    const mine = validateLedger(bytes);
    assert.equal(mine.verdict, "VALID", `${mine.code}: ${mine.detail}`);
    const ref = new Log(dir, { hmacKey: null }).verifyChain();
    assert.equal(ref.ok, true);
    assert.equal(mine.head, ref.head);

    // The hash commits to the parsed VALUE. These one-byte edits change bytes
    // and not values, so no hash can see them; the normal-form rule (spec §4.2)
    // is what refuses them.
    for (const [from, to] of [["\\u001f", "\\u001F"], ["1e+21", "1E+21"]]) {
      const text = bytes.toString("utf8");
      assert.ok(text.includes(from), `harness: the ledger does not contain ${from}`);
      assert.equal(validateLedger(Buffer.from(text.replace(from, to))).code, "not-normal-form", `${from} → ${to}`);
    }
  });
});

// ── The validator shares no code with the runtime ─────────────────────────

/**
 * Every module specifier in `source`, and every construct that loads a module
 * the scan cannot name. Anything that is not a `node:` built-in is foreign.
 * Fail-closed: a non-literal `import()`/`require()` or a `createRequire` is
 * reported, because the scan cannot prove where it points.
 */
function foreignImports(source, file) {
  const found = [];
  const literal = /^\s*(["'])([^"'`]+)\1\s*$/;
  const re = /\bfrom\s*(["'])([^"']+)\1|\bimport\s*(["'])([^"']+)\3|\bimport\s*\(([^)]*)\)|\brequire\s*\(([^)]*)\)|\bcreateRequire\b/g;
  for (const m of source.matchAll(re)) {
    let spec = m[2] ?? m[4];
    if (spec === undefined) {
      const arg = m[5] ?? m[6];
      if (arg === undefined) { found.push("createRequire (loads modules the scan cannot see)"); continue; }
      const lit = arg.match(literal);
      if (!lit) { found.push(`a computed module specifier: ${m[0]}`); continue; }
      spec = lit[2];
    }
    if (spec.startsWith("node:")) continue;
    if (spec.startsWith(".") || spec.startsWith("/")) {
      const target = resolve(dirname(file), spec);
      const rel = target.startsWith(ROOT + "/") ? target.slice(ROOT.length + 1) : target;
      const where = /^(src|hooks)\//.test(rel) ? ` — under ${rel.split("/")[0]}/, the runtime itself` : "";
      found.push(`${spec} → ${rel}${where}`);
    } else {
      found.push(`${spec} (a package, not a node: built-in)`);
    }
  }
  return found;
}

describe("the validator is a second implementation, not a re-export", () => {
  test("the scan refuses the imports it exists to catch (planted, so the scan is seen to fire)", () => {
    const f = join(ROOT, "tools", "spec", "planted.mjs");
    const planted = [
      ['import { hashEvent } from "../../src/log.js";', /under src\//],
      ["import { PROTECTED } from '../../hooks/lib.mjs';", /under hooks\//],
      ['export { canonical } from "../../src/log.js";', /under src\//],
      ['const m = await import("../../src/log.js");', /under src\//],
      ['const p = "../../src/log.js"; const m = await import(p);', /computed module specifier/],
      ['import { createRequire } from "node:module"; const r = createRequire(import.meta.url);', /createRequire/],
      ['import x from "some-package";', /a package/],
    ];
    for (const [src, why] of planted) {
      const hits = foreignImports(src, f);
      assert.ok(hits.some((h) => why.test(h)), `the scan missed: ${src}\n  got: ${JSON.stringify(hits)}`);
    }
    assert.deepEqual(foreignImports('import { createHash } from "node:crypto";\nimport "node:fs";', f), []);
  });

  test("tools/spec/validate-ledger.mjs imports nothing under src/ or hooks/ — nothing but node: built-ins", () => {
    const source = readFileSync(VALIDATOR, "utf8");
    assert.match(source, /from "node:crypto"/, "harness: the scan read the wrong file");
    assert.deepEqual(foreignImports(source, VALIDATOR), [],
      "the validator must be implementable from the spec alone; it may not borrow the runtime's code");
  });

  test("the validator starts in a process that cannot reach the runtime", () => {
    // Belt and braces for the scan: run it from a directory holding nothing but
    // the validator. A hidden dependency on the tree fails here at load time.
    const dir = mkdtempSync(join(base, "alone-"));
    cpSync(VALIDATOR, join(dir, "validate-ledger.mjs"));
    cpSync(join(stwinDir, "events.jsonl"), join(dir, "events.jsonl"));
    const r = spawnSync(process.execPath, [join(dir, "validate-ledger.mjs"), join(dir, "events.jsonl")],
      { cwd: dir, encoding: "utf8" });
    assert.equal(r.error, undefined, `harness: ${r.error?.message}`);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^VALID .*head NOT authenticated/);
  });
});
