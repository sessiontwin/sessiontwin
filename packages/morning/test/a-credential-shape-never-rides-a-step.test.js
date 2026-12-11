/**
 * A credential shape never rides a mission step to the plane (audit F182).
 *
 * The step path masks credentials (`redactSecrets`, lib/ledger.js) — but only
 * three shapes: a bearer token, stwin_/stsa_ tokens, and sk- keys. A GitHub
 * token in a push URL and a JWT (the Supabase service-role key is one) passed
 * untouched into the EffectProposed title. And an event type `mapEventToStep`
 * has no arm for — ReceiptIssued, PreauthorizationIssued, GuardViolation,
 * CredentialBrokered, EffectDenied — shipped `JSON.stringify(data)` raw in
 * `detail`, so a receipt's `target.command` reached the timeline unredacted.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { redactSecrets, mapEventToStep } from "../lib/ledger.js";

const BEARER_SECRET = "abcdEFGH1234567890secret";
const CMD = `curl -H 'Authorization: Bearer ${BEARER_SECRET}' https://api.example.com/deploy`;
const GH = "gh" + "p_0123456789abcdefABCDEF0123456789abcd";
const JWT_BODY = "eyJyb2xlIjoic2VydmljZV9yb2xlIn0";
const JWT = `eyJhbGciOiJIUzI1NiJ9.${JWT_BODY}.abcDEF123`;

describe("redactSecrets masks the credential shapes a command line actually carries", () => {
  const cases = [
    ["a GitHub classic token in a push URL", `git push https://x:${GH}@github.com/o/r.git`, "ghp_0123456789abcdef"],
    ["a fine-grained GitHub token", "gh auth login --with-token github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz", "github_pat_11ABCDEFG0123456789"],
    ["a JWT (the service-role key shape)", `curl -H 'apikey: ${JWT}'`, JWT_BODY],
    ["a Slack token", "curl -d token=xoxb-123456789012-abcdefghijkl https://slack.com/api", "xoxb-123456789012"],
    ["an AWS access key id", "aws configure set aws_access_key_id AK" + "IAABCDEFGHIJKLMNOP", "AK" + "IAABCDEFGHIJKLMNOP"],
    ["a password in URL userinfo", "git clone https://alice:hunter2secret@git.example.com/o/r.git", "hunter2secret"],
  ];
  for (const [name, text, secret] of cases) {
    it(name, () => {
      const out = redactSecrets(text);
      assert.ok(!out.includes(secret), out);
    });
  }

  it("still names the command — masking is not deleting", () => {
    assert.match(redactSecrets(`git push https://x:${GH}@github.com/o/r.git`), /^git push https:\/\/.*github\.com\/o\/r\.git$/);
    assert.equal(redactSecrets("npm test"), "npm test");
    assert.equal(redactSecrets("file.write src/login.jsx"), "file.write src/login.jsx");
  });
});

describe("an event with no arm of its own does not ship its data raw", () => {
  it("ReceiptIssued names the work, and the command is redacted", () => {
    const step = mapEventToStep({ type: "ReceiptIssued", data: { effectId: "ef_2", kind: "shell.run", target: { command: CMD }, revocableUntil: "2026-09-30T00:00:00Z" } });
    assert.ok(!`${step.title}\n${step.detail}`.includes(BEARER_SECRET), `${step.title}\n${step.detail}`);
    assert.match(step.title, /shell\.run curl/);
  });

  it("an unknown event type's detail is redacted", () => {
    const step = mapEventToStep({ type: "PreauthorizationIssued", data: { covers: { "target.command": { in: [`git push https://x:${GH}@github.com/o/r.git`] } } } });
    assert.equal(step.kind, "note");
    assert.equal(step.local_event, "PreauthorizationIssued", "unknown types still leave evidence");
    assert.ok(!step.detail.includes("ghp_0123456789abcdef"), step.detail);
  });
});
