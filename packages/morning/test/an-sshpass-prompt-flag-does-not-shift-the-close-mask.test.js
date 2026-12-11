/**
 * AN SSHPASS PROMPT FLAG DOES NOT SHIFT THE CLOSE'S MASK OFF THE PASSWORD.
 *
 * Audit v2 M8, fifth round (2026-10-21), verifier finding: the free-text
 * masker the close runs over a runtime snapshot (lib/ledger.js
 * `redactSecrets`) turned `sshpass -Password: -p <secret> ssh h` into
 * `sshpass -Password: [redacted] <secret> ssh h`. The NAME row read the
 * attached prompt `Password:` as a name and the flag `-p` as its value, masked
 * the flag, and the sshpass row after it found no `-p` left to mask — so the
 * secret crossed whole. The same with the prompt apart (`-P Password: -p`),
 * and with any prompt word the name row knows (`-P token: -p`).
 *
 * Observable: the bytes posted to a stubbed plane by `cloudClose`. Broken: a
 * planted password is in them. Healthy: none is, each line still carries its
 * `-p` flag with `[redacted]` after it, and the controls — sshpass reading
 * its password from a file, an ssh port after sshpass, a YAML password that
 * is a bare flag — come out as they should.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const P = {
  attached: "PLANTEDSSHPASSPROMPT51",
  apart: "PLANTEDSSHPASSPROMPT52",
  quoted: "PLANTEDSSHPASSPROMPT53",
  token: "PLANTEDSSHPASSPROMPT54",
  passphrase: "PLANTEDSSHPASSPROMPT55",
  yamlFlag: "PLANTEDYAMLAFTERFLAG56",
};

const TARGETS = [
  `sshpass -Password: -p ${P.attached} ssh deploy@host`,
  `sshpass -P Password: -p ${P.apart} ssh deploy@host`,
  `sshpass -P "Password:" -p ${P.quoted} ssh deploy@host`,
  `sshpass -P token: -p ${P.token} ssh deploy@host`,
  `sshpass -Passphrase: -p ${P.passphrase} ssh -p 2222 deploy@host`,
  `password: -x ${P.yamlFlag}`,
  // Controls.
  "sshpass -f /run/secrets/pw ssh -p 2222 deploy@host",
  "password: -p",
];

describe("an sshpass prompt flag does not shift the close's mask off the password", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-sshpass-prompt-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-sshpass-prompt-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_prompt_fixture", workspace_id: "ws-prompt", api_base: "https://example.test/api/functions" });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("no planted password reaches the plane; each is masked after its own -p, and the controls come out unchanged", async () => {
    posted.length = 0;
    const r = await cloudClose("m-prompt", { passed: false, status: "failed", runtime_snapshot: { schema: "stwin.report.v1", targets: TARGETS } });
    assert.equal(r.ok, true, `HARNESS: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "HARNESS: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "HARNESS: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    const leaked = Object.entries(P).filter(([, v]) => wire.includes(v)).map(([k]) => k);
    assert.deepEqual(leaked, [], `crossed the wire in the close: ${leaked.join(", ")}\n${wire}`);

    const t = posted[0].runtime_snapshot?.targets;
    assert.ok(Array.isArray(t) && t.length === TARGETS.length, `HARNESS: the targets did not cross as a list: ${JSON.stringify(t)}`);
    assert.equal(t[0], "sshpass -Password: -p [redacted] ssh deploy@host");
    assert.equal(t[1], "sshpass -P Password: -p [redacted] ssh deploy@host");
    assert.equal(t[2], "sshpass -P \"Password:\" -p [redacted] ssh deploy@host");
    assert.equal(t[3], "sshpass -P token: -p [redacted] ssh deploy@host");
    assert.equal(t[4], "sshpass -Passphrase: -p [redacted] ssh -p 2222 deploy@host", "the ssh port after sshpass is not the password");
    assert.equal(t[5], "password: -x [redacted]");
    assert.equal(t[6], TARGETS[6], "CONTROL: sshpass reading a file, with an ssh port, was changed");
    assert.equal(t[7], "password: [redacted]", "CONTROL: a password that is a bare flag is still masked");
  });
});
