/**
 * THE CLOSE'S MASKER READS SSHPASS'S OPTIONS AS SSHPASS READS THEM.
 *
 * Audit v2 M8, sixth round (2026-10-21). The fifth round fixed the prompt
 * flag (`sshpass -Password: -p <secret>`) with one more regex spelling, and
 * the verifier broke it the same afternoon, every case a valid sshpass
 * command line:
 *
 *   sshpass -P Password: -v -p <secret> ssh h    a flag between prompt and -p
 *   sshpass -Password: -v -p <secret> ssh h
 *   sshpass -P Password: -e -p <secret> ssh h
 *   sshpass -P password: -p -<secret> ssh h      a password that starts with -
 *
 * Each left the password whole on the wire. sshpass parses its options with
 * getopt (`+f:d:p:P:heVv`), so lib/ledger.js now walks that grammar
 * (`sshpassPasswordSpans`) for the free-text row and the argv row alike —
 * clustered flags (`-vp <secret>`, `-vp<secret>`) included — instead of
 * spelling it.
 *
 * Observable: the bytes `cloudClose` posts to a stubbed plane. Broken: a
 * planted password is in them. Healthy: none is; each target comes back with
 * exactly its password replaced, and the controls — an ssh port after
 * sshpass, a password file, SSHPASS in the environment — as they should.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** [target, what must cross] — the verifier's four first, then the rest of getopt's grammar. */
const TEXT = [
  ["sshpass -P Password: -v -p PLANTEDS01 ssh h", "sshpass -P Password: -v -p [redacted] ssh h"],
  ["sshpass -Password: -v -p PLANTEDS02 ssh h", "sshpass -Password: -v -p [redacted] ssh h"],
  ["sshpass -P Password: -e -p PLANTEDS03 ssh h", "sshpass -P Password: -e -p [redacted] ssh h"],
  ["sshpass -P password: -p -PLANTEDS04 ssh h", "sshpass -P password: -p [redacted] ssh h"],
  ["sshpass -vp PLANTEDS05 ssh -p 22 h", "sshpass -vp [redacted] ssh -p 22 h"],
  ["sshpass -vpPLANTEDS06 ssh -p 22 h", "sshpass -vp[redacted] ssh -p 22 h"],
  ["sshpass -v -P 'Pass word:' -p 'PLANTEDS07 two' ssh h", "sshpass -v -P 'Pass word:' -p '[redacted]' ssh h"],
  ["ok; sshpass -d 3 -p PLANTEDS08 scp a b && sshpass -p PLANTEDS09 ssh -p 2222 h", "ok; sshpass -d 3 -p [redacted] scp a b && sshpass -p [redacted] ssh -p 2222 h"],
  // Not sshpass at all: a run of flags after a password's name is not the value.
  ["password: -v -p PLANTEDS10", "password: -v -p [redacted]"],
  ["password: -p -PLANTEDS11", "password: -p [redacted]"],
  // Controls.
  ["sshpass -f /run/secrets/pw ssh -p 2222 deploy@host", "sshpass -f /run/secrets/pw ssh -p 2222 deploy@host"],
  ["sshpass -e -v ssh -p 2222 deploy@host", "sshpass -e -v ssh -p 2222 deploy@host"],
  ["SSHPASS=PLANTEDS12 sshpass -e ssh h", "SSHPASS=[redacted] sshpass -e ssh h"],
];
/** [argv, what must cross] */
const ARGV = [
  [["sshpass", "-P", "Password:", "-v", "-p", "PLANTEDS13", "ssh", "-p", "22", "h"], ["sshpass", "-P", "Password:", "-v", "-p", "[redacted]", "ssh", "-p", "22", "h"]],
  [["sshpass", "-vp", "-PLANTEDS14", "ssh", "h"], ["sshpass", "-vp", "[redacted]", "ssh", "h"]],
  [["/usr/bin/sshpass", "-vpPLANTEDS15", "ssh", "-p", "22"], ["/usr/bin/sshpass", "-vp[redacted]", "ssh", "-p", "22"]],
  [["sshpass", "-f", "/run/pw", "ssh", "-p", "22"], ["sshpass", "-f", "/run/pw", "ssh", "-p", "22"]],
];
const PLANTED = JSON.stringify([TEXT.map(([t]) => t), ARGV.map(([a]) => a)]).match(/PLANTEDS\d\d/g);

describe("the close's masker reads sshpass's options as sshpass reads them", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-sshpass-getopt-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-sshpass-getopt-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_getopt_fixture", workspace_id: "ws-getopt", api_base: "https://example.test/api/functions" });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("no planted password crosses; each target crosses with exactly its password masked, and the controls unchanged", async () => {
    assert.ok(PLANTED.length >= 15, "HARNESS: the fixtures plant fewer passwords than written");
    posted.length = 0;
    const r = await cloudClose("m-getopt", {
      passed: false, status: "failed",
      runtime_snapshot: { schema: "stwin.report.v1", targets: TEXT.map(([t]) => t), argv: ARGV.map(([a]) => a) },
    });
    assert.equal(r.ok, true, `HARNESS: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "HARNESS: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "HARNESS: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    const leaked = PLANTED.filter((p) => wire.includes(p));
    assert.deepEqual(leaked, [], `crossed the wire in the close: ${leaked.join(", ")}\n${wire}`);

    const snap = posted[0].runtime_snapshot;
    assert.ok(Array.isArray(snap?.targets) && Array.isArray(snap?.argv), `HARNESS: the snapshot did not cross as lists: ${JSON.stringify(snap)}`);
    assert.deepEqual(snap.targets, TEXT.map(([, want]) => want));
    assert.deepEqual(snap.argv, ARGV.map(([, want]) => want));
  });
});
