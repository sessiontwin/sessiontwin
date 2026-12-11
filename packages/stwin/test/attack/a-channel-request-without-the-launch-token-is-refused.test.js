// A CHANNEL REQUEST WITHOUT THE LAUNCH TOKEN IS REFUSED.
//
// `serveParticipantChannel` (src/participant-channel.js) is the one boundary
// between an untrusted participant and the supervisor process that holds the
// ledger signing key. The socket is 0666 inside an 0711 directory — a foreign
// uid has to be able to connect — so the per-launch token is the whole
// defence: "the defence is the secret rather than the path". Rule 11: name the
// input that makes this stop being a check — here, any token at all — and make
// that input refuse.
//
// ── WHAT THIS FILE ADDS, AND WHAT IT DOES NOT ────────────────────────────────
//
// Wrong tokens on the raw socket are ALREADY attacked by
// an-unauthenticated-peer-never-reaches-the-keyholders-cli.test.js (no token,
// empty, wrong bytes at the right length, one char short, non-string, propose
// with no token; runner calls [], stats.refused, BAD_TOKEN, served 0). That
// file is red when the `authoriseRequest` call is deleted or made to return ok,
// so those two refactors were caught before this file existed. This file adds
// only two things:
//   1. the same refusals sent through the REAL CLIENT, `askSupervisorSync`,
//      from a child process — the path the participant's hook takes;
//   2. the 31/32-character token floor, for both `authoriseRequest` and
//      `serveParticipantChannel`. Measured 2026-10-11 on 13b75fc: with
//      MIN_CHANNEL_TOKEN_CHARS lowered from 32 to 16, the raw-socket file
//      above stays green (19 pass, 0 fail) and this file goes red
//      ("serveParticipantChannel will not listen on a short token").
//
// The distinguishing observable (rule 4) is the SUPERVISOR'S RUNNER CALL LIST,
// not the response text: a refusal message could be printed after the work was
// already done. Each attack asserts the runner was never called, and a control
// with the real token asserts it runs exactly once, so the suite cannot pass by
// refusing everything.
//
// The request is sent from a CHILD PROCESS through the real `askSupervisorSync`
// — the call the participant's hook makes. In-process it would deadlock:
// `askSupervisorSync` is a `spawnSync`, which blocks the very event loop the
// server is listening on.
//
// ── WHAT EACH TEST IS RED AGAINST (each mutation applied ALONE to the working
//    tree, run, and restored byte-identical — `src/` is not this file's to edit)
//
//   delete `if (!auth.ok) return refuse(...)` in serveParticipantChannel
//   (src/participant-channel.js:603)
//        -> the three attacks RED: the runner is called with ["status"]
//   make `authoriseRequest` `return { ok: true, ... }` at its top
//        -> the three attacks RED, and both unit refusals of a short or empty
//           expected token RED
//   lower `MIN_CHANNEL_TOKEN_CHARS` from 32 to 16
//        -> "serveParticipantChannel will not listen on a short token" RED
//           (the raw-socket file named above stays green under this one)
//
// ── WHAT THIS FILE DOES NOT CLAIM ────────────────────────────────────────────
//
// Same uid only. Nothing here measures a foreign-uid participant (that is
// a-socket-a-foreign-uid-cannot-reach-is-not-a-channel.test.js), and nothing
// here measures that the comparison is constant-time — `timingSafeEqual` is
// read in the source, not timed. A token leaked through the participant's own
// environment is a different question (an-inherited-channel-address-is-
// another-missions-supervisor.test.js).

import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

import { scratch } from "../helpers/scratch.js";
import {
  authoriseRequest,
  serveParticipantChannel,
  MIN_CHANNEL_TOKEN_CHARS,
  REFUSED,
} from "../../src/participant-channel.js";

const CHANNEL_SRC = fileURLToPath(new URL("../../src/participant-channel.js", import.meta.url));

/** Rule 8: delete only what we created, and delete all of it. */
const opened = [];
const made = [];
after(async () => {
  for (const ch of opened.splice(0)) {
    try { await ch.close(); } catch { /* already gone */ }
  }
  for (const d of made.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* already gone */ }
  }
});

/**
 * A short private directory under /tmp. A unix socket path is capped near 104
 * bytes on macOS, and `os.tmpdir()` there is already half of that.
 */
function shortDir(prefix) {
  const d = mkdtempSync(join("/tmp", prefix));
  made.push(d);
  return d;
}

/** A temp HOME for every child, so nothing reads the real ~/.stwin. */
const HOME = shortDir("stwin-chtok-home-");

/**
 * Ask the channel from a separate process through the real `askSupervisorSync`.
 * The token travels on stdin, as the real client sends it, never in argv.
 */
function askFromChild({ socketPath, token }) {
  const script = `
    import { askSupervisorSync } from ${JSON.stringify(pathToFileURL(CHANNEL_SRC).href)};
    let raw = "";
    process.stdin.on("data", (b) => { raw += b; });
    process.stdin.on("end", () => {
      const q = JSON.parse(raw);
      const r = askSupervisorSync({ socketPath: q.socketPath, token: q.token, verb: "status", timeoutMs: 10000 });
      process.stdout.write(JSON.stringify(r));
    });
  `;
  return new Promise((res, rej) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { PATH: process.env.PATH, HOME, TMPDIR: HOME },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (b) => { out += b; });
    child.stderr.on("data", (b) => { err += b; });
    child.on("error", rej);
    child.on("close", (code) => {
      if (code !== 0) return rej(new Error(`HARNESS FAILURE: the asking child exited ${code}: ${err}`));
      try { res(JSON.parse(out)); } catch { rej(new Error(`HARNESS FAILURE: child printed ${JSON.stringify(out)} / ${err}`)); }
    });
    child.stdin.end(JSON.stringify({ socketPath, token }));
  });
}

/** A live channel whose runner only counts. It never runs the stwin CLI. */
async function liveChannel() {
  const calls = [];
  const countingRunner = (argv) => {
    calls.push(argv);
    return { status: 0, stdout: "RAN", stderr: "" };
  };
  const dir = shortDir("stwin-chtok-");
  // `close()` removes `dir`; it is also in `made` in case a test throws first.
  const ch = await serveParticipantChannel({
    repo: scratch("stwin-chtok-repo-"),
    dir,
    run: countingRunner,
  });
  opened.push(ch);
  return { ch, calls };
}

/** Same length as `t`, last byte changed — the bytes are the secret, not the length. */
function sameLengthWrongBytes(t) {
  const last = t.at(-1) === "0" ? "1" : "0";
  return t.slice(0, -1) + last;
}

describe("a request with anything but the launch token never reaches the runner", () => {
  const attacks = [
    ["a right-length token with the wrong bytes", (t) => sameLengthWrongBytes(t)],
    ["no token at all", () => null],
    ["a token of a different length", (t) => t + "0"],
  ];

  for (const [name, forge] of attacks) {
    it(`THE ATTACK: ${name}`, async () => {
      const { ch, calls } = await liveChannel();
      try {
        assert.ok(existsSync(ch.socketPath), "HARNESS FAILURE: nothing is listening");
        assert.ok(ch.token.length >= MIN_CHANNEL_TOKEN_CHARS, "HARNESS FAILURE: the default token is short");
        const forged = forge(ch.token);
        assert.notEqual(forged, ch.token, "HARNESS FAILURE: the forged token is the real one");
        const before = ch.stats.refused;

        const r = await askFromChild({ socketPath: ch.socketPath, token: forged });

        assert.notEqual(r.status, 0, `a forged request was answered with status ${r.status}`);
        assert.ok(
          String(r.stderr).startsWith(REFUSED.BAD_TOKEN),
          `the refusal does not name the token: ${JSON.stringify(r.stderr)}`,
        );
        assert.deepEqual(calls, [], "the supervisor ran a command for a request it could not authenticate");
        assert.equal(ch.stats.refused, before + 1, "the refusal was not counted");
        assert.equal(ch.stats.lastRefusal, REFUSED.BAD_TOKEN);
        assert.equal(ch.stats.served, 0, "a forged request was counted as served");
      } finally {
        await ch.close();
      }
    });
  }

  it("THE CONTROL: the launch token runs exactly once", async () => {
    const { ch, calls } = await liveChannel();
    try {
      const r = await askFromChild({ socketPath: ch.socketPath, token: ch.token });
      assert.equal(r.status, 0, `the real token was refused: ${r.stderr}`);
      assert.equal(r.stdout, "RAN");
      assert.deepEqual(calls, [["status"]], "the real token did not run exactly once");
      assert.equal(ch.stats.refused, 0);
      assert.equal(ch.stats.served, 1);
    } finally {
      await ch.close();
    }
  });
});

describe("authoriseRequest: an empty or short expectation is a refusal, not a wildcard", () => {
  it("an empty expected token refuses, even an empty request token", () => {
    for (const expected of ["", undefined, null]) {
      const r = authoriseRequest({ token: "" }, expected);
      assert.equal(r.ok, false, `expected=${JSON.stringify(expected)} authorised an empty token`);
      assert.equal(r.reason, REFUSED.BAD_TOKEN);
    }
  });

  it("a short expected token refuses even when the request matches it exactly", () => {
    const short = "s".repeat(MIN_CHANNEL_TOKEN_CHARS - 1);
    const r = authoriseRequest({ token: short }, short);
    assert.equal(r.ok, false, "a 31-char shared secret was accepted");
    assert.equal(r.reason, REFUSED.BAD_TOKEN);
  });

  it("THE CONTROL: a matching token at the floor is authorised", () => {
    const t = "k".repeat(MIN_CHANNEL_TOKEN_CHARS);
    assert.deepEqual(authoriseRequest({ token: t }, t), { ok: true, reason: null, error: null });
  });
});

describe("serveParticipantChannel will not listen on a short token", () => {
  it("a 31-character token is rejected, and nothing is left listening", async () => {
    assert.equal(MIN_CHANNEL_TOKEN_CHARS, 32, "HARNESS FAILURE: the floor this test names moved");
    const dir = shortDir("stwin-chtok-short-");
    let ch = null;
    await assert.rejects(
      async () => {
        ch = await serveParticipantChannel({
          repo: scratch("stwin-chtok-repo-"),
          dir,
          token: "t".repeat(31),
          run: () => { throw new Error("must never run"); },
        });
      },
      /at least 32/,
    );
    if (ch) opened.push(ch);
    assert.equal(existsSync(join(dir, "channel.sock")), false, "a socket was bound for a 31-char token");
  });

  it("THE CONTROL: a 32-character token listens", async () => {
    const ch = await serveParticipantChannel({
      repo: scratch("stwin-chtok-repo-"),
      dir: shortDir("stwin-chtok-32-"),
      token: "t".repeat(32),
      run: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    try {
      assert.ok(existsSync(ch.socketPath));
    } finally {
      await ch.close();
    }
  });
});
