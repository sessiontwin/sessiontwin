// A secrets manager is one broker line, not new code.
//
// OpenBao (the MPL-2.0 fork of Vault) plugs into the existing exec broker with
// its own CLI, `bao`, by bare name. The long-lived secret — `BAO_ADDR` and a
// runtime-held `BAO_TOKEN` or AppRole — stays in the runtime's environment; the
// participant receives only the short-lived child token `bao` prints, and the
// ledger receives only its digest. This file pins that shape so the line the
// founder would add to `capability.json` is one this runtime accepts and runs:
//
//   {"providers":[{"id":"openbao","type":"exec",
//     "command":"bao token create -ttl=5m -use-limit=3 -policy=stwin-mission -field=token",
//     "for":{"kind":{"eq":"vcs.push"}},"ttlSeconds":300}]}
//
// `capability.json` is in PROTECTED (hooks/lib.mjs), so adding it is the
// founder's act at their own terminal. Nothing here installs `bao`; without it on
// the runtime's PATH the exchange fails and the effect does not happen.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBrokers, brokerFor, exchange, CapabilityError } from "../src/capability.js";
import { startedMission } from "./helpers/mission.js";

const COMMAND = "bao token create -ttl=5m -use-limit=3 -policy=stwin-mission -field=token";
const TOKEN = "hvs.CAESIJ-short-lived-child-token";

function fakeBao() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-fake-bao-"));
  const record = join(dir, "record.txt");
  const bin = join(dir, "bao");
  writeFileSync(bin, [
    "#!/bin/sh",
    `printf '%s\\n' "$@" > "${record}"`,
    `printf 'KIND=%s\\nADDR=%s\\n' "$STWIN_EFFECT_KIND" "$BAO_ADDR" >> "${record}"`,
    `printf '%s\\n' '${TOKEN}'`,
  ].join("\n") + "\n");
  chmodSync(bin, 0o755);
  return { dir, record, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function repoWith(providers) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-bao-repo-"));
  writeFileSync(join(repo, "capability.json"), JSON.stringify({ providers }));
  return repo;
}

const LINE = { id: "openbao", type: "exec", command: COMMAND, for: { kind: { eq: "vcs.push" } }, ttlSeconds: 300 };

describe("the OpenBao broker line", () => {
  test("is accepted at load and scoped to the kind it names", () => {
    const repo = repoWith([LINE]);
    try {
      const brokers = loadBrokers(repo);
      assert.equal(brokerFor(brokers, { kind: "vcs.push", target: {} }).id, "openbao");
      assert.equal(brokerFor(brokers, { kind: "file.write", target: {} }), null);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("a path to the binary is refused — the program is the runtime's, by bare name", () => {
    const repo = repoWith([{ ...LINE, command: `/usr/local/bin/${COMMAND}` }]);
    try {
      assert.throws(() => loadBrokers(repo), (e) => e instanceof CapabilityError && /names a path/.test(e.message));
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("the exchange returns bao's token to the caller and only its digest to the audit", () => {
    const bao = fakeBao();
    const repo = repoWith([LINE]);
    const saved = { PATH: process.env.PATH, BAO_ADDR: process.env.BAO_ADDR };
    try {
      process.env.PATH = `${bao.dir}:${saved.PATH}`;
      process.env.BAO_ADDR = "http://127.0.0.1:8200";
      const broker = brokerFor(loadBrokers(repo), { kind: "vcs.push", target: { remote: "origin" } });
      const r = exchange(broker, { kind: "vcs.push", target: { remote: "origin" } });
      assert.equal(r.credential, TOKEN);
      assert.equal(r.audit.program, "bao");
      assert.equal(r.audit.argCount, 6);
      assert.equal(JSON.stringify(r.audit).includes(TOKEN), false, "the ledger must never hold the token");
      const rec = readFileSync(bao.record, "utf8").trim().split("\n");
      assert.deepEqual(rec.slice(0, 6), ["token", "create", "-ttl=5m", "-use-limit=3", "-policy=stwin-mission", "-field=token"]);
      assert.ok(rec.includes("KIND=vcs.push"), "the effect is described to the broker");
      assert.ok(rec.includes("ADDR=http://127.0.0.1:8200"), "the runtime's environment reaches bao, not the participant's");
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.BAO_ADDR === undefined) delete process.env.BAO_ADDR; else process.env.BAO_ADDR = saved.BAO_ADDR;
      bao.cleanup(); rmSync(repo, { recursive: true, force: true });
    }
  });

  test("no bao on the runtime's PATH: the exchange fails closed", () => {
    const repo = repoWith([LINE]);
    const saved = process.env.PATH;
    try {
      process.env.PATH = "/usr/bin:/bin";
      const broker = brokerFor(loadBrokers(repo), { kind: "vcs.push", target: {} });
      // `\bbao\b` and not `/bao/`: the broker id `openbao` would satisfy the loose form.
      assert.throws(() => exchange(broker, { kind: "vcs.push", target: {} }),
        (e) => e instanceof CapabilityError && /\bbao\b/.test(e.message));
    } finally { process.env.PATH = saved; rmSync(repo, { recursive: true, force: true }); }
  });

  test("through `stwin effect propose`: the participant gets the token, the ledger gets CredentialBrokered without it", () => {
    const bao = fakeBao();
    const m = startedMission({ prefix: "stwin-bao-propose-" });
    try {
      writeFileSync(join(m.repo, "capability.json"), JSON.stringify({ providers: [{ ...LINE, for: { kind: { eq: "file.write" } } }] }));
      m.env.PATH = `${bao.dir}:${m.env.PATH || process.env.PATH}`;
      m.env.BAO_ADDR = "http://127.0.0.1:8200";
      const r = m.must(["effect", "propose", JSON.stringify({ kind: "file.write", target: { path: "x.txt" }, idempotencyKey: "k1" })],
        { what: "stwin effect propose" });
      const handle = JSON.parse(r.stdout.trim().split("\n").pop());
      assert.equal(handle.credential, TOKEN);
      const brokered = m.events().filter((e) => e.type === "CredentialBrokered");
      assert.equal(brokered.length, 1);
      assert.equal(brokered[0].payload.program, "bao");
      assert.equal(JSON.stringify(m.events()).includes(TOKEN), false, "no ledger entry may carry the token");
    } finally { m.cleanup(); bao.cleanup(); }
  });
});
