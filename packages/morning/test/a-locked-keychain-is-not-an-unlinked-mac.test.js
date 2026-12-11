// A locked Keychain is not an unlinked Mac.
//
// `keychainRead` (lib/credential-store.js) answers four ways: found, missing,
// absent, failed. `failed` is a timeout, a locked login keychain, or a refused
// ACL prompt — the Keychain did not answer, which is not the same as "there is
// no token". `loadCliToken` collapsed `failed` into `null`, so
// `resolveActiveToken` reported `missing_credential / not linked`, and the
// watch refusal told the founder "No CLI token on this machine" and prescribed
// re-linking. A worker under load (the 2-second `security` bound) or on a Mac
// whose login keychain locked overnight was told it had never been linked, and
// the user was pushed to re-mint a credential that was still good. /health recorded
// nothing, because only a refusal that carries `credential` is written there.
//
// What this file holds:
//   · a Keychain-recorded link whose Keychain read fails resolves to
//     `keychain_unavailable`, not `missing_credential`;
//   · the watch refusal names the Keychain, does not say "not linked", does not
//     prescribe `morning connect` / `morning link`, and carries `credential`, so
//     `watchOnce` writes it where /health reads it;
//   · controls: a Keychain that answers "no such item" is still "not linked",
//     and so is a machine with no cloud.json — the change is not a blanket
//     rewording. The plain unlinked refusal no longer names the
//     "Settings → CLI → mint" door, which the live plane does not serve.
//
// SAFETY (docs/loop/PROMPT.md §3). credential-store.js runs `spawnSync("security",
// …)` through PATH. Every scenario runs in a child node process whose PATH is
// EXACTLY one temp directory holding a fake `security`; /usr/bin is not on it,
// so the real login keychain is unreachable even if the fake were missing
// (ENOENT). HOME, MORNING_HOME and TMPDIR are temp directories. The child
// refuses to run unless PATH is that one directory, and the parent asserts the
// fake answered, so a shadowing that did not take cannot pass for the wrong reason.

import { test, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, "..", "lib");
const STORE_URL = pathToFileURL(join(LIB, "credential-store.js")).href;
const WATCH_URL = pathToFileURL(join(LIB, "watch.js")).href;
const COMPANION_URL = pathToFileURL(join(LIB, "companion.js")).href;
const DOCTOR_URL = pathToFileURL(join(LIB, "doctor.js")).href;

const WS = "ws-locked";

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/**
 * A fake `security`. find-generic-password exits `findStatus` (36 is what a
 * locked keychain or a refused ACL prompt looks like to a non-interactive
 * caller; 44 is "no such item"). Every call is appended to calls.log.
 */
function fakeSecuritySource(dir, findStatus) {
  return `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(path.join(${JSON.stringify(dir)}, "calls.log"), JSON.stringify(args.filter((a, i) => args[i - 1] !== "-w")) + "\\n");
if (args[0] === "find-generic-password") {
  if (${findStatus} === 36) process.stderr.write("security: SecKeychainSearchCopyNext: User interaction is not allowed.\\n");
  else process.stderr.write("security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\\n");
  process.exit(${findStatus});
}
process.exit(1);
`;
}

function sandbox({ findStatus = 36, cloudJson = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "morning-kc-locked-"));
  roots.push(root);
  const home = join(root, "home");
  const morningHome = join(root, "morning-home");
  const kc = join(root, "kc");
  const bin = join(root, "bin");
  const repo = join(root, "repo");
  for (const d of [home, morningHome, kc, bin, repo]) mkdirSync(d, { recursive: true });
  const fake = join(bin, "security");
  writeFileSync(fake, fakeSecuritySource(kc, findStatus));
  chmodSync(fake, 0o755);
  if (cloudJson) {
    writeFileSync(join(morningHome, "cloud.json"), JSON.stringify({
      workspace_id: WS,
      api_base: "http://127.0.0.1:9/x",
      credential_store: "keychain",
      token_prefix: "stwin_abcdef…",
      linked_at: new Date(Date.now() - 86_400_000).toISOString(),
      token_expires_at: new Date(Date.now() + 20 * 86_400_000).toISOString(),
    }, null, 2));
  }
  const calls = () => (existsSync(join(kc, "calls.log"))
    ? readFileSync(join(kc, "calls.log"), "utf8").trim().split("\n").filter(Boolean)
    : []);
  return { root, home, morningHome, bin, repo, calls };
}

function scenario(sb, body) {
  const code = `
    if (process.env.PATH !== ${JSON.stringify(sb.bin)}) {
      console.error("REFUSING: PATH is not the sandbox bin dir — the real keychain could be reachable");
      process.exit(97);
    }
    const store = await import(${JSON.stringify(STORE_URL)});
    const watch = await import(${JSON.stringify(WATCH_URL)});
    const companion = await import(${JSON.stringify(COMPANION_URL)});
    const doctor = await import(${JSON.stringify(DOCTOR_URL)});
    const out = await (${body})({ store, watch, companion, doctor, repo: ${JSON.stringify(sb.repo)} });
    process.stdout.write(JSON.stringify(out ?? null));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
    env: {
      PATH: sb.bin,
      HOME: sb.home,
      MORNING_HOME: sb.morningHome,
      // The documented seam: an explicit `keychain` is honoured as typed, here
      // against the fake on a PATH that holds nothing else.
      MORNING_CREDENTIAL_STORE: "keychain",
      TMPDIR: sb.root,
      STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    },
  });
  assert.equal(r.status, 0, `scenario child failed (status ${r.status}, signal ${r.signal}):\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

const RELINK_WORDS = /morning connect|morning link|re-?link|re-?mint/i;

describe("a locked keychain is not an unlinked Mac", () => {
  test("resolveActiveToken: a failed Keychain read on a Keychain-recorded link is keychain_unavailable", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ store }) => {
      const cfg = JSON.parse((await import("node:fs")).readFileSync(process.env.MORNING_HOME + "/cloud.json", "utf8"));
      return store.resolveActiveToken(cfg);
    }`);
    assert.ok(sb.calls().some((c) => c.includes("find-generic-password")), "the fake `security` was never asked — the scenario proves nothing");
    assert.equal(out.ok, false);
    assert.equal(out.reason, "keychain_unavailable", `reason was ${out.reason}: ${out.error}`);
    assert.doesNotMatch(out.error, /not linked/i);
    assert.match(out.error, /Keychain/);
    assert.match(out.error, /link is intact/i);
  });

  test("unlinkedRefusal names the Keychain, carries `credential`, and does not prescribe re-linking", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ watch }) => {
      const r = watch.unlinkedRefusal();
      return { r, text: watch.unlinkedRefusalText(r, { platform: "darwin" }), installText: watch.unlinkedRefusalText(r, { install: true, platform: "darwin" }) };
    }`);
    assert.ok(sb.calls().some((c) => c.includes("find-generic-password")), "the fake `security` was never asked");
    const { r, text, installText } = out;
    assert.equal(r.ok, false);
    assert.doesNotMatch(r.error, /not linked/i, `the refusal still says not linked: ${r.error}`);
    assert.match(r.error, /Keychain/);
    assert.ok(r.credential, "a refusal without `credential` is never written to /health");
    assert.equal(r.credential.state, "keychain_unavailable");
    assert.doesNotMatch(r.blocked.why, /No CLI token/i);
    assert.match(r.blocked.do, /unlock/i);
    assert.doesNotMatch(r.blocked.do, RELINK_WORDS, `the remedy is a re-link: ${r.blocked.do}`);
    assert.doesNotMatch(text, /not linked/i);
    assert.doesNotMatch(text, RELINK_WORDS, `the printed refusal prescribes a re-link: ${text}`);
    assert.match(text, /Keychain/);
    assert.doesNotMatch(installText, RELINK_WORDS, `the install refusal prescribes a re-link: ${installText}`);
  });

  test("watchOnce writes the Keychain refusal where /health reads it", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ watch, companion, repo }) => {
      const r = await watch.watchOnce({ repo });
      return { r, held: companion.readWatchFailure(repo) };
    }`);
    assert.equal(out.r.ok, false);
    assert.equal(out.r.phase, "link");
    assert.ok(out.held, "nothing was recorded for /health — a worker that claims nothing looks like a quiet queue");
    assert.match(out.held.error, /Keychain/);
    assert.doesNotMatch(out.held.error, /not linked/i);
    assert.doesNotMatch(String(out.held.blocked?.do || ""), RELINK_WORDS);
  });

  test("doctor says the Keychain did not answer, and offers no re-link for it", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ doctor }) => {
      const checks = await doctor.cloudChecks({ env: { ...process.env, MORNING_DOCTOR_NO_NETWORK: "1" } });
      return checks.map((c) => ({ name: c.name, state: c.state, detail: c.detail, fix: typeof c.fix === "function" ? c.fix() : c.fix }));
    }`);
    assert.ok(sb.calls().some((c) => c.includes("find-generic-password")), "the fake \`security\` was never asked");
    const link = out.find((c) => c.name === "Cloud link");
    assert.ok(link, `no Cloud link row: ${JSON.stringify(out)}`);
    assert.notEqual(link.state, "pass", "a worker that cannot read its credential is not a passing link");
    assert.match(link.detail, /Keychain/);
    assert.doesNotMatch(link.detail, /not linked/i);
    assert.match(String(link.fix), /unlock/i, `the Cloud link fix does not say unlock: ${link.fix}`);
    for (const c of out) {
      assert.doesNotMatch(String(c.fix ?? ""), RELINK_WORDS,
        `doctor row "${c.name}" prescribes a re-link for a Keychain that did not answer: ${c.fix}`);
    }
  });

  test("control: a Keychain that answers 'no such item' is still not linked", () => {
    const sb = sandbox({ findStatus: 44 });
    const out = scenario(sb, `async ({ store, watch }) => {
      const cfg = JSON.parse((await import("node:fs")).readFileSync(process.env.MORNING_HOME + "/cloud.json", "utf8"));
      return { active: store.resolveActiveToken(cfg), r: watch.unlinkedRefusal() };
    }`);
    assert.ok(sb.calls().some((c) => c.includes("find-generic-password")), "the fake `security` was never asked");
    assert.equal(out.active.reason, "missing_credential");
    assert.match(out.r.error, /not linked/i);
    assert.equal(out.r.credential, undefined);
  });

  test("control: a machine with no cloud.json is not linked, and is not sent to a door the plane does not serve", () => {
    const sb = sandbox({ cloudJson: false });
    const out = scenario(sb, `async ({ watch }) => watch.unlinkedRefusal()`);
    assert.match(out.error, /not linked/i);
    assert.match(out.blocked.do, /morning connect/);
    assert.doesNotMatch(out.blocked.do, /Settings → CLI|mint/);
  });
});
