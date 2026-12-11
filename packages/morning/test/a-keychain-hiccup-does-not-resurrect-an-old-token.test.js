// A keychain hiccup must not bring back a token the link already replaced.
//
// Two slots can hold one workspace's CLI token: the macOS Keychain and the 0600
// file under MORNING_HOME. `storeCliToken` falls back to the file when the
// Keychain refuses a write, and `loadCliToken` used to fall back to the file
// whenever a Keychain READ failed — for any reason, a two-second timeout
// included. Neither side cleaned up after the other. So:
//
//   1. link with stwin_T1_old while the Keychain refuses   → file holds T1_old
//   2. re-link with stwin_T2_new, Keychain answers        → Keychain holds T2,
//                                                            file STILL T1_old
//   3. one Keychain read hiccups (locked, ACL prompt, 2s)  → loadCliToken
//                                                            returns T1_old
//
// An unattended worker then presents a token the plane has already replaced,
// collects two credential-shaped refusals, and revokes its own link. The same
// shape runs the other way: a Keychain that kept T1_old because its delete
// hiccupped, beside a file the link recorded as the live store, was read first.
//
// The rule this file holds: the store cloud.json records for the workspace
// (`credential_store`) is the one that is read. The file is a fallback only when
// cloud.json says the token is in the file, when cloud.json records no store for
// this workspace (a pre-record install, or a non-active slot such as a
// quarantine), or when there is no `security` binary at all — never because a
// Keychain read failed for a workspace whose record says Keychain.
//
// SAFETY (docs/loop/PROMPT.md §3). credential-store.js runs `spawnSync("security",
// …)`, resolved through PATH. Every scenario here runs in a child node process
// whose PATH is EXACTLY one temp directory holding a fake `security` (or nothing
// at all, for the no-keychain case). /usr/bin is not on that PATH, and PATH is
// set, so the platform default search path is never consulted either: if the fake
// were missing the spawn fails with ENOENT, and the real login keychain is
// unreachable under any failure. HOME and MORNING_HOME are temp directories. The
// child refuses to run unless its PATH is that one directory, and the parent
// asserts the fake actually answered, so a shadowing that did not take cannot
// pass for the wrong reason.

import { test, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, "..", "lib");
const CLOUD_URL = pathToFileURL(join(LIB, "cloud.js")).href;
const STORE_URL = pathToFileURL(join(LIB, "credential-store.js")).href;

const T1 = "stwin_T1_old";
const T2 = "stwin_T2_new";

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/**
 * A fake `security` that keeps its items in `kcDir`. Flags (files in kcDir):
 *   hiccup         find-generic-password exits 36 (what a locked keychain or a
 *                  refused ACL prompt looks like to a non-interactive caller)
 *   refuse-add     `security -i` add-generic-password exits 1
 *   refuse-delete  delete-generic-password exits 1
 * Every call is appended to kcDir/calls.log.
 */
function fakeSecuritySource(kcDir) {
  return `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const dir = ${JSON.stringify(kcDir)};
const flag = (n) => fs.existsSync(path.join(dir, n));
const item = (svc, acct) => path.join(dir, "item." + Buffer.from(svc + "\\u0000" + acct).toString("hex"));
const argOf = (args, k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
function run(args) {
  fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify(args.filter((a, i) => args[i - 1] !== "-w")) + "\\n");
  const cmd = args[0];
  if (cmd === "find-generic-password") {
    if (flag("hiccup")) { process.stderr.write("User interaction is not allowed.\\n"); return 36; }
    const p = item(argOf(args, "-s"), argOf(args, "-a"));
    if (!fs.existsSync(p)) { process.stderr.write("The specified item could not be found in the keychain.\\n"); return 44; }
    process.stdout.write(fs.readFileSync(p, "utf8") + "\\n");
    return 0;
  }
  if (cmd === "delete-generic-password") {
    if (flag("refuse-delete")) return 1;
    const p = item(argOf(args, "-s"), argOf(args, "-a"));
    if (!fs.existsSync(p)) return 44;
    fs.unlinkSync(p);
    return 0;
  }
  if (cmd === "add-generic-password") {
    if (flag("refuse-add")) return 1;
    fs.writeFileSync(item(argOf(args, "-s"), argOf(args, "-a")), argOf(args, "-w"));
    return 0;
  }
  return 1;
}
if (process.argv[2] === "-i") {
  const line = fs.readFileSync(0, "utf8").trim();
  process.exit(run(line.split(/\\s+/)));
}
process.exit(run(process.argv.slice(2)));
`;
}

/** A fresh sandbox: temp HOME, MORNING_HOME, keychain state, and a bin dir. */
function sandbox({ withSecurity = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "morning-kc-hiccup-"));
  roots.push(root);
  const home = join(root, "home");
  const morningHome = join(root, "morning-home");
  const kc = join(root, "kc");
  const bin = join(root, "bin");
  for (const d of [home, morningHome, kc, bin]) mkdirSync(d, { recursive: true });
  if (withSecurity) {
    const fake = join(bin, "security");
    writeFileSync(fake, fakeSecuritySource(kc));
    chmodSync(fake, 0o755);
  }
  const set = (name, on = true) => {
    const p = join(kc, name);
    if (on) writeFileSync(p, "1");
    else rmSync(p, { force: true });
  };
  const calls = () => (existsSync(join(kc, "calls.log")) ? readFileSync(join(kc, "calls.log"), "utf8").trim().split("\n").filter(Boolean) : []);
  return { root, home, morningHome, kc, bin, set, calls };
}

/**
 * Run `body` (an async function source taking { cloud, store, flag }) in a child
 * whose PATH is the sandbox bin dir and nothing else. `flag(name, on)` toggles a
 * fake-keychain flag from inside the scenario. Returns the JSON it resolves to.
 */
function scenario(sb, body) {
  const code = `
    import { writeFileSync, rmSync } from "node:fs";
    import { join } from "node:path";
    if (process.env.PATH !== ${JSON.stringify(sb.bin)}) {
      console.error("REFUSING: PATH is not the sandbox bin dir — the real keychain could be reachable");
      process.exit(97);
    }
    const cloud = await import(${JSON.stringify(CLOUD_URL)});
    const store = await import(${JSON.stringify(STORE_URL)});
    const kc = ${JSON.stringify(sb.kc)};
    const flag = (name, on = true) => { const p = join(kc, name); if (on) writeFileSync(p, "1"); else rmSync(p, { force: true }); };
    const out = await (${body})({ cloud, store, flag });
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
      // The documented seam (credential-store.js credentialStoreMode): an
      // explicit `keychain` is honoured as typed, here against the fake.
      MORNING_CREDENTIAL_STORE: "keychain",
      MORNING_TOKEN_TTL_MS: "0",
      TMPDIR: sb.root,
    },
  });
  assert.equal(r.status, 0, `scenario child failed (status ${r.status}, signal ${r.signal}):\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

before(() => {
  assert.ok(process.execPath.startsWith("/"), "the fake's shebang needs an absolute node path");
});

describe("a keychain hiccup does not resurrect an old token", () => {
  test("probe: a re-link that reached the Keychain leaves no older secret for a hiccup to find", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ cloud, store, flag }) => {
      flag("refuse-add");
      cloud.saveCloudConfig({ workspace_id: "ws-A", token: ${JSON.stringify(T1)}, api_base: "http://127.0.0.1:9/x" });
      const firstStore = cloud.cloudMetaState().meta.credential_store;
      flag("refuse-add", false);
      cloud.saveCloudConfig({ workspace_id: "ws-A", token: ${JSON.stringify(T2)}, api_base: "http://127.0.0.1:9/x" });
      const secondStore = cloud.cloudMetaState().meta.credential_store;
      const fileAfterRelink = store.loadCliToken("ws-A", { ...process.env, MORNING_CREDENTIAL_STORE: "file" });
      flag("hiccup");
      const loaded = store.loadCliToken("ws-A");
      const cfg = cloud.loadCloudConfig();
      return { firstStore, secondStore, fileAfterRelink, loaded, cfgToken: cfg ? cfg.token : null };
    }`);
    assert.ok(sb.calls().length > 0, "the fake `security` was never called — the scenario proves nothing");
    assert.equal(out.firstStore, "file", "setup: a refused Keychain write must land in the file");
    assert.equal(out.secondStore, "keychain", "setup: the re-link must reach the Keychain");
    assert.notEqual(out.loaded, T1, "loadCliToken returned the token the re-link replaced");
    assert.notEqual(out.cfgToken, T1, "loadCloudConfig presented the token the re-link replaced");
    assert.equal(out.fileAfterRelink, null, "the file still holds a secret older than the Keychain's");
  });

  test("probe: a stale file beside a Keychain record is not read when the Keychain read fails", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ cloud, store, flag }) => {
      cloud.saveCloudConfig({ workspace_id: "ws-A", token: ${JSON.stringify(T2)}, api_base: "http://127.0.0.1:9/x" });
      const recorded = cloud.cloudMetaState().meta.credential_store;
      // What a build without the store-side cleanup left behind.
      writeFileSync(store.fileSecretPath("ws-A"), ${JSON.stringify(T1 + "\n")}, { mode: 0o600 });
      flag("hiccup");
      const loaded = store.loadCliToken("ws-A");
      flag("hiccup", false);
      const healthy = store.loadCliToken("ws-A");
      return { recorded, loaded, healthy };
    }`);
    assert.ok(sb.calls().length > 0, "the fake `security` was never called — the scenario proves nothing");
    assert.equal(out.recorded, "keychain");
    assert.notEqual(out.loaded, T1, "a Keychain hiccup handed back the file's older token");
    assert.equal(out.loaded, null, "a Keychain-recorded token that cannot be read is no token, not the file's");
    assert.equal(out.healthy, T2, "a Keychain that answers must still be read");
  });

  test("probe: a Keychain that kept the old item is not read over the file the link recorded", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ cloud, store, flag }) => {
      cloud.saveCloudConfig({ workspace_id: "ws-A", token: ${JSON.stringify(T1)}, api_base: "http://127.0.0.1:9/x" });
      flag("refuse-add");
      flag("refuse-delete");
      cloud.saveCloudConfig({ workspace_id: "ws-A", token: ${JSON.stringify(T2)}, api_base: "http://127.0.0.1:9/x" });
      const recorded = cloud.cloudMetaState().meta.credential_store;
      flag("refuse-add", false);
      flag("refuse-delete", false);
      return { recorded, loaded: store.loadCliToken("ws-A") };
    }`);
    assert.ok(sb.calls().length > 0, "the fake `security` was never called — the scenario proves nothing");
    assert.equal(out.recorded, "file", "setup: a refused Keychain write must land in the file");
    assert.notEqual(out.loaded, T1, "loadCliToken read the Keychain's leftover over the recorded file");
    assert.equal(out.loaded, T2);
  });

  test("control: the file still answers when cloud.json records the file as the store", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ cloud, store, flag }) => {
      flag("refuse-add");
      cloud.saveCloudConfig({ workspace_id: "ws-A", token: ${JSON.stringify(T2)}, api_base: "http://127.0.0.1:9/x" });
      flag("refuse-add", false);
      flag("hiccup");
      return { recorded: cloud.cloudMetaState().meta.credential_store, loaded: store.loadCliToken("ws-A") };
    }`);
    assert.equal(out.recorded, "file");
    assert.equal(out.loaded, T2, "a file-recorded token must be read from the file");
  });

  test("control: the file still answers when there is no `security` at all", () => {
    const sb = sandbox({ withSecurity: false });
    const out = scenario(sb, `async ({ cloud, store }) => {
      const stored = store.storeCliToken("ws-A", ${JSON.stringify(T2)});
      return { stored, loaded: store.loadCliToken("ws-A") };
    }`);
    assert.equal(out.stored.store, "file");
    assert.equal(out.loaded, T2, "with no Keychain, the file is the store");
  });

  test("control: a slot cloud.json records nothing for (a quarantine) keeps the old fallback", () => {
    const sb = sandbox();
    const out = scenario(sb, `async ({ cloud, store, flag }) => {
      flag("refuse-add");
      const stored = store.storeCliToken("revoked-20261008T000000Z-ws-A", ${JSON.stringify(T2)});
      flag("refuse-add", false);
      return { stored, loaded: store.loadCliToken("revoked-20261008T000000Z-ws-A") };
    }`);
    assert.equal(out.stored.store, "file");
    assert.equal(out.loaded, T2);
  });
});
