/**
 * THE PAID LICENSE KEY WAS WRITTEN 0644.
 *
 * `morning activate morn_…` puts the key in `~/.morning/state.json`.
 * `saveState` called `mkdirSync(DIR, {recursive:true})` and
 * `writeFileSync(STATE, …, "utf8")` — neither with a mode — so on a default
 * umask the directory landed 0755 and the file 0644, with the key inside it.
 * Measured 2026-09-17.
 *
 * SECURITY.md is explicit about which half of this is a finding. Same-uid
 * access is "the documented boundary, not a vulnerability"; what IS a finding is
 * "a path that WIDENS those permissions, writes a secret somewhere else, or logs
 * one". 0644 is not the same-uid boundary — it is every uid on the machine — and
 * `lib/credential-store.js`'s `fileSet` had the right shape (0700 / 0600, plus a
 * chmod) two files away the whole time.
 *
 * THIS ASSERTS MODE BITS, NOT READABILITY, and that is deliberate: the container
 * this suite runs in is uid 0, and root can read a 0600 file, so a "can another
 * user read it?" test would pass here whatever the mode was. A check that cannot
 * fail is not a check.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";

const SECRET = "test-license-signing-secret";
const paidKey = () => {
  const body = "a".repeat(32);
  const mac = createHmac("sha256", SECRET).update(`morning-v1:${body}`).digest("hex").slice(0, 16);
  return `morn_${body}${mac}`;
};

/** license.js reads homedir() at module load, so HOME is set before the import. */
async function inSandboxHome(t, before) {
  const home = mkdtempSync(join(tmpdir(), "morning-licensehome-"));
  const realHome = process.env.HOME;
  const realSecret = process.env.MORNING_LICENSE_SECRET;
  process.env.HOME = home;
  process.env.MORNING_LICENSE_SECRET = SECRET;
  t.after(() => {
    process.env.HOME = realHome;
    if (realSecret === undefined) delete process.env.MORNING_LICENSE_SECRET;
    else process.env.MORNING_LICENSE_SECRET = realSecret;
    rmSync(home, { recursive: true, force: true });
  });
  if (before) before(home);
  const mod = await import(`../lib/license.js?home=${encodeURIComponent(home)}`);
  return { home, mod, dir: join(home, ".morning"), state: join(home, ".morning", "state.json") };
}

const mode = (p) => statSync(p).mode & 0o777;

test("activating a paid license writes the key 0600 in a 0700 directory", async (t) => {
  const { mod, dir, state } = await inSandboxHome(t);
  const key = paidKey();
  assert.deepEqual(mod.activate(key), { ok: true }, "the fixture key is not a valid license");

  // The secret really is in there — otherwise this test would be guarding an
  // empty file and would still be green.
  assert.match(readFileSync(state, "utf8"), new RegExp(key), "the license key is not in state.json");

  assert.equal(
    mode(state).toString(8), "600",
    `~/.morning/state.json holds the license key at mode ${mode(state).toString(8)} — every uid on this machine can read it`,
  );
  assert.equal(
    mode(dir).toString(8), "700",
    `~/.morning is mode ${mode(dir).toString(8)} — the directory the key sits in is world-traversable`,
  );
});

test("and it NARROWS a state.json an older morning already left world-readable", async (t) => {
  /* The mode argument to mkdirSync/writeFileSync only applies on CREATE. Every
   * machine that ever ran the unfixed code already has the 0755 directory and
   * the 0644 file, and on those machines a mode-only fix changes nothing at all
   * — which is why `credential-store.js` chmods as well, and why this does. */
  const { mod, dir, state } = await inSandboxHome(t, (home) => {
    const d = join(home, ".morning");
    mkdirSync(d, { recursive: true });
    chmodSync(d, 0o755);
    writeFileSync(state_of(d), JSON.stringify({ license: null, runs: {} }));
    chmodSync(state_of(d), 0o644);
  });
  assert.equal(mode(dir).toString(8), "755", "HARNESS: the pre-existing wide mode was not set up");
  assert.equal(mode(state).toString(8), "644", "HARNESS: the pre-existing wide mode was not set up");

  assert.deepEqual(mod.activate(paidKey()), { ok: true });

  assert.equal(
    mode(state).toString(8), "600",
    "an existing world-readable state.json stayed world-readable once the key was written into it",
  );
  assert.equal(mode(dir).toString(8), "700", "an existing world-traversable ~/.morning stayed that way");
});

function state_of(dir) {
  return join(dir, "state.json");
}

test("a free-tier run counter is written with the same modes — same file, same key", async (t) => {
  /* `recordRun` saves through the same `saveState`, and on a paid machine that
   * file still holds the key. A second writer with a looser mode would undo the
   * first. */
  const { mod, dir, state } = await inSandboxHome(t);
  assert.equal(mod.recordRun().ok, true);
  assert.equal(mode(state).toString(8), "600");
  assert.equal(mode(dir).toString(8), "700");
});
