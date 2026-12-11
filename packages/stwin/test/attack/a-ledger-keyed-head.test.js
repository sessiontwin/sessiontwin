/**
 * Keyed ledger head — adversarial integrity tests.
 *
 * Guarantees (honest):
 * - Hash chain detects forged/modified/deleted/reordered events.
 * - With hmacKey: head_hmac detects unsigned/forged/wrong-key heads.
 * - Default production resolves a file key under ~/.stwin/keys/ledger-hmac
 *   unless STWIN_ALLOW_UNKEYED_LEDGER=1.
 * - NOT tamper-proof: stolen key or same-UID key theft defeats head auth.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Log,
  resolveLedgerHmacKey,
  ensureLedgerHmacKeyFile,
  unkeyedLedgerAllowed,
  signHeadMeta,
  verifyHeadMetaAuth,
  GENESIS,
  hashEvent,
} from "../../src/log.js";

const KEY = "test-ledger-hmac-key-32b!";
const KEY2 = "rotated-ledger-hmac-key!!";

describe("keyed ledger head", () => {
  it("resolveLedgerHmacKey requires ≥16 chars from env", () => {
    assert.equal(resolveLedgerHmacKey({ STWIN_ALLOW_UNKEYED_LEDGER: "1" }), null);
    // A short key used to return null — "no key configured" — which is the same
    // value the caller gets when nobody asked for one, so the operator's own
    // mistake removed head authentication and said nothing. It now refuses.
    assert.throws(
      () => resolveLedgerHmacKey({ STWIN_LEDGER_HMAC_KEY: "short" }, { allowFile: false }),
      (e) => e.code === "STWIN_LEDGER_KEY_UNAVAILABLE" && /at least 16/.test(e.message),
    );
    assert.equal(resolveLedgerHmacKey({ STWIN_LEDGER_HMAC_KEY: KEY }, { allowFile: false }), KEY);
  });

  it("unkeyedLedgerAllowed is explicit opt-out only", () => {
    assert.equal(unkeyedLedgerAllowed({}), false);
    assert.equal(unkeyedLedgerAllowed({ STWIN_ALLOW_UNKEYED_LEDGER: "1" }), true);
  });

  it("default file key is created under Runtime HOME (0600 material)", () => {
    const home = mkdtempSync(join(tmpdir(), "stwin-hmac-home-"));
    const k = ensureLedgerHmacKeyFile(home);
    assert.ok(k.length >= 16);
    const again = resolveLedgerHmacKey({ STWIN_ALLOW_UNKEYED_LEDGER: "0" }, { home, allowFile: true });
    assert.equal(again, k);
    rmSync(home, { recursive: true, force: true });
  });

  it("unkeyed verify still ok when hmacKey: null", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-unkeyed-"));
    const log = new Log(dir, { hmacKey: null });
    log.append("MissionCreated", { goal: "x" });
    const v = log.verifyChain();
    assert.equal(v.ok, true);
    assert.equal(v.keyed, false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("keyed append signs head; verifyChain passes", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-keyed-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "x" });
    log.append("LeaseAcquired", { fencingToken: 1, participant: "a" });
    const v = log.verifyChain();
    assert.equal(v.ok, true);
    assert.equal(v.keyed, true);
    const head = JSON.parse(readFileSync(join(dir, "head.json"), "utf8"));
    assert.equal(typeof head.head_hmac, "string");
    assert.equal(head.head_hmac.length, 64);
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: forged head_hmac fails verify", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-forge-hmac-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "x" });
    const path = join(dir, "head.json");
    const head = JSON.parse(readFileSync(path, "utf8"));
    head.head_hmac = "0".repeat(64);
    writeFileSync(path, JSON.stringify(head));
    const v = log.verifyChain();
    assert.equal(v.ok, false);
    assert.equal(v.reason, "head auth mismatch");
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: stripped head_hmac on non-empty ledger fails (no silent legacy)", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-no-hmac-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "x" });
    const path = join(dir, "head.json");
    const head = JSON.parse(readFileSync(path, "utf8"));
    delete head.head_hmac;
    writeFileSync(path, JSON.stringify(head));
    const v = log.verifyChain();
    assert.equal(v.ok, false);
    assert.equal(v.reason, "head auth missing");
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: wrong key fails verify", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-wrong-key-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "x" });
    const other = new Log(dir, { hmacKey: KEY2 });
    const v = other.verifyChain();
    assert.equal(v.ok, false);
    assert.equal(v.reason, "head auth mismatch");
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: modified event payload fails hash chain", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-mod-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "honest" });
    const file = join(dir, "events.jsonl");
    const lines = readFileSync(file, "utf8").trim().split("\n");
    const ev = JSON.parse(lines[0]);
    ev.payload.goal = "forged";
    lines[0] = JSON.stringify(ev);
    writeFileSync(file, `${lines.join("\n")}\n`);
    const v = log.verifyChain();
    assert.equal(v.ok, false);
    assert.match(v.reason, /payload tampered|prev-hash/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: deleted middle event leaves sequence gap", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-del-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "a" });
    log.append("LeaseAcquired", { fencingToken: 1, participant: "p" });
    log.append("EffectProposed", { effect: "x" });
    const file = join(dir, "events.jsonl");
    const lines = readFileSync(file, "utf8").trim().split("\n");
    writeFileSync(file, `${lines[0]}\n${lines[2]}\n`);
    // head still points at tip — chain walk fails on seq/prev
    const v = log.verifyChain();
    assert.equal(v.ok, false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: reordered events fail prev-hash or sequence", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-reorder-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "a" });
    log.append("LeaseAcquired", { fencingToken: 1, participant: "p" });
    const file = join(dir, "events.jsonl");
    const lines = readFileSync(file, "utf8").trim().split("\n");
    writeFileSync(file, `${lines[1]}\n${lines[0]}\n`);
    const v = log.verifyChain();
    assert.equal(v.ok, false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: truncated ledger (drop last line) disagrees with signed head", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-trunc-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "a" });
    log.append("LeaseAcquired", { fencingToken: 1, participant: "p" });
    const file = join(dir, "events.jsonl");
    const lines = readFileSync(file, "utf8").trim().split("\n");
    writeFileSync(file, `${lines[0]}\n`);
    const v = log.verifyChain();
    assert.equal(v.ok, false);
    assert.match(String(v.reason), /head cache disagrees|sequence|prev-hash|tampered|auth/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("adversarial: corrupted JSON line fails verify", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-corrupt-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "a" });
    const file = join(dir, "events.jsonl");
    writeFileSync(file, `${readFileSync(file, "utf8")}NOT_JSON\n`);
    const v = log.verifyChain();
    assert.equal(v.ok, false);
    assert.match(String(v.reason), /unparseable|corrupt/i);
    rmSync(dir, { recursive: true, force: true });
  });

  it("upgradeLegacyHead signs an unsigned historical head", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-upgrade-"));
    const unkeyed = new Log(dir, { hmacKey: null });
    unkeyed.append("MissionCreated", { goal: "legacy" });
    const headPath = join(dir, "head.json");
    const head = JSON.parse(readFileSync(headPath, "utf8"));
    delete head.head_hmac;
    writeFileSync(headPath, JSON.stringify(head));
    const keyed = new Log(dir, { hmacKey: KEY });
    assert.equal(keyed.verifyChain().ok, false);
    const up = keyed.upgradeLegacyHead();
    assert.equal(up.ok, true);
    assert.equal(up.upgraded, true);
    assert.equal(keyed.verifyChain().ok, true);
    rmSync(dir, { recursive: true, force: true });
  });

  it("key rotation: old key fails; re-sign with new key after accept", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-rotate-"));
    const log = new Log(dir, { hmacKey: KEY });
    log.append("MissionCreated", { goal: "rot" });
    const rotated = new Log(dir, { hmacKey: KEY2 });
    assert.equal(rotated.verifyChain().ok, false);
    process.env.STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD = "1";
    try {
      // Strip mac then upgrade with new key (operator rotation procedure).
      const head = JSON.parse(readFileSync(join(dir, "head.json"), "utf8"));
      delete head.head_hmac;
      writeFileSync(join(dir, "head.json"), JSON.stringify(head));
      const up = rotated.upgradeLegacyHead();
      assert.equal(up.ok, true);
      assert.equal(rotated.verifyChain().ok, true);
    } finally {
      delete process.env.STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("verifyHeadMetaAuth empty-key honesty", () => {
    assert.equal(verifyHeadMetaAuth({ seq: 1, hash: GENESIS, fencingToken: 0 }, null).ok, true);
    assert.equal(verifyHeadMetaAuth({ seq: 1, hash: GENESIS, fencingToken: 0 }, KEY).ok, false);
  });

  it("production default Log(home) uses file key when unkeyed not allowed", () => {
    const home = mkdtempSync(join(tmpdir(), "stwin-def-home-"));
    const dir = mkdtempSync(join(tmpdir(), "stwin-def-log-"));
    const prev = process.env.STWIN_ALLOW_UNKEYED_LEDGER;
    const prevKey = process.env.STWIN_LEDGER_HMAC_KEY;
    const prevCtx = process.env.NODE_TEST_CONTEXT;
    delete process.env.STWIN_ALLOW_UNKEYED_LEDGER;
    delete process.env.STWIN_LEDGER_HMAC_KEY;
    delete process.env.NODE_TEST_CONTEXT;
    try {
      const log = new Log(dir, { home });
      assert.ok(log.hmacKey && log.hmacKey.length >= 16);
      log.append("MissionCreated", { goal: "default-keyed" });
      assert.equal(log.verifyChain().ok, true);
      assert.equal(log.verifyChain().keyed, true);
    } finally {
      if (prev === undefined) delete process.env.STWIN_ALLOW_UNKEYED_LEDGER;
      else process.env.STWIN_ALLOW_UNKEYED_LEDGER = prev;
      if (prevKey === undefined) delete process.env.STWIN_LEDGER_HMAC_KEY;
      else process.env.STWIN_LEDGER_HMAC_KEY = prevKey;
      if (prevCtx === undefined) delete process.env.NODE_TEST_CONTEXT;
      else process.env.NODE_TEST_CONTEXT = prevCtx;
      rmSync(home, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
