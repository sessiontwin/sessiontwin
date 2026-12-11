/**
 * The file credential store holds the stwin_… CLI token — bearer-equivalent
 * for the workspace. QA-06 (audit 2026-11-13, evidence/t2 credential-02, -03,
 * -05, -06, -28, -29): each guard below could be removed with the whole morning
 * suite green.
 *
 *   :33   the workspace id is sanitised before it becomes a file name, so an id
 *         carrying `../` cannot put the token outside the store directory;
 *   :226  the store directory is CREATED 0700;
 *   :228  an existing store directory is TIGHTENED to 0700;
 *   :233  the token file is CREATED 0600;
 *   :402  a link with no workspace_id is not a link;
 *   :430  a token linked to one workspace is refused for another.
 *
 * Why :226/:233 need chmod switched off. fileSet() writes with a mode and then
 * chmods, swallowing a chmod failure (`catch { ignore }`). So the creation mode
 * is the guard whenever chmod does not take — and while chmod still runs, a
 * world-readable creation mode is only visible in the window before it. The
 * tests that pin the creation modes therefore replace fs.chmodSync with a no-op
 * (module.syncBuiltinESMExports carries the replacement into the store's ESM
 * named import) and assert the mode the file and directory were BORN with. A
 * self-check proves the no-op actually reached the store; without it, a silent
 * failure to swap would make those assertions vacuous.
 *
 * Isolation: MORNING_CREDENTIAL_STORE=file and a mkdtemp MORNING_HOME. The real
 * $HOME is never read or written. umask is pinned to 022 so a 0644 creation mode
 * would show as 0644 (under umask 077 every mutant would look private).
 *
 * The distinguishing observable: `statSync(path).mode & 0o777` of the token file
 * (0600 vs 0644) and of the store directory (0700 vs 0755); the resolved path of
 * a traversal id (inside vs outside the store directory); `resolveActiveToken`'s
 * `ok`/`reason`.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

process.umask(0o022);

const ROOT = fs.mkdtempSync(join(tmpdir(), "morning-cred-guard-"));
const saved = {
  MORNING_HOME: process.env.MORNING_HOME,
  MORNING_CREDENTIAL_STORE: process.env.MORNING_CREDENTIAL_STORE,
  HOME: process.env.HOME,
};
let n = 0;
let STORE;
process.env.MORNING_CREDENTIAL_STORE = "file";
process.env.HOME = join(ROOT, "home");
fs.mkdirSync(process.env.HOME);

const { storeCliToken, fileSecretPath, resolveActiveToken, loadCliToken } = await import("../lib/credential-store.js");

const realChmod = fs.chmodSync;
let chmodCalls = 0;
function chmodOff() {
  chmodCalls = 0;
  fs.chmodSync = () => {
    chmodCalls += 1;
  };
  syncBuiltinESMExports();
}
function chmodOn() {
  fs.chmodSync = realChmod;
  syncBuiltinESMExports();
}
const mode = (p) => fs.statSync(p).mode & 0o777;
const oct = (m) => `0${m.toString(8)}`;

before(() => assert.equal(process.umask(), 0o022, "harness failure: umask is not 022, modes would not discriminate"));
beforeEach(() => {
  // A fresh store directory per test: the 0700/0600 guards are about creation.
  n += 1;
  STORE = join(ROOT, `case-${n}`, "store");
  fs.mkdirSync(dirname(STORE), { recursive: true });
  process.env.MORNING_HOME = STORE;
});
after(() => {
  chmodOn();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe("the file store keeps the token private", () => {
  it("the token file is 0600 and the store dir 0700 (chmod working)", () => {
    const r = storeCliToken("ws-mode", "stwin_probe_secret");
    assert.deepEqual(r, { ok: true, store: "file" }, "harness failure: the store did not write");
    const p = fileSecretPath("ws-mode");
    assert.equal(fs.readFileSync(p, "utf8").trim(), "stwin_probe_secret");
    assert.equal(oct(mode(p)), "0600");
    assert.equal(oct(mode(STORE)), "0700");
  });

  it("the token file is BORN 0600 — no world-readable window, even when chmod does not take", () => {
    chmodOff();
    try {
      const r = storeCliToken("ws-born", "stwin_probe_secret");
      assert.deepEqual(r, { ok: true, store: "file" });
      assert.ok(chmodCalls >= 1, "harness failure: the no-op chmod never reached the store, this test proves nothing");
      const p = fileSecretPath("ws-born");
      assert.equal(oct(mode(p)), "0600", "the token file was created readable by others");
    } finally {
      chmodOn();
    }
  });

  it("the store directory is BORN 0700, even when chmod does not take", () => {
    assert.equal(fs.existsSync(STORE), false);
    chmodOff();
    try {
      storeCliToken("ws-dir", "stwin_probe_secret");
      assert.ok(chmodCalls >= 1, "harness failure: the no-op chmod never reached the store");
      assert.equal(oct(mode(STORE)), "0700", "the store directory was created listable by others");
    } finally {
      chmodOn();
    }
  });

  it("an existing loose (0755) store directory is tightened to 0700 on write", () => {
    fs.mkdirSync(STORE, { mode: 0o755 });
    assert.equal(oct(mode(STORE)), "0755", "harness failure: could not create a loose store dir");
    storeCliToken("ws-loose", "stwin_probe_secret");
    assert.equal(oct(mode(STORE)), "0700", "a loose store directory was left loose");
  });
});

describe("a workspace id cannot move the token out of the store", () => {
  const HOSTILE = ["x/../../outside", "../../../../escape", "a/b", "..", "ws\0nul"];

  for (const id of HOSTILE) {
    it(`fileSecretPath(${JSON.stringify(id)}) is a direct child of the store, named cli.token.*`, () => {
      const p = resolve(fileSecretPath(id));
      const rel = relative(STORE, p);
      assert.ok(!rel.startsWith("..") && !rel.includes(sep), `token path ${p} is not directly inside ${STORE}`);
      assert.match(rel, /^cli\.token\./);
    });
  }

  it("storing under a traversal id writes nothing outside the store directory", () => {
    const parent = dirname(STORE);
    fs.mkdirSync(STORE, { mode: 0o700 });
    const beforeList = fs.readdirSync(parent).sort();
    const r = storeCliToken("x/../../outside", "stwin_probe_secret");
    assert.equal(r.ok, true, `harness failure: store refused (${r.error})`);
    assert.deepEqual(fs.readdirSync(parent).sort(), beforeList, "a file appeared beside the store directory");
    assert.equal(fs.existsSync(join(ROOT, "outside")), false);
    const inside = fs.readdirSync(STORE).filter((f) => f.startsWith("cli.token."));
    assert.equal(inside.length, 1, `expected exactly one token file in the store, got ${inside}`);
    assert.equal(loadCliToken("x/../../outside"), "stwin_probe_secret");
  });
});

describe("resolveActiveToken refuses a link that is not this workspace's", () => {
  it("control: a complete matching link resolves", () => {
    const r = resolveActiveToken({ workspace_id: "ws-a", expected_workspace_id: "ws-a", token: "stwin_x" }, {
      MORNING_TOKEN_TTL_MS: "0",
    });
    assert.deepEqual(r, { ok: true, token: "stwin_x" });
  });

  it("a link with no workspace_id is missing_credential, even when a token is present", () => {
    const r = resolveActiveToken({ token: "stwin_x" }, { MORNING_TOKEN_TTL_MS: "0" });
    assert.equal(r.ok, false, "a link with no workspace_id handed out a token");
    assert.equal(r.reason, "missing_credential");
  });

  it("a token linked to workspace A is refused when workspace B is expected", () => {
    const r = resolveActiveToken({ workspace_id: "ws-a", expected_workspace_id: "ws-b", token: "stwin_x" }, {
      MORNING_TOKEN_TTL_MS: "0",
    });
    assert.equal(r.ok, false, "workspace A's token was handed out for workspace B");
    assert.equal(r.reason, "wrong_workspace");
  });
});
