// Can Cursor run under participant isolation? Asked, and answered either way.
//
// The first governed Cursor mission (2026-08-11) ran with
// `STWIN_PARTICIPANT_SAME_UID=1`, because launching it as `stwin-agent` failed:
//
//     sudo: unable to execute <home>/.local/bin/cursor-agent:
//     Permission denied
//
// The supervisor called that unretryable, which was correct, and the artefact
// says isolation is not part of what the run proves, which is also correct. But
// "it failed" and "it cannot" are different facts, and the runtime shipped the
// first while a reader would take it for the second. So it was measured.
//
// WHAT THE MEASUREMENT FOUND, 2026-08-11 on the operator's machine:
//
//   1. The blocker is one directory mode, and it is not Cursor's. The operator
//      home is `drwxr-x---  <operator>:staff` and `stwin-agent` is not in
//      `staff`, so uid 502 has no traverse bit on it and NOTHING beneath it is
//      reachable. The cursor-agent install is 0755 the whole way down to a 0755
//      binary. The default installer put the program inside the one directory
//      the isolation boundary is drawn around.
//   2. The binary runs fine as the isolated uid. Copied outside the operator's
//      home, `sudo -n -u stwin-agent -- cursor-agent --version` printed
//      `2026.08.04-aaa8809`.
//   3. A governed isolated MISSION still cannot be run, for a reason relocating
//      the binary does not touch: as uid 502, `cursor-agent status` answers
//      "Not logged in". Cursor authenticates per OS user and the isolated
//      account has no credentials.
//
// The obvious one-line fix for (1) — widen the operator's home — is the wrong
// one and this file exists partly to say so. `~/.stwin/keys` holds the ledger
// HMAC key, and `participant-isolate.js`'s threat model is that the participant
// cannot read it. Making the home traversable so the participant can reach the
// binary dissolves the boundary in the act of satisfying it. The fix is a
// system-wide install location.
//
// So: ACHIEVABLE, NOT ACHIEVED.
//
// This file re-measures rather than asserting the numbers above, because those
// numbers are true of one laptop and this suite runs elsewhere. What it ASSERTS
// is the thing that must hold on every machine: that nothing in this repository
// claims isolated Cursor is proven. If somebody provisions the login and gets
// the run, this goes green by having the evidence, not by being edited.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ADAPTERS, observationPath } from "../../src/participant.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cursor = () => DEFAULT_ADAPTERS.find((a) => a.id === "cursor");

/** Best-effort, never-throwing probe. A measurement that can hang the suite is
 *  not a measurement anyone will keep. */
function probe(cmd, args, timeout = 20_000) {
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout, cwd: "/" });
    return { ok: r.status === 0, status: r.status, out: `${r.stdout || ""}${r.stderr || ""}`.trim() };
  } catch (err) {
    return { ok: false, status: null, out: String(err?.message || err) };
  }
}

describe("can Cursor run isolated", () => {
  // ── THE INVARIANT ─────────────────────────────────────────────────────────
  // True on every machine, and the only thing here that is asserted rather than
  // recorded: the repository must not claim isolated Cursor is proven, because
  // no run has ever established it.
  test("nothing in this repository claims isolated Cursor is proven", () => {
    const a = cursor();
    assert.ok(a, "the cursor adapter vanished");

    // The descriptor a reader meets must carry the limit, not bury it in an
    // artefact. `unproven` can legitimately be cleared by evidence of a GOVERNED
    // run — it is not the isolation marker and must not be pressed into service
    // as one, which is why this asks the description instead.
    assert.match(a.description, /ISOLATION IS NOT COVERED/,
      "the cursor adapter stopped disclosing that isolation is uncovered");

    // And the artefact must keep saying so too. If a future isolated run
    // happens, this string is what gets rewritten — from evidence.
    const artefact = observationPath(REPO, "cursor");
    if (existsSync(artefact)) {
      const o = JSON.parse(readFileSync(artefact, "utf8"));
      assert.match(String(o.note || ""), /[Ii]solation/,
        "the observation stopped disclosing that it was recorded same-uid");
      assert.equal(o.isolated === true, false,
        "an observation declared itself isolated; no isolated Cursor run has ever been performed");
    }
  });

  // ── THE MEASUREMENT ───────────────────────────────────────────────────────
  // Recorded either way, in the idiom of "this machine's answer today". None of
  // these assert a value that depends on the host: a CI box with no
  // `stwin-agent`, no `sudo -n`, and no Cursor installed must stay green, and it
  // must stay green by SKIPPING, never by concluding.
  test("this machine's answer today, recorded either way", (t) => {
    const which = probe("/usr/bin/which", ["cursor-agent"]);
    if (!which.ok || !which.out) {
      t.diagnostic("cursor-agent is not on PATH — isolation is unmeasurable here");
      return;
    }
    const bin = which.out.split("\n")[0].trim();

    const sudo = probe("/usr/bin/sudo", ["-n", "-u", "stwin-agent", "--", "/usr/bin/true"]);
    if (!sudo.ok) {
      t.diagnostic(`no passwordless stwin-agent on this host (${sudo.out || sudo.status}) — isolation is unmeasurable here`);
      return;
    }

    // Can the participant uid execute the program where it actually lives?
    const reach = probe("/usr/bin/sudo", ["-n", "-u", "stwin-agent", "--", "/bin/test", "-x", bin]);
    t.diagnostic(`participant uid can exec ${bin}: ${reach.ok}`);

    if (!reach.ok) {
      // Then find out WHY, because "Cursor cannot be isolated" and "the binary
      // is inside a 0750 home" are different products. Walk up to the first
      // directory the participant uid cannot traverse and name it.
      let blocker = null;
      for (let d = dirname(bin); d && d !== "/"; d = dirname(d)) {
        if (!probe("/usr/bin/sudo", ["-n", "-u", "stwin-agent", "--", "/bin/test", "-x", d]).ok) blocker = d;
      }
      if (blocker) {
        let mode = "?";
        try { mode = (statSync(blocker).mode & 0o777).toString(8); } catch { /* unreadable */ }
        t.diagnostic(`blocked at ${blocker} (mode ${mode}) — a packaging/location problem, not a Cursor limit`);
        // The one thing worth asserting about the blocker: it is a directory
        // problem and not the binary's own permissions. If the binary itself
        // were non-executable, relocation would not be the fix.
        assert.ok(blocker !== bin, "the binary itself is not executable — relocation would not fix this");
      } else {
        t.diagnostic("the binary is unreachable but no traversal blocker was found — unexplained");
      }
      return;
    }

    // Reachable. Then the remaining question is credentials, which is the one
    // that decides whether a governed isolated mission is possible at all.
    const status = probe("/usr/bin/sudo", ["-n", "-u", "stwin-agent", "--", bin, "status"], 30_000);
    t.diagnostic(`cursor-agent status as the participant uid: ${JSON.stringify(status.out.slice(0, 200))}`);
    if (/not logged in/i.test(status.out)) {
      t.diagnostic("the isolated account has no Cursor credentials — a governed isolated mission is still not possible");
    }
  });

  // ── AND THE BOUNDARY IT MUST NOT BUY ─────────────────────────────────────
  test("the operator's key directory is never what gets opened up", () => {
    // The wrong fix, refused in advance. Isolation exists so the participant
    // cannot read `~/.stwin/keys`; making the operator home traversable to
    // reach a binary inside it would satisfy the launch and destroy the reason
    // for the launch. Nothing in this repository may recommend it.
    const src = join(REPO, "src");
    for (const f of ["participant.js", "participant-isolate.js"]) {
      const text = readFileSync(join(src, f), "utf8");
      assert.doesNotMatch(text, /chmod\s+(-R\s+)?(a\+rx|755|0755|o\+rx)\s+[^\n]*\$?HOME/i,
        `${f} suggests widening the operator home, which is the boundary itself`);
    }
  });
});
