#!/usr/bin/env node
// validate-ledger.mjs — an independent reader for EFFECT-LEDGER v0.
//
// The specification is docs/spec/ledger/EFFECT-LEDGER-v0.md. This file is the
// second implementation of it, written from the document and NOT from the
// runtime's own module: it imports nothing but Node built-ins, and
// test/the-ledger-spec-matches-the-ledger.test.js fails the moment it imports
// anything else. The value of a second reader is that it can disagree with the
// first. One that borrowed the first one's hashing could not.
//
// Usage
//   node tools/spec/validate-ledger.mjs <events.jsonl | .stwin dir>
//        [--head <head.json>] [--hmac-key-file <file>] [--json]
//
// Exit codes — each one names a different state of knowledge:
//   0  VALID        every check in the spec ran and held
//   1  INVALID      a check ran and failed; the first failure is named
//   2  UNKNOWN      the validator could not run (bad arguments, unreadable file)
//   3  UNSUPPORTED  the head marks a format newer than this spec; NOT judged,
//                   because a newer format failing an older hash rule is a
//                   version difference, not evidence of tampering
//
// What a VALID verdict proves, at its true size: without a key, that the bytes
// follow the chain algorithm — anyone with this file can mint such a chain. With
// the key, also that the head was signed by a holder of that key. Neither proves
// a run happened. See "What verification proves" in the spec.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The version of the on-disk format this spec describes. */
export const SPEC_FORMAT = 1;

/** The `prev` of the first record: 64 ASCII zeros. */
export const GENESIS_PREV = "0".repeat(64);

const HEX64 = /^[0-9a-f]{64}$/;
// The reference writer stamps `new Date().toISOString()`: always UTC, always
// "Z", always three fractional digits. Years outside 0000-9999 use the
// expanded six-digit form with a sign.
const TS = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REQUIRED = ["seq", "ts", "actor", "type", "prev", "hash"];
const ALLOWED = new Set([...REQUIRED, "payload"]);

/** Compare two strings by UTF-16 code units — the order the spec requires. */
function byCodeUnits(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a.charCodeAt(i) - b.charCodeAt(i);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

/**
 * The canonical form of a parsed JSON value (spec §5). Input is what JSON.parse
 * returns — null, boolean, finite number, string, array, plain object — so the
 * in-memory oddities a writer must handle (undefined, toJSON, holes) cannot
 * occur here and are deliberately not handled: a value that is not one of the
 * six JSON types is a bug in the caller, and throws.
 * @param {unknown} v
 * @returns {string}
 */
export function canonicalForm(v) {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean": return v ? "true" : "false";
    case "number":
      if (!Number.isFinite(v)) throw new TypeError("a parsed JSON number is always finite");
      return JSON.stringify(v);
    case "string": return JSON.stringify(v);
    case "object": {
      if (Array.isArray(v)) return "[" + v.map(canonicalForm).join(",") + "]";
      const keys = Object.keys(v).sort(byCodeUnits);
      return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalForm(v[k])).join(",") + "}";
    }
    default:
      throw new TypeError(`not a JSON value: ${typeof v}`);
  }
}

/**
 * The record hash (spec §5): lowercase hex SHA-256 over the UTF-8 bytes of
 * `prev` followed by the canonical form of every member except `prev` and `hash`.
 * @param {string} prev
 * @param {Record<string, unknown>} record
 */
export function recordHash(prev, record) {
  const core = {};
  for (const k of Object.keys(record)) if (k !== "prev" && k !== "hash") core[k] = record[k];
  return createHash("sha256").update(Buffer.from(prev + canonicalForm(core), "utf8")).digest("hex");
}

/** The string the head HMAC is computed over (spec §7). */
export function headMessage(seq, hash, fencingToken) {
  return `stwin-head-v1:${seq}:${hash}:${fencingToken}`;
}

function fail(code, detail, at = null) {
  return { ok: false, verdict: "INVALID", code, detail, record: at };
}

/**
 * Validate a ledger.
 *
 * @param {Buffer|Uint8Array} bytes            the contents of events.jsonl
 * @param {{ head?: Buffer|Uint8Array|null, hmacKey?: string|null }} [opts]
 *        head     the contents of head.json, or null when there is none
 *        hmacKey  key material; when given, the head is authenticated (§7)
 * @returns {{ ok: boolean, verdict: "VALID"|"INVALID"|"UNSUPPORTED", code?: string,
 *             detail?: string, record?: number|null, records?: number,
 *             head?: string, fencingToken?: number, headAuthenticated?: boolean,
 *             format?: number }}
 */
export function validateLedger(bytes, { head = null, hmacKey = null } = {}) {
  // §8 — the format marker is read BEFORE the chain is walked. A ledger from a
  // newer format would fail the hash rule of this one, and reporting that as
  // tampering would be a false accusation.
  let headDoc = null;
  let headUnparseable = false;
  if (head != null) {
    try {
      headDoc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(head));
      if (headDoc === null || typeof headDoc !== "object" || Array.isArray(headDoc)) {
        headDoc = null; headUnparseable = true;
      }
    } catch { headUnparseable = true; }
  }
  const marked = headDoc ? headDoc.format : undefined;
  const format = Number.isInteger(marked) && marked > 0 ? marked : SPEC_FORMAT;
  if (format > SPEC_FORMAT) {
    return {
      ok: false, verdict: "UNSUPPORTED", code: "format-newer-than-spec", format,
      detail: `head.json marks format ${format}; this spec describes format ${SPEC_FORMAT}. ` +
        `Not judged — a version difference is not tampering.`,
      record: null,
    };
  }

  // §3 — UTF-8, strictly. A replacement character silently substituted for a
  // bad byte would make the validator judge text that is not on disk.
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return fail("not-utf8", "events.jsonl is not valid UTF-8");
  }

  let prev = GENESIS_PREV;
  let fencingToken = 0;
  let records = 0;

  if (text.length > 0) {
    if (!text.endsWith("\n")) {
      const n = text.split("\n").length;
      return fail("torn-tail", `record ${n} has no terminating LF — torn by a crash mid-append, or truncated`, n);
    }
    const lines = text.slice(0, -1).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const n = i + 1;
      const line = lines[i];
      if (line === "") return fail("empty-line", `line ${n} is empty; every line is one record`, n);

      let rec;
      try { rec = JSON.parse(line); }
      catch { return fail("unparseable", `line ${n} is not JSON`, n); }
      if (rec === null || typeof rec !== "object" || Array.isArray(rec)) {
        return fail("not-an-object", `line ${n} is JSON but not an object`, n);
      }
      // §4.2 — the line must already be in the form the writer produces. The
      // chain commits to the parsed VALUE, so an edit that changes bytes but not
      // value (an escape's hex case, an exponent's case, whitespace, a duplicate
      // member) is invisible to the hash. This rule is what makes it visible.
      if (JSON.stringify(rec) !== line) {
        return fail("not-normal-form",
          `line ${n} parses, but is not byte-identical to its own JSON.stringify form`, n);
      }
      for (const k of Object.keys(rec)) {
        if (!ALLOWED.has(k)) return fail("unknown-member", `record ${n} carries "${k}", which format ${SPEC_FORMAT} does not define`, n);
      }
      for (const k of REQUIRED) {
        if (!(k in rec)) return fail("missing-member", `record ${n} has no "${k}"`, n);
      }
      if (typeof rec.prev !== "string" || !HEX64.test(rec.prev)) return fail("bad-prev", `record ${n}: prev is not 64 lowercase hex digits`, n);
      if (typeof rec.hash !== "string" || !HEX64.test(rec.hash)) return fail("bad-hash", `record ${n}: hash is not 64 lowercase hex digits`, n);
      if (!Number.isSafeInteger(rec.seq)) return fail("bad-seq", `record ${n}: seq is not an integer`, n);
      if (typeof rec.ts !== "string" || !TS.test(rec.ts)) return fail("bad-ts", `record ${n}: ts is not an ISO-8601 UTC timestamp with milliseconds`, n);
      if (typeof rec.actor !== "string" || rec.actor === "") return fail("bad-actor", `record ${n}: actor is not a non-empty string`, n);
      if (typeof rec.type !== "string" || rec.type === "") return fail("bad-type", `record ${n}: type is not a non-empty string`, n);

      // §6 — the three chain checks, in this order.
      if (rec.prev !== prev) return fail("prev-mismatch", `record ${n}: prev does not equal the hash of record ${n - 1}`, n);
      if (rec.seq !== n) return fail("sequence-gap", `record ${n}: seq is ${rec.seq}, expected ${n}`, n);
      if (recordHash(prev, rec) !== rec.hash) return fail("hash-mismatch", `record ${n}: hash does not match its content`, n);

      if (rec.type === "LeaseAcquired" && rec.payload && typeof rec.payload === "object"
          && typeof rec.payload.fencingToken === "number") {
        fencingToken = rec.payload.fencingToken;
      }
      prev = rec.hash;
      records = n;
    }
  }

  const chain = { ok: true, verdict: "VALID", records, head: prev, fencingToken, format, headAuthenticated: false };
  if (!hmacKey) return chain;

  // §7 — keyed mode: the head sidecar must exist, agree with the chain, and be
  // signed. An empty ledger may have no signed head yet.
  if (headDoc === null) {
    if (records === 0) return chain;
    return fail(headUnparseable ? "head-unparseable" : "head-auth-missing",
      headUnparseable ? "head.json does not parse" : "no head.json beside a non-empty ledger", null);
  }
  if (headDoc.seq !== records || headDoc.hash !== prev) {
    return fail("head-disagrees", `head.json says seq ${headDoc.seq}, the chain ends at seq ${records}`, null);
  }
  if (typeof headDoc.head_hmac !== "string" || headDoc.head_hmac === "") {
    if (records === 0) return chain;
    return fail("head-auth-missing", "head.json carries no head_hmac", null);
  }
  const expect = createHmac("sha256", hmacKey).update(headMessage(records, prev, fencingToken)).digest();
  const given = Buffer.from(headDoc.head_hmac, "hex");
  if (given.length !== expect.length || !timingSafeEqual(given, expect)
      || headDoc.head_hmac !== expect.toString("hex")) {
    return fail("head-auth-mismatch", "head_hmac does not verify under the given key", null);
  }
  return { ...chain, headAuthenticated: true };
}

// ── CLI ──────────────────────────────────────────────────────────────────

const USAGE =
  "usage: node tools/spec/validate-ledger.mjs <events.jsonl | .stwin dir> " +
  "[--head <head.json>] [--hmac-key-file <file>] [--json]";

function parseArgs(argv) {
  const out = { target: null, head: null, keyFile: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--head" || a === "--hmac-key-file") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a path`);
      if (a === "--head") out.head = v; else out.keyFile = v;
    } else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (out.target === null) out.target = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (out.target === null) throw new Error("no ledger given");
  return out;
}

function main(argv) {
  let args;
  try { args = parseArgs(argv); }
  catch (e) { process.stderr.write(`${e.message}\n${USAGE}\n`); return 2; }

  let events = args.target;
  try { if (statSync(events).isDirectory()) events = join(events, "events.jsonl"); }
  catch (e) { process.stderr.write(`UNKNOWN  cannot read ${args.target}: ${e.code || e.message}\n`); return 2; }
  const headPath = args.head ?? join(dirname(resolve(events)), "head.json");

  let bytes, head = null, key = null;
  try { bytes = readFileSync(events); }
  catch (e) { process.stderr.write(`UNKNOWN  cannot read ${events}: ${e.code || e.message}\n`); return 2; }
  try { head = readFileSync(headPath); }
  catch (e) {
    if (args.head !== null) { process.stderr.write(`UNKNOWN  cannot read ${headPath}: ${e.code || e.message}\n`); return 2; }
  }
  if (args.keyFile !== null) {
    try { key = readFileSync(args.keyFile, "utf8").trim(); }
    catch (e) { process.stderr.write(`UNKNOWN  cannot read key file ${args.keyFile}: ${e.code || e.message}\n`); return 2; }
    if (key.length < 16) {
      process.stderr.write(`UNKNOWN  key file holds ${key.length} chars; a conforming writer never signs with fewer than 16\n`);
      return 2;
    }
  }

  const r = validateLedger(bytes, { head, hmacKey: key });
  if (args.json) {
    process.stdout.write(JSON.stringify({ file: events, ...r }) + "\n");
  } else if (r.verdict === "VALID") {
    const auth = r.headAuthenticated
      ? "head authenticated (HMAC-SHA256)"
      : "head NOT authenticated (no key given) — the bytes follow the chain algorithm; that does not show a run produced them";
    process.stdout.write(`VALID  ${r.records} records · head ${r.head.slice(0, 12)} · chain verified · ${auth}\n`);
  } else if (r.verdict === "UNSUPPORTED") {
    process.stdout.write(`UNSUPPORTED  ${r.detail}\n`);
  } else {
    process.stdout.write(`INVALID  ${r.code}${r.record ? ` at record ${r.record}` : ""} — ${r.detail}\n`);
  }
  return r.verdict === "VALID" ? 0 : r.verdict === "UNSUPPORTED" ? 3 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
