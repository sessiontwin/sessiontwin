// scripts/provision-participant-user.sh picked uid 1 — macOS `daemon` — for the
// isolated participant account on any Mac with no account in 301-499.
//
//   NEXT_ID=$(( $(dscl … | awk … | sort -n | tail -1 || echo 300) + 1 ))
//
// `tail` exits 0 on empty input, so the `|| echo 300` fallback was dead, the
// substitution was empty, and `$(( + 1 ))` is 1. With --apply the script would
// have run `dscl . -create /Users/stwin-agent UniqueID 1`; its later "distinct
// uid" check compares only against the founder's uid, so it would have called
// that isolation. (Audit stwin-cli-fleet-hooks-6, reproduced with dscl stubbed.)
//
// The distinguishing observable: the UniqueID in the dry run's
// `would run: sudo dscl . -create … UniqueID <n>` line, with `dscl` and `sudo`
// stubbed on PATH so the dry run is hermetic on any OS. The exit status is
// asserted every time, so a script that never ran cannot pass for one that
// refused.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "./helpers/scratch.js";
import { ran } from "./helpers/spawn.js";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "provision-participant-user.sh");

/**
 * Run the dry run against a fake directory service.
 * @param {string[]} users  `<name> <uid>` lines `dscl . -list /Users UniqueID` prints
 * @param {{groupTaken?: string, expect?: number}} [o]
 */
function dryRun(users, { groupTaken = "", expect = 0 } = {}) {
  const dir = scratch("provision-uid-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // dscl: `-list` prints the users; `-search /Groups PrimaryGroupID <n>` finds
  // a record only for the gid named in DSCL_GROUP_TAKEN; anything else, nothing.
  writeFileSync(join(bin, "dscl"), `#!/bin/sh
case "$2" in
  -list) printf '%s\\n' "$DSCL_USERS" ;;
  -search)
    if [ "$3" = "/Groups" ] && [ -n "$DSCL_GROUP_TAKEN" ] && [ "$5" = "$DSCL_GROUP_TAKEN" ]; then
      echo "somegroup		PrimaryGroupID = ( $5 )"
    fi ;;
esac
exit 0
`, { mode: 0o755 });
  // sudo: refuse everything, so the dry run's reachability probe runs nothing real.
  writeFileSync(join(bin, "sudo"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

  const r = ran("bash", [SCRIPT], {
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STWIN_DEFAULT_PARTICIPANT_USER: "stwin-uid-test-no-such-account",
      STWIN_REPO: dir,
      DSCL_USERS: users.join("\n"),
      DSCL_GROUP_TAKEN: groupTaken,
    },
  }, "provision-participant-user.sh (dry run)");
  const out = r.stdout + r.stderr;
  assert.match(out, /DRY RUN/, `harness failure: the script did not run its dry run:\n${out}`);
  // Past the DRY RUN banner the script ran; its exit status is the product's answer.
  assert.equal(r.status, expect,
    `provision-participant-user.sh exited ${r.status}, expected ${expect} ` +
    `(${expect ? "a refusal" : "a planned account"}):\n${out}`);
  const m = /UniqueID (\S+)\n/.exec(out);
  return { out, uid: m ? m[1] : null };
}

const TYPICAL = ["root 0", "daemon 1", "nobody -2", "_www 70", "_spotlight 89", "_analyticsd 263", "founder 501"];

describe("the participant account's uid", () => {
  test("is 301, not 1 (daemon), when no account sits in 301-499", () => {
    const { uid, out } = dryRun(TYPICAL);
    assert.notEqual(uid, "1", `the isolation account would be created with daemon's uid:\n${out}`);
    assert.equal(uid, "301", out);
  });

  test("is one past the highest service-range account (the existing behaviour, kept)", () => {
    const { uid, out } = dryRun([...TYPICAL, "_oahd 441"]);
    assert.equal(uid, "442", out);
  });

  test("is refused, not created, when its gid already names a group", () => {
    const { uid, out } = dryRun(TYPICAL, { groupTaken: "301", expect: 1 });
    assert.match(out, /REFUSED — uid\/gid 301 already belongs/, out);
    assert.equal(uid, null, `no dscl -create may be planned after a refusal:\n${out}`);
  });

  test("is refused when the service range is full, rather than spilling into 500+", () => {
    const { uid, out } = dryRun([...TYPICAL, "_last 499"], { expect: 1 });
    assert.match(out, /REFUSED — no free uid in the service range/, out);
    assert.equal(uid, null, out);
  });
});
