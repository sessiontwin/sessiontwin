// A SOCKET A FOREIGN UID CANNOT REACH IS NOT A CHANNEL.
//
// `src/participant-channel.js` exists for exactly one configuration: the
// participant runs as a DIFFERENT OS user, cannot read the founder's
// `~/.stwin/keys/ledger-hmac`, and therefore has to ask. If the socket it must
// ask through is somewhere that user cannot reach, the mechanism is a no-op in
// the only posture it was built for — and it fails the way the last one failed,
// silently, as an `existsSync` that answers false about a file that is there.
//
// That is not hypothetical. It is the `product-check` P3 defect written up at
// `src/participant.js`: the brief WAS on disk, 2507 bytes of it, and
// `existsSync(STWIN_BRIEF)` said no, because the path ran through a directory
// the participant user was not allowed to traverse. A socket under `os.tmpdir()`
// reproduces that exactly, and this file measures the mode that makes it true
// rather than asserting the folklore.
//
// So there are two ways to get this wrong and they pull in opposite directions:
//
//   TOO TIGHT   `os.tmpdir()` on macOS is `TMPDIR`, a PER-USER directory at
//               mode 0700. Nobody but the founder can traverse it. The channel
//               silently serves nobody, and every tool call is refused with an
//               error about the ledger.
//   TOO LOOSE   a world-LISTABLE directory (0755, 0777) lets any process on the
//               machine enumerate every live mission's socket. The socket itself
//               is 0666 — it has to be, cross-uid `connect` needs write — so
//               discovery is most of the attack. The token is the rest.
//
// 0711 is the answer to both: traversable by a process that was TOLD the path,
// not listable by one that was not. This file asserts that number, and asserts
// it under a hostile umask, because `mkdirSync`'s mode argument is masked by
// umask and the `chmodSync` line after it is the only thing that survives one.
//
// ── WHAT EACH TEST IS RED AGAINST (each mutation applied ALONE, rule 2, to a
//    copy of this package outside the repository — `src/` is not this file's
//    to edit) ─────────────────────────────────────────────────────────────────
//
//   `channelRoot` returns `tmpdir()` instead of "/tmp"
//        -> "the root is reachable by a process that is not the founder" RED
//   the `chmodSync(dir, 0o711)` line in `makeChannelDir` deleted
//        -> "under a hostile umask" RED (the dir comes out 0700)
//   `chmodSync(dir, 0o755)` — the plausible "make it readable" edit
//        -> "0711, exactly" and "on a real listening channel" RED
//   the directory name made predictable (`stwin-channel-${process.pid}`)
//        -> "the path is a secret too" RED
//
// ── THE MUTATION THAT SURVIVED, AND WHY IT IS NOT A GAP HERE (rule 10) ───────
//
// `mkdirSync(dir, { recursive: true, mode: 0o755 })` — changing the mkdir mode
// and NOTHING else — left all 34 tests green. That is an equivalent mutant, not
// a hole: the `chmodSync(dir, 0o711)` on the next line runs unconditionally and
// overwrites the result, so no observable differs.
//
// What it does leave is worth naming rather than testing. That chmod is wrapped
// in `try { … } catch { }` — a swallowed exception, which is AUDIT F15's shape
// and rule 11's list — so if it ever fails, the mkdir mode masked by the
// prevailing umask IS the mode the channel directory keeps. The two numbers are
// therefore a pair that must agree, and today they do (0711 and 0711). A
// divergence between them is invisible to every behavioural test in this suite,
// including these, because it only shows on a chmod failure this harness cannot
// provoke without root. Stated here rather than asserted, because an assertion
// that cannot fail is the thing this directory exists to refuse.
//
// ── WHAT THIS FILE DOES NOT CLAIM ────────────────────────────────────────────
//
// It does not prove a foreign uid can actually connect. That needs a second
// provisioned OS user, which `npm test` does not have and must not create; what
// is asserted here are the MODES, which are the necessary condition, and the
// posture note in `test/attack/the-isolation-posture-does-not-oversell-itself.test.js`
// is what keeps the product from claiming more than that. It also does not
// re-prove that `STWIN_CHANNEL_DIR` is stripped from a participant-supplied
// environment — that is
// `test/attack/a-control-the-runtime-reads-is-on-the-list-that-strips-it.test.js`,
// which caught the name on the first run after the transport landed.

import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { statSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

import { scratch } from "../helpers/scratch.js";
import {
  channelRoot,
  makeChannelDir,
  serveParticipantChannel,
} from "../../src/participant-channel.js";

/** Rule 8: delete only what we created, and delete all of it. */
const made = [];
const opened = [];
after(async () => {
  for (const ch of opened.splice(0)) {
    try { await ch.close(); } catch { /* already gone */ }
  }
  for (const d of made.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* already gone */ }
  }
});

/** `makeChannelDir`, remembered so it does not leak into /tmp. */
function mine(env = {}) {
  const d = makeChannelDir(env);
  made.push(d);
  return d;
}

const mode = (p) => statSync(p).mode & 0o777;
const oct = (m) => `0${m.toString(8)}`;

/** Can a process that is not the owner walk THROUGH this directory? */
const othersMayTraverse = (m) => Boolean(m & 0o001);
/** Can a process that is not the owner LIST this directory's contents? */
const othersMayList = (m) => Boolean(m & 0o004);

describe("the socket root is somewhere a process that is not the founder can reach", () => {
  it("MEASURED FIRST — on this machine, os.tmpdir() is the trap", () => {
    // Not an assertion about the product. A measurement of the condition the
    // product's choice answers to, taken here so the reason for `/tmp` is in
    // the record instead of in a docblock. On a Linux box where TMPDIR is
    // /tmp this is 0777 and the two branches agree; on macOS they do not, and
    // the whole point is that the code must be right on both.
    const m = mode(tmpdir());
    if (!othersMayTraverse(m)) {
      assert.ok(true, `os.tmpdir() is ${oct(m)} — a socket placed there is unreachable by a foreign uid`);
    } else {
      assert.ok(true, `os.tmpdir() is ${oct(m)} on this machine — traversable, so the two roots agree here`);
    }
  });

  it("THE PROPERTY: the chosen root is traversable by somebody other than its owner", () => {
    const root = channelRoot({});
    assert.ok(existsSync(root), `channelRoot() returned ${root}, which does not exist`);
    const m = mode(root);
    assert.ok(
      othersMayTraverse(m),
      `channelRoot() chose ${root} at mode ${oct(m)} — a foreign-uid participant cannot traverse it, `
      + "so the channel would serve nobody and every tool call would be refused (product-check P3)",
    );
  });

  it("THE SIMPLIFICATION THIS MUST SURVIVE: it is not os.tmpdir() when os.tmpdir() is private", () => {
    // The one line in the file most likely to be "tidied" into `tmpdir()`.
    const root = channelRoot({});
    const tmp = tmpdir();
    if (othersMayTraverse(mode(tmp))) return; // they may legitimately be the same path
    assert.notEqual(root, tmp, "channelRoot() is os.tmpdir(), which is 0700 and private to one user");
    assert.ok(
      !(root + sep).startsWith(tmp + sep),
      `channelRoot() chose ${root}, which is INSIDE the 0700 ${tmp} — the mode of the leaf cannot fix the walk to it`,
    );
  });

  it("an operator may relocate the root, and that is the only thing that may", () => {
    // The override exists so a host without a usable /tmp is not stuck. It is
    // read out of the SUPERVISOR's environment; the participant cannot supply
    // it (see the sibling test named in the header).
    const elsewhere = scratch("stwin-chan-root-");
    assert.equal(channelRoot({ STWIN_CHANNEL_DIR: elsewhere }), elsewhere);
    assert.equal(channelRoot({ STWIN_CHANNEL_DIR: "   " }), channelRoot({}), "whitespace is not a relocation");
    assert.equal(channelRoot({ STWIN_CHANNEL_DIR: "" }), channelRoot({}));
    const d = makeChannelDir({ STWIN_CHANNEL_DIR: elsewhere });
    made.push(d);
    assert.equal(dirname(d), elsewhere);
  });
});

describe("the directory is traversable and NOT listable — 0711, exactly", () => {
  it("THE PROPERTY: 0711", () => {
    const d = mine();
    const m = mode(d);
    assert.equal(m, 0o711, `the channel directory is ${oct(m)}, not 0711`);
    assert.ok(othersMayTraverse(m), "a foreign uid cannot reach the socket");
    assert.ok(!othersMayList(m), `mode ${oct(m)} lets any process enumerate every live mission's socket`);
  });

  it("THE INPUT THAT WOULD MAKE THIS STOP BEING A MODE: a hostile umask", () => {
    // Rule 11. `mkdirSync`'s `mode` is masked by umask, so under 0077 the
    // directory comes out 0700 and the channel is unreachable — the TOO TIGHT
    // failure, arrived at without anyone editing the number. The `chmodSync`
    // line after the `mkdirSync` is the only thing that survives it, and this
    // is the only test in the suite that can see whether it is there.
    const previous = process.umask(0o077);
    let m;
    try {
      m = mode(mine());
    } finally {
      process.umask(previous);
    }
    assert.equal(m, 0o711, `under umask 0077 the channel directory came out ${oct(m)} — the chmod is missing`);
  });

  it("a permissive umask does not widen it either", () => {
    const previous = process.umask(0o000);
    let m;
    try {
      m = mode(mine());
    } finally {
      process.umask(previous);
    }
    assert.equal(m, 0o711, `under umask 0000 the channel directory came out ${oct(m)}`);
  });

  it("the path is a secret too — 0711 buys nothing if the name is guessable", () => {
    // Non-listable means an attacker must GUESS the directory. A predictable
    // name (pid, mission id, timestamp) makes the mode decorative, which is the
    // same class as a check that ceased to exist.
    const names = [mine(), mine(), mine(), mine()].map((d) => basename(d));
    assert.equal(new Set(names).size, names.length, `channel directory names repeat: ${names.join(", ")}`);
    for (const n of names) {
      const suffix = n.replace(/^stwin-channel-/, "");
      assert.match(suffix, /^[0-9a-f]{16,}$/, `"${n}" is not an unguessable name`);
      assert.notEqual(suffix, String(process.pid), "the directory name is the pid");
    }
  });
});

describe("the socket inside it is 0666, and the directory is what makes that safe", () => {
  it("THE PROPERTY, on a real listening channel", async () => {
    const ch = await serveParticipantChannel({
      repo: scratch("stwin-chan-repo-"),
      token: "c".repeat(64),
      run: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    opened.push(ch);
    made.push(ch.dir);

    assert.ok(existsSync(ch.socketPath), "HARNESS FAILURE: nothing is listening");
    assert.equal(statSync(ch.socketPath).isSocket(), true);

    const sock = mode(ch.socketPath);
    const dir = mode(ch.dir);

    // 0666 is required, not sloppy: a foreign uid needs WRITE on a unix socket
    // to connect to it at all. It is also why the directory above must not be
    // listable, and why the token is the real defence.
    assert.equal(sock, 0o666, `the socket is ${oct(sock)} — a foreign uid cannot connect to it`);
    assert.equal(dir, 0o711, `the socket is ${oct(sock)} inside a ${oct(dir)} directory`);
    assert.equal(join(ch.dir, "channel.sock"), ch.socketPath);

    // And the pair, stated as the one sentence that has to stay true: anyone
    // may connect, so nothing but the token distinguishes the participant.
    assert.ok(
      !othersMayList(dir) && Boolean(sock & 0o002),
      "the socket is world-writable inside a listable directory — discovery plus connect, with only the token left",
    );
  });

  it("closing takes the socket AND the directory with it", async () => {
    // /tmp is shared and permanent. One dead 0711 directory per launch, forever,
    // is a leak on a path every uid can traverse.
    const ch = await serveParticipantChannel({
      repo: scratch("stwin-chan-repo-"),
      token: "d".repeat(64),
      run: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    made.push(ch.dir);
    const { dir, socketPath } = ch;
    assert.ok(existsSync(socketPath), "HARNESS FAILURE: nothing was listening to close");

    await ch.close();
    assert.equal(existsSync(socketPath), false, "the socket inode outlived the listener");
    assert.equal(existsSync(dir), false, `${dir} was left behind in a shared root`);
  });
});
