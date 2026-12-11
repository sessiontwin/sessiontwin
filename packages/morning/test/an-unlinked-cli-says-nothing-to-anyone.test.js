/**
 * "ZERO TELEMETRY IN THE CLI" WAS TRUE, MEASURED, AND UNPROTECTED.
 *
 * It is a line on the Anthropic-grade checklist (Product: "Zero telemetry in
 * CLI; opt-in for cloud only") and an audit on 2026-08-24 confirmed it holds:
 * doctor, usage, report and a full governed `demo` all made zero outbound calls
 * with an empty HOME — 29 processes armed across the stwin demo, none of them
 * saying anything to anyone.
 *
 * What did not exist was any way to KEEP it true. No README or SECURITY section
 * stated it, and no test failed if someone later added a phone-home to the
 * unlinked path. A property nothing guards is a property you find out you lost
 * from a customer.
 *
 * So this is the guard. It spies on four layers, not one — `fetch`, `http`/
 * `https`.request, raw `net.Socket.connect`, and `dns.lookup` — because patching
 * only `fetch` would miss a bare `https.request`, and patching only HTTP would
 * miss a raw socket.
 *
 * THE POSITIVE CONTROL IS NOT OPTIONAL. A silence test passes just as green when
 * the spy is broken as when the CLI is quiet, and those are opposite facts. So
 * one case deliberately LINKS the CLI to a dead endpoint and requires the spy to
 * see exactly that call. If the control ever goes quiet, every other assertion
 * in this file is worthless and one of them says so.
 *
 * What this does NOT claim: that a LINKED machine is silent. It is not, by
 * design — `morning link` is the opt-in, and the payloads carry mission data.
 * The claim is only that the opt-in is real: nothing leaves before the user opts in.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bin", "morning.js");
const SPY = join(ROOT, "test", "helpers", "netspy.cjs");

const made = [];
function scratchHome() {
  const d = mkdtempSync(join(tmpdir(), "morning-netspy-"));
  made.push(d);
  return d;
}

/* The spy is COPIED next to the scratch HOME before use.
 *
 * A checkout can live under "…/Mobile Documents/com~apple~CloudDocs/
 * projects/…" and NODE_OPTIONS splits on spaces: `--require` got
 * "/Users/founder/Library/Mobile" and the preload died with "Cannot find
 * module". Every silence assertion below then passed with no spy loaded at all —
 * which is precisely the failure the positive control exists to catch, and it
 * caught it on its first run. A tmpdir path has no spaces. */
function spyFor(home) {
  const dest = join(home, "netspy.cjs");
  copyFileSync(SPY, dest);
  return dest;
}
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

/* A fake `claude`, first on PATH. `doctor`'s executor-start probe runs `claude
 * auth status`, and the real CLI reads the founder's own Claude credential out of
 * the login keychain whatever HOME says — loop round 4 measured this file doing
 * it. Signed out, the way a fresh machine is. This file measures morning's own
 * outbound calls; the executor's are not morning's. */
const FAKE_CLAUDE_DIR = (() => {
  const d = scratchHome();
  writeFileSync(join(d, "claude"), `#!/bin/sh
[ "$1" = "--version" ] && { echo "0.0.0 (fake claude)"; exit 0; }
[ "$1" = "auth" ] && { echo '{"loggedIn":false}'; exit 1; }
exit 1
`, { mode: 0o755 });
  return d;
})();

/** Run one CLI command under the spy and return every outbound attempt it saw. */
function outboundDuring(args, { home = scratchHome(), linkTo = null } = {}) {
  if (linkTo) {
    mkdirSync(join(home, ".morning"), { recursive: true });
    writeFileSync(
      join(home, ".morning", "cloud.json"),
      // BOTH fields, deliberately: `isLinked()` (lib/cloud.js:818) wants a token
      // AND a workspace_id, so a config carrying only the token leaves the CLI
      // unlinked — and the "linked" control would then quietly measure an
      // unlinked run and prove nothing.
      JSON.stringify({
        token: "stwin_FAKE_NOT_A_REAL_TOKEN",
        workspace_id: "ws_fake_for_the_control",
        api_base: linkTo,
      }),
    );
  }
  const log = join(home, "netspy.log");
  writeFileSync(log, "");
  try {
    execFileSync(process.execPath, [CLI, ...args], {
      cwd: home,
      env: {
        ...process.env,
        PATH: `${FAKE_CLAUDE_DIR}:${process.env.PATH}`,
        HOME: home,
        NETSPY_LOG: log,
        NODE_OPTIONS: `--require ${spyFor(home)}`,
        MORNING_CREDENTIAL_STORE: "file",
      },
      stdio: "ignore",
      timeout: 90_000,
    });
  } catch {
    // A non-zero exit is fine and sometimes expected — `usage` against a dead
    // endpoint fails on purpose. What is being measured is what it TRIED to
    // reach, which the spy has already written down.
  }
  return (existsSync(log) ? readFileSync(log, "utf8") : "")
    .split("\n").map((l) => l.trim()).filter(Boolean);
}

describe("THE CONTROL — the spy can see a call, so silence means silence", () => {
  test("a LINKED cli reaching a dead endpoint is caught in the act", () => {
    // Port 9 is discard. Nothing is listening and nothing can be.
    const seen = outboundDuring(["usage"], { linkTo: "http://127.0.0.1:9/functions/v1" });
    assert.ok(
      seen.length > 0,
      "THE SPY IS BROKEN. Every silence assertion in this file is meaningless "
      + "until this passes — a dead spy and a quiet CLI look identical.",
    );
    assert.ok(
      seen.some((l) => l.includes("127.0.0.1")),
      `the spy fired but not for the linked endpoint: ${seen.join(" | ")}`,
    );
  });
});

describe("THE CONTROL, CONTINUED — every layer the spy claims to watch", () => {
  /* `morning` reaches the network through `fetch`, so the http/net/dns patches
   * never fire in the runs above: removing them left this file entirely green.
   * By the rule this codebase works to, a check whose mutation cannot turn
   * anything red is not a check — so rather than ship three unproven layers or
   * delete a real defence, each one is exercised directly here.
   *
   * They are worth keeping proven: the phone-home this file exists to prevent is
   * one somebody adds LATER, and there is no reason it would use `fetch`. */
  function spyOn(script) {
    const home = scratchHome();
    const log = join(home, "netspy.log");
    writeFileSync(log, "");
    try {
      execFileSync(process.execPath, ["-e", script], {
        cwd: home,
        env: { ...process.env, HOME: home, NETSPY_LOG: log, NODE_OPTIONS: `--require ${spyFor(home)}` },
        stdio: "ignore",
        timeout: 30_000,
      });
    } catch { /* the call is meant to fail; the attempt is the measurement */ }
    return readFileSync(log, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
  }

  test("a bare https.request is seen", () => {
    const seen = spyOn(`try{require("node:https").request("https://127.0.0.1:9/x").on("error",()=>{}).end()}catch{}`);
    assert.ok(seen.some((l) => l.startsWith("HTTPS")), `the https layer is blind: ${seen.join(" | ")}`);
  });

  test("a raw socket is seen", () => {
    const seen = spyOn(`const s=require("node:net").connect({host:"127.0.0.1",port:9});s.on("error",()=>{});s.destroy()`);
    assert.ok(seen.some((l) => l.startsWith("CONNECT")), `the socket layer is blind: ${seen.join(" | ")}`);
  });

  test("a DNS lookup is seen — a name resolved is an intent to leave", () => {
    const seen = spyOn(`require("node:dns").lookup("nowhere.invalid",()=>{})`);
    assert.ok(seen.some((l) => l.startsWith("DNS")), `the dns layer is blind: ${seen.join(" | ")}`);
  });

  test("a data: URI is NOT counted — it is inline bytes, not the network", () => {
    // `morning doctor` decodes a wasm module this way through a bundled
    // dependency. The first draft of this spy reported it as an outbound call
    // and made a true silence look like a leak.
    const seen = spyOn(`fetch("data:application/octet-stream;base64,AA==").catch(()=>{})`);
    assert.deepEqual(seen, [], `a data: URI was reported as network: ${seen.join(" | ")}`);
  });
});

describe("AN UNLINKED CLI SAYS NOTHING TO ANYONE", () => {
  for (const cmd of [["--help"], ["doctor"], ["usage"], ["report"]]) {
    test(`\`morning ${cmd.join(" ")}\` makes no outbound call`, () => {
      const seen = outboundDuring(cmd);
      assert.deepEqual(
        seen, [],
        `an unlinked \`morning ${cmd.join(" ")}\` reached the network: ${seen.join(" | ")}`,
      );
    });
  }
});

describe("the promise and the guard cannot drift apart", () => {
  /* This repository's rule is that a README claim is pinned by a test. A
   * measured property with nobody promising it helps no one; a promise with
   * nothing measuring it is the thing this whole file exists to prevent. */
  test("the README states it, and names the opt-in that ends it", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    assert.match(readme, /## What leaves this machine/);
    assert.match(readme, /Nothing, until you run `morning link`/);
    assert.match(readme, /an-unlinked-cli-says-nothing-to-anyone\.test\.js/,
      "the README claims silence without pointing at what measures it");
  });

  test("and it does not overclaim about the LINKED half", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    assert.match(readme, /Once you link, mission data goes to Mission Control/,
      "a privacy section that only describes the quiet half is a half-truth");
  });
});

describe("and nothing is wired to phone home behind them back", () => {
  test("neither package has an install hook", () => {
    for (const pkg of ["package.json", "node_modules/stwin/package.json"]) {
      const p = join(ROOT, pkg);
      if (!existsSync(p)) continue;
      const scripts = JSON.parse(readFileSync(p, "utf8")).scripts || {};
      for (const hook of ["preinstall", "install", "postinstall"]) {
        assert.equal(scripts[hook], undefined, `${pkg} runs a ${hook} script`);
      }
    }
  });

  test("no analytics vendor is imported or called in shipped code", () => {
    /* Matched as a MODULE SPECIFIER or a HOST, never as a bare word.
     *
     * The first draft was `/\b(posthog|…|plausible|…)\b/` over the raw source
     * and it went red on `lib/watch.js` — for the English word "plausible", in a
     * comment explaining what a plausible worker location is. A guard that fires
     * on prose gets weakened or deleted the first time someone is in a hurry,
     * which is how a real guard dies. Comments are stripped, and what remains
     * has to look like actually reaching a vendor. */
    const VENDORS = "posthog|mixpanel|amplitude|segment|plausible|google-analytics|googletagmanager|gtag|sentry|datadog|bugsnag";
    const asImport = new RegExp(`(from|require\\()\\s*["'\`][^"'\`]*(${VENDORS})`, "i");
    const asHost = new RegExp(`https?://[^"'\`\\s]*(${VENDORS})`, "i");
    const files = execFileSync("git", ["ls-files", "lib", "bin"], { cwd: ROOT, encoding: "utf8" })
      .split("\n").filter(Boolean);
    for (const f of files) {
      const code = readFileSync(join(ROOT, f), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      assert.doesNotMatch(code, asImport, `${f} imports an analytics vendor`);
      assert.doesNotMatch(code, asHost, `${f} calls an analytics host`);
    }
  });
});
