/**
 * Audit F222 — `morning unlink` CLEARS EVERY CREDENTIAL IT STORED, OR SAYS WHICH IT DID NOT.
 *
 * The user links workspace A, then links workspace B ("approving a new code
 * replaces that link"). saveCloudConfig stored B's token beside A's and never
 * removed A's, and `morning unlink` deleted only the token the meta file named
 * (B's) and printed "✓ Cloud credentials cleared from this machine" — with A's
 * live stwin_ token still in ~/.morning/cli.token.ws-a. A removal that failed
 * was reported as cleared too.
 *
 * The file store is exercised for real. The Keychain half runs against a fake
 * `security` on PATH, and refuses to run at all unless the fake is the one that
 * answers — the real Keychain is never touched.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { measuredAsUnprivileged } from "../../stwin/test/helpers/unprivileged.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = mkdtempSync(join(tmpdir(), "morning-unlink-"));
const morningDir = join(home, ".morning");
const tokenFiles = () => (existsSync(morningDir) ? readdirSync(morningDir).filter((f) => f.startsWith("cli.token")) : []);

describe("morning unlink", () => {
  const prevHome = process.env.HOME;
  const prevStore = process.env.MORNING_CREDENTIAL_STORE;
  let saveCloudConfig;
  let clearCloudConfig;

  before(async () => {
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    const mod = await import(`../lib/cloud.js?t=unlink-${Date.now()}`);
    saveCloudConfig = mod.saveCloudConfig;
    clearCloudConfig = mod.clearCloudConfig;
  });

  after(() => {
    try { chmodSync(morningDir, 0o700); } catch { /* gone */ }
    rmSync(home, { recursive: true, force: true });
    process.env.HOME = prevHome;
    if (prevStore === undefined) delete process.env.MORNING_CREDENTIAL_STORE;
    else process.env.MORNING_CREDENTIAL_STORE = prevStore;
  });

  beforeEach(() => {
    try { chmodSync(morningDir, 0o700); } catch { /* not created yet */ }
    rmSync(morningDir, { recursive: true, force: true });
  });

  const link = (ws) => saveCloudConfig(
    { token: `stwin_${ws.replace(/-/g, "")}_token_000000001`, workspace_id: ws, api_base: "https://example.test" },
    process.env,
    Date.now(),
  );

  it("re-linking to another workspace removes the previous workspace's token", () => {
    link("ws-a");
    link("ws-b");
    assert.deepEqual(tokenFiles(), ["cli.token.ws-b"], `left on disk after re-link: ${tokenFiles().join(", ")}`);
  });

  it("unlink removes every token file it ever stored, not only the one the meta names", () => {
    link("ws-a");
    link("ws-b");
    const r = clearCloudConfig(process.env);
    assert.deepEqual(tokenFiles(), [], `still on disk after unlink: ${tokenFiles().join(", ")}`);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(existsSync(join(morningDir, "cloud.json")), false);
  });

  // chmod 0500 is how this arm makes a token unremovable; root ignores the mode
  // bits, removes it anyway, and the harness assertion below would fail for the
  // machine's reason, not the CLI's (QA-34). This used to be skipped as root. As
  // root it now runs, unchanged, in a child as an unprivileged uid measured to
  // be refused a 0000 file (packages/stwin/test/helpers/unprivileged.js).
  it("the CLI does not print ✓ when a credential could not be removed, and names it", () => {
    if (measuredAsUnprivileged("the CLI does not print ✓ when a credential could not be removed, and names it", import.meta.url)) return;
    link("ws-a");
    chmodSync(morningDir, 0o500); // nothing inside can be removed
    const out = spawnSync(process.execPath, [join(ROOT, "bin", "morning.js"), "unlink"], {
      env: { ...process.env, HOME: home, MORNING_CREDENTIAL_STORE: "file" },
      encoding: "utf8",
      timeout: 60_000,
    });
    chmodSync(morningDir, 0o700);
    assert.equal(tokenFiles().includes("cli.token.ws-a"), true, "harness — the token must really still be there");
    assert.doesNotMatch(out.stdout, /✓ Cloud credentials cleared/,
      `printed ✓ with cli.token.ws-a still on disk\n${out.stdout}${out.stderr}`);
    assert.notEqual(out.status, 0, `exit ${out.status}\n${out.stdout}${out.stderr}`);
    assert.match(out.stderr, /cli\.token\.ws-a/, `the leftover credential was not named\n${out.stderr}`);
  });
});

describe("morning unlink — the Keychain half, against a fake `security`", () => {
  const prevPath = process.env.PATH;
  const prevHome = process.env.HOME;
  let sandbox;
  let clearAllCliTokens;

  before(async () => {
    sandbox = mkdtempSync(join(tmpdir(), "morning-unlink-kc-"));
    process.env.HOME = sandbox;
    process.env.PATH = `${sandbox}:${prevPath}`;
    clearAllCliTokens = (await import(`../lib/credential-store.js?t=unlink-kc-${Date.now()}`)).clearAllCliTokens;
  });

  after(() => {
    process.env.PATH = prevPath;
    process.env.HOME = prevHome;
    rmSync(sandbox, { recursive: true, force: true });
  });

  /** A `security` that deletes `items` items and then answers 44 (none left), or fails with `failWith`. */
  function fakeSecurity({ items = 0, failWith = null }) {
    const log = join(sandbox, "calls.log");
    writeFileSync(log, "");
    const body = failWith !== null
      ? `echo "$@" >> "${log}"; exit ${failWith}`
      : `echo "$@" >> "${log}"; n=$(wc -l < "${log}"); if [ "$n" -le ${items} ]; then exit 0; fi; exit 44`;
    writeFileSync(join(sandbox, "security"), `#!/bin/sh\n[ "$1" = "--whoami" ] && { echo fake-security; exit 0; }\n${body}\n`, { mode: 0o755 });
    const who = spawnSync("security", ["--whoami"], { encoding: "utf8" });
    assert.equal(String(who.stdout).trim(), "fake-security", "harness — the real Keychain must never be touched");
    return () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  }

  it("deletes every item under the service, whatever its account", () => {
    const calls = fakeSecurity({ items: 2 });
    const r = clearAllCliTokens({ ...process.env, MORNING_CREDENTIAL_STORE: "keychain" });
    assert.deepEqual(r.failed, []);
    assert.equal(calls().length, 3, `two deletes and the not-found that ends the loop: ${calls().join(" | ")}`);
    assert.ok(calls().every((c) => c === "delete-generic-password -s sessiontwin.morning.cli"), calls().join(" | "));
  });

  it("a delete that `security` refuses is reported, never counted as cleared", () => {
    fakeSecurity({ failWith: 51 });
    const r = clearAllCliTokens({ ...process.env, MORNING_CREDENTIAL_STORE: "keychain" });
    assert.equal(r.failed.length, 1, JSON.stringify(r));
    assert.match(r.failed[0], /Keychain/);
  });
});
