// AN UNAUTHENTICATED PEER NEVER REACHES THE KEYHOLDER'S CLI.
//
// `src/participant-channel.js` grew a transport on 2026-09-03. Before that the
// file said, in as many words, "This module is pure on purpose: no sockets, no
// fs, no spawn", and `test/a-participant-asks-it-does-not-command.test.js`
// proves the PROTOCOL — that `decodeRequest` refuses `resolve`, that a garbled
// answer never decodes to success. Every one of those assertions is about a
// string. None of them opens a socket.
//
// The transport is what makes this a privilege boundary rather than a data
// structure. `serveParticipantChannel` listens on a unix socket at mode 0666, in
// a directory at mode 0711, under `/tmp` — a path every uid on this machine can
// traverse — and answers whoever connects by running `bin/stwin.js` AS THE
// SUPERVISOR, which is the process that can read `~/.stwin/keys/ledger-hmac`.
// That is the entire point of the mechanism and it is also the entire hazard:
// the socket is deliberately reachable, so the ONLY thing standing between any
// process on this machine and a keyholder that will append to the ledger is a
// 32-byte token and a two-word allowlist.
//
// So this file does not test strings. Every assertion below runs a real
// `serveParticipantChannel`, connects a real `node:net` socket to it, and writes
// crafted bytes — never `encodeRequest`, because a peer that means harm will not
// use our encoder. The distinguishing observable throughout is CALL COUNT ON THE
// RUNNER (rule 4): "the request was refused" and "the request ran the CLI and the
// CLI happened to fail" are the same status code and completely different facts.
// A spy runner tells them apart; a status code does not.
//
// ── WHAT EACH DESCRIBE BLOCK IS RED AGAINST (rule 13: a gate you have not
//    watched refuse is not a gate) ────────────────────────────────────────────
//
// Each mutation applied ALONE (CLAUDE.md rule 2) to a copy of this package
// OUTSIDE the repository — `src/` is not this file's to edit, and the copy is
// how the sibling attack test in this directory measured its own patches too:
//
//   (a) delete the `token.length < MIN_CHANNEL_TOKEN_CHARS` throw in
//       `serveParticipantChannel`      -> "refuses to listen" goes RED: an empty
//                                         token yields a live channel.sock
//   (b) delete `if (want.length < MIN_CHANNEL_TOKEN_CHARS) return …` in
//       `authoriseRequest`             -> "an empty expectation" goes RED:
//                                         authoriseRequest({token:""}, "") passes
//   (c) add "resolve" to PARTICIPANT_VERBS
//                                      -> "never reaches the runner" goes RED:
//                                         the spy is called for a resolve
//   (t) delete `if (!auth.ok) return refuse(…)` in the server's "end" handler
//                                      -> "a peer that found the socket" goes
//                                         RED: an untokened peer runs the CLI
//   (f) `channelRequestForArgs` matched by prefix instead of exact length
//                                      -> "an argv this file does not know" goes
//                                         RED: a 4-word propose becomes a request
//
// ── WHAT THIS FILE DOES NOT CLAIM ────────────────────────────────────────────
//
// It does not claim the channel is safe against a peer that HAS the token: a
// participant holding its own launch's token is supposed to be able to ask, and
// the allowlist — not the token — is what bounds it. It does not claim anything
// about the 0666 socket's reachability across uids, which cannot be measured
// without a second provisioned uid; the socket MODE is asserted in
// `a-socket-a-foreign-uid-cannot-reach-is-not-a-channel.test.js` and the uid is
// not. And it says nothing about `docs/FINDING-2026-08-25-…` — a verifier that
// executes participant code is a different boundary and still open.

import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

import { scratch } from "../helpers/scratch.js";
import {
  serveParticipantChannel,
  authoriseRequest,
  runViaChannel,
  channelRequestForArgs,
  encodeRequest,
  decodeResponse,
  CHANNEL_VERSION,
  MIN_CHANNEL_TOKEN_CHARS,
  PARTICIPANT_VERBS,
  REFUSED,
} from "../../src/participant-channel.js";

/** The module under attack, as a URL a child process can import. */
const MODULE_URL = new URL("../../src/participant-channel.js", import.meta.url).href;

/** A token that is exactly what a real launch would hand out: 32 bytes of hex. */
const GOOD = "a".repeat(64);

/** Every channel this file opened, closed once at the end whatever happened. */
const opened = [];
after(async () => {
  for (const ch of opened.splice(0)) {
    try { await ch.close(); } catch { /* already gone */ }
  }
});

/**
 * A real listening channel with a SPY where the stwin CLI would be.
 *
 * The spy is the whole instrument. `defaultChannelRunner` would spawn
 * `bin/stwin.js`, which needs a governed repo and a key, and whose failure is
 * indistinguishable from a refusal at the exit-code level. Replacing the RUNNER
 * — not the server, not the protocol, not the socket — keeps every line this
 * file is about under test while making "did the keyholder do work for this
 * peer?" a countable fact rather than an inference.
 */
async function serveWithSpy(opts = {}) {
  const calls = [];
  const ch = await serveParticipantChannel({
    repo: scratch("stwin-chan-repo-"),
    token: GOOD,
    dir: scratch("stwin-chan-dir-"),
    run: (argv) => {
      calls.push(argv);
      return { status: 0, stdout: "THE KEYHOLDER RAN THIS", stderr: "" };
    },
    ...opts,
  });
  opened.push(ch);
  return { ch, calls };
}

/**
 * Write raw bytes at the socket and read the answer back.
 *
 * Deliberately NOT `encodeRequest` and NOT `askSupervisorSync`: an adversary
 * writes whatever it likes, and a test that can only express well-formed
 * requests cannot express the attack. One request per connection, terminated by
 * a half-close, which is the protocol the server documents.
 */
function askRaw(socketPath, raw, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    const chunks = [];
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    let s;
    try { s = connect(socketPath); } catch { return done(""); }
    s.setTimeout(timeoutMs, () => { s.destroy(); done(""); });
    s.on("error", () => done(""));
    s.on("connect", () => s.end(raw));
    s.on("data", (b) => chunks.push(b));
    s.on("close", () => done(Buffer.concat(chunks).toString("utf8")));
  });
}

/**
 * `runViaChannel` IN A CHILD PROCESS, which is the only place it can be run.
 *
 * NOT tidiness — measured. `askSupervisorSync` is synchronous by design (its
 * caller is a PreToolUse hook, a short-lived process with no event loop to await
 * on), and it gets there with `spawnSync`, which BLOCKS the calling thread. A
 * server listening in the same process therefore never reaches its accept
 * callback, and the ask times out after 15s against a socket that is genuinely
 * listening. The first version of this file did exactly that and read as a
 * product defect; it is a harness defect, and the fix is to put the participant
 * where production puts it — in another process.
 *
 * The child is given ONLY the channel variables, so what it can reach is
 * entirely what the environment said, which is the property under test.
 */
function runViaChannelInChild(args, channelEnv, timeoutMs = 20_000) {
  const source = [
    `import { runViaChannel } from ${JSON.stringify(MODULE_URL)};`,
    "const args = JSON.parse(process.env.STWIN_TEST_ARGV);",
    "const r = runViaChannel(args, process.env);",
    "process.stdout.write(JSON.stringify({ result: r === null ? null : r }));",
  ].join("\n");

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      env: { ...channelEnv, STWIN_TEST_ARGV: JSON.stringify(args) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on("data", (b) => { out += b; });
    child.stderr.on("data", (b) => { err += b; });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      // Rule 5: a child that never ran and a child that answered `null` leave
      // the same empty stdout, and they are completely different facts.
      if (signal) return reject(new Error(`HARNESS FAILURE: the participant child was killed (${signal}) — ${err}`));
      if (code !== 0) return reject(new Error(`HARNESS FAILURE: the participant child exited ${code} — ${err}`));
      try { resolve(JSON.parse(out).result); } catch {
        reject(new Error(`HARNESS FAILURE: the participant child printed ${JSON.stringify(out)} — ${err}`));
      }
    });
  });
}

/** A well-formed envelope with whatever the caller wants inside it. */
const craft = (fields) => JSON.stringify({ v: CHANNEL_VERSION, id: "atk", ...fields });

describe("HARNESS — the wire carries a legitimate request all the way to the runner", () => {
  // Rule 5. If nothing ever reached the runner, every "the spy was not called"
  // below would pass for the wrong reason — and that is exactly the shape
  // `secret-custody.test.js` shipped: a green test over a CLI that never started.
  it("a tokened status request runs the CLI and returns its output", async () => {
    const { ch, calls } = await serveWithSpy();
    const answer = decodeResponse(await askRaw(ch.socketPath, craft({ verb: "status", token: GOOD })));

    assert.equal(answer.ok, true, "HARNESS FAILURE: the supervisor gave no readable answer");
    assert.equal(answer.status, 0);
    assert.equal(answer.stdout, "THE KEYHOLDER RAN THIS");
    assert.deepEqual(calls, [["status"]], "HARNESS FAILURE: the runner was never reached at all");
    assert.equal(ch.stats.served, 1);
    assert.equal(ch.stats.refused, 0);
  });

  it("a tokened propose reaches the runner as exactly three argv words", async () => {
    const { ch, calls } = await serveWithSpy();
    const spec = { kind: "file.write", path: "docs/x.md" };
    const answer = decodeResponse(await askRaw(ch.socketPath, craft({ verb: "propose", spec, token: GOOD })));

    assert.equal(answer.ok, true, "HARNESS FAILURE: no readable answer");
    assert.equal(calls.length, 1, "HARNESS FAILURE: the runner was never reached");
    assert.deepEqual(calls[0].slice(0, 2), ["effect", "propose"]);
    assert.equal(calls[0].length, 3, "the peer's spec must be one argv word, never several");
    assert.deepEqual(JSON.parse(calls[0][2]), spec);
  });
});

describe("(a) there is no code path that produces a listening socket with nothing to check against", () => {
  // The structural version of rule 13. "The authentication was forgotten" is
  // only possible if a channel can exist un-gated; the fix is that it cannot.
  it("refuses to listen at all when the token is absent, empty or too short", async () => {
    const tooShort = "x".repeat(MIN_CHANNEL_TOKEN_CHARS - 1);
    for (const token of ["", " ", "short", tooShort, null, 0, 12345, {}, [], true]) {
      const dir = scratch("stwin-chan-untokened-");
      let listened = null;
      let refusal = null;
      try {
        listened = await serveParticipantChannel({ repo: scratch("stwin-chan-repo-"), token, dir });
        opened.push(listened);
      } catch (err) {
        refusal = err;
      }

      const label = `token ${JSON.stringify(token)}`;
      assert.ok(refusal, `${label}: serveParticipantChannel LISTENED — an unauthenticated channel to the keyholder`);
      assert.match(refusal.message, /refuses to listen without a token/, label);
      // The observable that separates healthy from broken (rule 4): a broken
      // build does not merely fail to throw, it leaves a live socket on disk.
      assert.equal(
        existsSync(join(dir, "channel.sock")), false,
        `${label}: a socket exists in the directory a refused channel was handed`,
      );
    }
  });

  it("naming no token means a fresh random one, never no token", async () => {
    // The one legitimate way to omit it. `token` defaults to `newChannelToken()`,
    // so "the caller forgot" and "the caller asked for none" are different
    // inputs with different answers — which is the distinction rule 11 asks for.
    const ch = await serveParticipantChannel({
      repo: scratch("stwin-chan-repo-"),
      dir: scratch("stwin-chan-dir-"),
      run: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    opened.push(ch);
    assert.equal(typeof ch.token, "string");
    assert.ok(ch.token.length >= MIN_CHANNEL_TOKEN_CHARS, `default token is ${ch.token.length} chars`);
    assert.ok(existsSync(ch.socketPath), "the legitimate case must still listen");
  });
});

describe("(b) an empty expectation is a refusal, never a wildcard", () => {
  it("HARNESS — a matching token of full length authorises", () => {
    assert.equal(authoriseRequest({ token: GOOD }, GOOD).ok, true);
  });

  it("THE INPUT THAT WOULD MAKE THIS STOP BEING A CHECK: nothing to check against", () => {
    // Rule 11, named precisely. `""` is what an unset env var, a truncated
    // config read and a forgotten argument all produce. Under a naive
    // `got === want` this line PASSES — empty equals empty — and the boundary
    // ceases to exist rather than failing. It has to refuse.
    for (const expected of ["", null, undefined, 0, false, {}, [], "short", "x".repeat(MIN_CHANNEL_TOKEN_CHARS - 1)]) {
      const presented = typeof expected === "string" ? expected : "";
      const r = authoriseRequest({ token: presented }, expected);
      assert.equal(
        r.ok, false,
        `authoriseRequest AUTHORISED against expectation ${JSON.stringify(expected)} — anything goes`,
      );
      assert.equal(r.reason, REFUSED.BAD_TOKEN, JSON.stringify(expected));
    }
  });

  it("a request that carries no token is refused against a real expectation", () => {
    for (const request of [{}, { token: "" }, { token: null }, { token: undefined }, null, undefined]) {
      const r = authoriseRequest(request, GOOD);
      assert.equal(r.ok, false, `authorised a request with no token: ${JSON.stringify(request)}`);
      assert.equal(r.reason, REFUSED.BAD_TOKEN);
    }
  });

  it("a wrong token of the right length is refused without throwing", () => {
    // `timingSafeEqual` THROWS on unequal lengths, so the length branch above it
    // is load-bearing; this is the branch below it, where the lengths agree.
    const r = authoriseRequest({ token: "b".repeat(GOOD.length) }, GOOD);
    assert.equal(r.ok, false);
    assert.equal(r.reason, REFUSED.BAD_TOKEN);
  });
});

describe("(c) a verb outside the allowlist never reaches the runner", () => {
  it("THE ESCALATION, over the wire: resolve and approve are refused by name", async () => {
    const { ch, calls } = await serveWithSpy();

    // Every one of these would let the worker become the governor (§19). The
    // token is CORRECT on all of them: this is the authenticated participant
    // asking for something it may not have, which is the realistic case.
    for (const verb of ["resolve", "approve", "effect resolve", "settle", "close", "verdict", "key", "log", "run", "start", "abort", "init"]) {
      const answer = decodeResponse(await askRaw(ch.socketPath, craft({ verb, token: GOOD, spec: { kind: "x" } })));
      assert.equal(answer.ok, true, `no answer at all for ${verb}`);
      assert.notEqual(answer.status, 0, `the channel reported SUCCESS for "${verb}"`);
      assert.match(answer.stderr, new RegExp(REFUSED.FORBIDDEN_VERB), verb);
    }

    assert.deepEqual(
      calls, [],
      `the keyholder ran ${calls.length} command(s) for verbs outside ${PARTICIPANT_VERBS.join("/")}: ${JSON.stringify(calls)}`,
    );
    assert.equal(ch.stats.served, 0, "stats.served must not count a refusal");
  });

  it("the allowlist is a Set, so an Object.prototype name is not a verb", async () => {
    // The shape this repository has been bitten by before — see
    // `a-kind-that-shadows-object-prototype-still-hits-the-floor.test.js`. A
    // lookup written as `ALLOWED[verb]` says yes to every one of these.
    const { ch, calls } = await serveWithSpy();
    for (const verb of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      const answer = decodeResponse(await askRaw(ch.socketPath, craft({ verb, token: GOOD, spec: { kind: "x" } })));
      assert.notEqual(answer.status, 0, `"${verb}" was accepted as a verb`);
    }
    assert.deepEqual(calls, [], "a prototype name reached the keyholder's CLI");
  });

  it("a verb is matched exactly — not trimmed, not case-folded, not unwrapped", async () => {
    const { ch, calls } = await serveWithSpy();
    for (const verb of ["status ", " status", "STATUS", "Status", "status\n", "propose ", ["status"], { verb: "status" }, 1, null]) {
      const answer = decodeResponse(await askRaw(ch.socketPath, craft({ verb, token: GOOD, spec: { kind: "x" } })));
      assert.notEqual(answer.status, 0, `the channel accepted ${JSON.stringify(verb)} as a verb`);
    }
    assert.deepEqual(calls, [], `a near-miss verb reached the runner: ${JSON.stringify(calls)}`);
  });
});

describe("the token, over the wire — a peer that found the 0666 socket still cannot spend the keyholder's authority", () => {
  it("THE ATTACK: a well-formed request with no token, or the wrong one, runs nothing", async () => {
    const { ch, calls } = await serveWithSpy();

    const attempts = [
      ["no token field at all", craft({ verb: "status" })],
      ["an empty token", craft({ verb: "status", token: "" })],
      ["a wrong token of the right length", craft({ verb: "status", token: "b".repeat(GOOD.length) })],
      ["a token that is a prefix of the real one", craft({ verb: "status", token: GOOD.slice(0, -1) })],
      ["a non-string token", craft({ verb: "status", token: 1234 })],
      ["a propose with no token", craft({ verb: "propose", spec: { kind: "file.write", path: "x" } })],
    ];

    for (const [what, raw] of attempts) {
      const answer = decodeResponse(await askRaw(ch.socketPath, raw));
      assert.equal(answer.ok, true, `${what}: the supervisor did not answer`);
      assert.notEqual(answer.status, 0, `${what}: the channel reported SUCCESS to an unauthenticated peer`);
      assert.match(answer.stderr, new RegExp(REFUSED.BAD_TOKEN), what);
    }

    // The fact that matters. Not "the peer got a non-zero status" — the peer got
    // NO WORK DONE ON ITS BEHALF by the process holding the ledger key.
    assert.deepEqual(
      calls, [],
      `the keyholder ran ${calls.length} command(s) for a peer that never proved who it was: ${JSON.stringify(calls)}`,
    );
    assert.equal(ch.stats.served, 0);
    assert.equal(ch.stats.refused, attempts.length);
    assert.equal(ch.stats.lastRefusal, REFUSED.BAD_TOKEN);
  });

  it("authentication happens before the work, not beside it", async () => {
    // A propose carrying a large spec and no token must cost the supervisor a
    // parse and nothing else. If the runner ran first and the token were checked
    // on the way out, the effect would already be in flight.
    const { ch, calls } = await serveWithSpy();
    const spec = { kind: "file.write", path: "x", pad: "p".repeat(4096) };
    const answer = decodeResponse(await askRaw(ch.socketPath, craft({ verb: "propose", spec })));
    assert.notEqual(answer.status, 0);
    assert.deepEqual(calls, [], "the keyholder did the work first and asked who was asking afterwards");
  });
});

describe("(f) no channel is neither a refusal nor a pass — the caller falls back", () => {
  it("returns null, so `runViaChannel(args) ?? spawnSync(...)` keeps the old path", () => {
    // Three outcomes, and collapsing "there is no channel here" into either of
    // the other two is how a fallback becomes a bypass or a working setup
    // becomes a wall. `null` is what the `??` in the call site reads.
    for (const [what, env] of [
      ["an empty environment", {}],
      ["a socket with no token", { STWIN_PARTICIPANT_CHANNEL: "/tmp/x.sock" }],
      ["a token with no socket", { STWIN_PARTICIPANT_CHANNEL_TOKEN: GOOD }],
      ["a token too short to be a secret", { STWIN_PARTICIPANT_CHANNEL: "/tmp/x.sock", STWIN_PARTICIPANT_CHANNEL_TOKEN: "short" }],
      ["an empty socket path", { STWIN_PARTICIPANT_CHANNEL: "   ", STWIN_PARTICIPANT_CHANNEL_TOKEN: GOOD }],
    ]) {
      assert.equal(runViaChannel(["status"], env), null, `${what}: runViaChannel did not fall back`);
    }
  });

  it("an argv this file does not know how to ask for is a fallback, not a guess", async () => {
    const { ch } = await serveWithSpy();
    const env = { STWIN_PARTICIPANT_CHANNEL: ch.socketPath, STWIN_PARTICIPANT_CHANNEL_TOKEN: GOOD };

    // A LIVE channel, so `null` here is about the ARGV and nothing else.
    for (const args of [
      ["effect", "resolve", "e1"],
      ["log"],
      ["status", "--json"],
      ["effect", "propose", "{}", "--force"],
      ["effect", "propose"],
      ["effect", "propose", "not json"],
      ["effect", "propose", "[]"],
      ["effect", "propose", "null"],
      [],
      ["Status"],
    ]) {
      assert.equal(
        runViaChannel(args, env), null,
        `runViaChannel built a request for ${JSON.stringify(args)} instead of falling back`,
      );
      assert.equal(channelRequestForArgs(args), null, JSON.stringify(args));
    }
  });

  it("HARNESS — with a live channel and an argv it DOES know, it asks for real", async () => {
    // Rule 5 again, and the one test here that runs the WHOLE stack: a separate
    // participant process, `askSupervisorSync`, the one-shot client re-entering
    // `participant-channel.js` under `spawnSync`, the real unix socket, the
    // server's decode/authorise/argvFor, and the runner.
    const { ch, calls } = await serveWithSpy();
    const r = await runViaChannelInChild(["status"], {
      STWIN_PARTICIPANT_CHANNEL: ch.socketPath,
      STWIN_PARTICIPANT_CHANNEL_TOKEN: GOOD,
    });

    assert.ok(r, "HARNESS FAILURE: runViaChannel fell back over a live channel");
    assert.equal(r.viaChannel, true);
    assert.equal(r.status, 0, `HARNESS FAILURE: ${r.stderr}`);
    assert.equal(r.stdout, "THE KEYHOLDER RAN THIS");
    assert.deepEqual(calls, [["status"]]);
  });

  it("A DEAD SUPERVISOR IS A NON-ZERO STATUS THAT NAMES THE SOCKET — not null, and never a pass", () => {
    // NOTE, because the handoff describing this mechanism said `null` here and
    // the code does something better: an address that is configured but
    // unreachable is NOT a fallback. Falling back would be wrong — the launch
    // was told a supervisor exists, so silence means the ask FAILED, and the
    // hook that called this is deciding whether a tool call runs. It fails
    // closed and says where it was looking.
    const dead = join(scratch("stwin-chan-dead-"), "channel.sock");
    assert.equal(existsSync(dead), false, "HARNESS: this socket must not exist");

    const r = runViaChannel(["status"], {
      STWIN_PARTICIPANT_CHANNEL: dead,
      STWIN_PARTICIPANT_CHANNEL_TOKEN: GOOD,
    });
    assert.notEqual(r, null, "a configured-but-dead channel must not read as 'no channel'");
    assert.notEqual(r.status, 0, "an unreachable supervisor answered SUCCESS");
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /not listening/);
    assert.ok(r.stderr.includes(dead), "the refusal must name the socket it could not reach (rule 7)");
  });

  it("a socket that exists but never answers is a non-zero status, not a hang and not a pass", async () => {
    // A file where a socket should be: `connect` fails with ENOTSOCK. The
    // fail-closed decision lives in `decodeResponse("")`, and this is the path
    // that proves it does not depend on the connect error being any one thing.
    const dir = scratch("stwin-chan-notasock-");
    const { writeFileSync } = await import("node:fs");
    const fake = join(dir, "channel.sock");
    writeFileSync(fake, "not a socket");
    assert.ok(statSync(fake).isFile(), "HARNESS: this must be a plain file");

    const r = runViaChannel(["status"], {
      STWIN_PARTICIPANT_CHANNEL: fake,
      STWIN_PARTICIPANT_CHANNEL_TOKEN: GOOD,
    });
    assert.notEqual(r, null);
    assert.notEqual(r.status, 0, "a peer that is not a supervisor answered SUCCESS");
  });

  it("the participant side cannot forge an argv word into the supervisor's command", async () => {
    // `encodeRequest` puts the token in the PAYLOAD and the spec inside one JSON
    // string; `argvFor` builds the argv from the VERB. So a spec full of flags
    // arrives as data. Checked at the runner, which is where it would show.
    const { ch, calls } = await serveWithSpy();
    const hostile = { kind: "file.write", path: "x", note: "--approve; rm -rf /" };

    const r = await runViaChannelInChild(["effect", "propose", JSON.stringify(hostile)], {
      STWIN_PARTICIPANT_CHANNEL: ch.socketPath,
      STWIN_PARTICIPANT_CHANNEL_TOKEN: GOOD,
    });
    assert.ok(r, "HARNESS FAILURE: the propose fell back instead of being asked");
    assert.equal(calls.length, 1, `HARNESS FAILURE: ${r.stderr}`);
    assert.equal(calls[0].length, 3, `the peer contributed argv words: ${JSON.stringify(calls[0])}`);
    assert.deepEqual(calls[0].slice(0, 2), ["effect", "propose"]);
    assert.equal(JSON.parse(calls[0][2]).note, hostile.note);
    // And the token never appears in the argv the supervisor runs — argv is
    // world-readable through `ps`.
    assert.ok(!calls[0].join(" ").includes(GOOD), "the channel token reached an argv word");
    // Nor in the encoded request's argv-shaped fields.
    assert.ok(JSON.parse(encodeRequest({ id: "x", verb: "status", token: GOOD })).token === GOOD);
  });
});
