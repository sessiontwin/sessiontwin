// The adapter table is a public statement about what each kind of call does
// when it fails halfway. Every test here defends a claim someone will one day
// rely on at 3am.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { httpd } from "./helpers/httpd.js";

import { ADAPTERS, adapterFor, classify, kinds, REVERSIBILITY } from "../src/adapters.js";
import { probe } from "../src/effects.js";
import { scratch } from "./helpers/scratch.js";

const tmp = () => scratch("stwin-ad-");

describe("the table itself", () => {
  test("every adapter declares a reversibility class the runtime understands", () => {
    for (const [k, a] of Object.entries(ADAPTERS)) {
      assert.ok(REVERSIBILITY.includes(a.reversibility), `${k}: bad class ${a.reversibility}`);
    }
  });

  test("every adapter says in one line why it is classified that way", () => {
    for (const [k, a] of Object.entries(ADAPTERS)) {
      assert.ok(a.note && a.note.length > 10, `${k} has no rationale`);
    }
  });

  test("every adapter has a probe function, even if it returns null", () => {
    for (const [k, a] of Object.entries(ADAPTERS)) assert.equal(typeof a.probe, "function", k);
  });

  test("an unknown kind is reported as unclassified rather than guessed at", () => {
    assert.equal(adapterFor("quantum.teleport"), null);
    assert.equal(classify({ kind: "quantum.teleport" }).unclassified, true);
  });
});

describe("classification fills gaps without overriding the caller", () => {
  test("an explicit reversibility always wins over the table", () => {
    const e = classify({ kind: "file.write", reversibility: "IRREVERSIBLE", target: { path: "a" } });
    assert.equal(e.reversibility, "IRREVERSIBLE");
  });

  test("an explicit probe wins over the table — if the participant may supply it", () => {
    const e = classify({ kind: "file.write", probe: { type: "file_contains", path: "a", needle: "x" }, target: { path: "a" } });
    assert.equal(e.probe.type, "file_contains");
  });

  test("…but an executable probe from a proposal is refused, not preferred", () => {
    assert.throws(() => classify({ kind: "file.write", probe: { type: "command_succeeds", command: "x" }, target: { path: "a" } }),
                  /may not supply/);
  });

  test("a file write becomes probeable by default", () => {
    const e = classify({ kind: "file.write", target: { path: "a.py" } });
    assert.equal(e.reversibility, "REVERSIBLE");
    assert.equal(e.adapter.probeAvailable, true);
  });

  test("a commit is witnessed by git itself", () => {
    assert.equal(classify({ kind: "vcs.commit", target: {} }).probe.type, "git_trailer");
  });
});

describe("the effects that cannot be probed say so, loudly", () => {
  test("an opaque shell command is irreversible and unprobeable by default", () => {
    const e = classify({ kind: "shell.run", target: { cmd: "make deploy" } });
    assert.equal(e.reversibility, "IRREVERSIBLE");
    assert.equal(e.probe, undefined);
    assert.equal(e.adapter.probeAvailable, false);
  });

  // PREMISE RESTATED 2026-08-10 — proven false by execution, same defect as
  // test/security.test.js's "the adapter table may still produce an executable
  // probe". The old test asserted:
  //
  //     classify({kind:"shell.run", target:{cmd:"make", verifyWith:"test -f out"}})
  //       .probe.type === "command_succeeds"
  //
  // "a caller who supplies a check" was doing the work of a euphemism: the
  // caller is the participant, the check is a string in its own proposal, and
  // the string reached `spawnSync(cmd, {shell: true})`. Sentinel proof, HEAD
  // 8eec82f: `verifyWith: "touch <SENTINEL>"` resolved COMMITTED and the
  // sentinel existed afterwards.
  //
  // A caller who supplies a check still gets a real probe. What changed is what
  // "supplies a check" is allowed to mean — see
  // test/attack/a-probe-command-is-derived-from-trusted-data.test.js.
  test("…but a caller who names one of the contract's own checks gets a real probe", () => {
    const d = tmp();
    writeFileSync(join(d, "contract.json"), JSON.stringify({
      version: 1, outcomes: [{ id: "artifact-present", run: "test -f out" }],
    }));
    const e = classify({ kind: "shell.run", target: { cmd: "make", verifyWith: "artifact-present" } }, { repo: d });
    assert.equal(e.probe.type, "command_succeeds");
    assert.equal(e.probe.command, "test -f out", "the probe carries the repository's text, not the proposal's");
    assert.equal(e.adapter.probeAvailable, true);
  });

  test("…and a caller who supplies a readback path gets one with no configuration at all", () => {
    // The inert channel, and the reason `shell.run` did not become permanently
    // unresolvable when the executable one was closed. `verifyFile` is READ,
    // never run — the same trust level `file_exists` already has in
    // PARTICIPANT_PROBE_TYPES.
    const e = classify({ kind: "shell.run", target: { cmd: "make", verifyFile: "out" } }, { repo: tmp() });
    assert.equal(e.probe.type, "file_exists");
    assert.equal(e.adapter.probeAvailable, true);
  });

  test("an email send is the canonical unprobeable, unundoable effect", () => {
    const e = classify({ kind: "email.send", target: { to: "a@b.c" } });
    assert.equal(e.reversibility, "IRREVERSIBLE");
    assert.equal(e.probe, undefined);
    assert.equal(e.compensate, undefined);
  });

  test("an unprobeable effect resolves to UNKNOWN, never to success", () => {
    const e = classify({ kind: "email.send", target: {} });
    assert.equal(probe(e, tmp()).outcome, "UNKNOWN");
  });

  test("an http request without a readback is unresolvable, and admits it", () => {
    assert.equal(classify({ kind: "http.request", target: { url: "https://x" } }).probe, undefined);
  });

  test("an http request with a readback declares one, and the runtime can run it", () => {
    const e = classify({ kind: "http.request", target: { url: "https://x", readback: "https://x/status" } });
    assert.equal(e.probe.type, "http_readback");
    assert.equal(e.probe.expect, 200, "a readback with no stated expectation defaults to a 200");
  });

  test("a deploy whose version URL has nothing to compare against declares no probe", () => {
    // 200 is also what the build this one replaced answers. A probe that cannot
    // tell the two apart is worse than no probe, because it licenses the effect.
    assert.equal(classify({ kind: "deploy", target: { service: "s", env: "staging", versionUrl: "https://x/v" } }).probe,
      undefined);
    const withMarker = classify({ kind: "deploy", target: { service: "s", env: "staging", versionUrl: "https://x/v", expect: "v2" } });
    assert.equal(withMarker.probe.type, "http_readback");
  });
});

describe("compensation is offered only where it exists", () => {
  test("a deploy carries a rollback", () => {
    assert.equal(classify({ kind: "deploy", target: { service: "billing", env: "staging" } }).compensate.type, "rollback");
  });

  test("a delete carries nothing, because nothing can undo it", () => {
    assert.equal(classify({ kind: "storage.delete", target: { bucket: "b" } }).compensate, undefined);
  });
});

describe("the new probe types read the world", () => {
  test("command_succeeds turns an opaque effect into a definite answer", () => {
    const dir = tmp();
    assert.equal(probe({ probe: { type: "command_succeeds", command: "true" } }, dir).outcome, "COMMITTED");
    assert.equal(probe({ probe: { type: "command_succeeds", command: "false" } }, dir).outcome, "FAILED");
  });

  test("a probe command that cannot run reports UNKNOWN rather than FAILED", () => {
    const r = probe({ probe: { type: "command_succeeds", command: "sleep 5", timeoutMs: 50 } }, tmp());
    assert.equal(r.outcome, "UNKNOWN");
  });

  test("file_exists distinguishes absent from present", () => {
    const dir = tmp();
    assert.equal(probe({ probe: { type: "file_exists", path: "nope" } }, dir).outcome, "FAILED");
    writeFileSync(join(dir, "yes"), "x");
    assert.equal(probe({ probe: { type: "file_exists", path: "yes" } }, dir).outcome, "COMMITTED");
  });

  test("an unrecognised probe type is UNKNOWN, not silently ignored", () => {
    assert.equal(probe({ probe: { type: "vibes" } }, tmp()).outcome, "UNKNOWN");
  });
});

// The readback is the one probe that leaves the machine, so it is the one probe
// whose refusals matter as much as its answers. Every test here binds its own
// server on port 0 and closes it; nothing reaches a real host.
describe("http_readback reads the world back, and refuses what it should not fetch", () => {
  test("a status that matches the expectation is COMMITTED; one that does not is FAILED", async () => {
    const s = await httpd();
    try {
      const ok = probe({ probe: { type: "http_readback", url: `${s.url}/ok`, expect: 200 } }, tmp());
      assert.equal(ok.outcome, "COMMITTED", ok.evidence);
      assert.match(ok.evidence, /→ 200/);
      const bad = probe({ probe: { type: "http_readback", url: `${s.url}/down`, expect: 200 } }, tmp());
      assert.equal(bad.outcome, "FAILED", bad.evidence);
      assert.match(bad.evidence, /503, expected 200/);
    } finally { await s.close(); }
  });

  test("a string expectation compares the body, so a deploy proves which version answered", async () => {
    const s = await httpd();
    try {
      const hit = probe({ probe: { type: "http_readback", url: `${s.url}/v`, expect: "v2.1.0" } }, tmp());
      assert.equal(hit.outcome, "COMMITTED", hit.evidence);
      const miss = probe({ probe: { type: "http_readback", url: `${s.url}/v`, expect: "v3.0.0" } }, tmp());
      assert.equal(miss.outcome, "FAILED", miss.evidence);
    } finally { await s.close(); }
  });

  test("a host that does not answer is UNKNOWN, never FAILED", () => {
    // The distinction the whole runtime rests on: "the deploy did not land" is a
    // claim; "we could not find out" is the truth when the probe never completed.
    const r = probe({ probe: { type: "http_readback", url: "http://127.0.0.1:9/x", expect: 200 } }, tmp());
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.match(r.evidence, /did not complete/);
  });

  test("a slow host times out into UNKNOWN rather than hanging the recovery", async () => {
    const s = await httpd();
    try {
      const r = probe({ probe: { type: "http_readback", url: `${s.url}/slow`, expect: 200, timeoutMs: 250 } }, tmp());
      assert.equal(r.outcome, "UNKNOWN", r.evidence);
    } finally { await s.close(); }
  });

  test("a readback with no expectation is UNKNOWN — there is nothing to be right about", () => {
    const r = probe({ probe: { type: "http_readback", url: "http://127.0.0.1:1/x" } }, tmp());
    assert.equal(r.outcome, "UNKNOWN");
    assert.match(r.evidence, /no expectation/);
  });

  test("the runtime refuses to dereference a scheme or a credential a participant slipped in", () => {
    // The probe type is repo-owned; the URL is not. This is the whole reason
    // the vet exists — recovery fetches this address unattended.
    for (const [url, why] of [
      ["file:///etc/passwd", /refusing scheme/],
      ["ftp://host/x", /refusing scheme/],
      ["http://user:pass@example.com/x", /credentials embedded/],
      ["not a url at all", /not a URL/],
    ]) {
      const r = probe({ probe: { type: "http_readback", url, expect: 200 } }, tmp());
      assert.equal(r.outcome, "UNKNOWN", `${url} must not be fetched`);
      assert.match(r.evidence, why);
    }
  });

  test("evidence never carries the query string, because evidence is permanent", async () => {
    const s = await httpd();
    try {
      const r = probe({ probe: { type: "http_readback", url: `${s.url}/ok?token=SECRET-abc123`, expect: 200 } }, tmp());
      assert.equal(r.outcome, "COMMITTED", r.evidence);
      assert.doesNotMatch(r.evidence, /SECRET-abc123/, "a token in the URL must not reach the ledger");
    } finally { await s.close(); }
  });

  test("a redirect is not followed — it answers 302, which is not the expected 200", async () => {
    const s = await httpd();
    try {
      const r = probe({ probe: { type: "http_readback", url: `${s.url}/r`, expect: 200 } }, tmp());
      assert.equal(r.outcome, "FAILED", r.evidence);
      assert.match(r.evidence, /302/);
    } finally { await s.close(); }
  });
});

describe("the documented kinds and the table do not drift apart", () => {
  test("every kind named in the README's coverage list exists in the table", () => {
    for (const k of ["file.write", "vcs.commit", "shell.run", "test.run", "http.request", "deploy"]) {
      assert.ok(kinds().includes(k), `README claims ${k} but the table has no adapter`);
    }
  });
});
