/*
 * THE SELF-HOST DOCS GIVE THE FIX THAT WAS MEASURED, AND THE STEP THE OFFICE REQUIRES.
 *
 * Measured 2026-10-29 by a non-root user following README.md and SELF-HOST.md
 * on Linux, Docker Engine 29.9.1 (STRANGER-WALK, 2026-10-29):
 *
 *   1. With `"ip": "127.0.0.1"` in the daemon's config — the fix README.md,
 *      SELF-HOST.md and the ⚠ of `npm run selfhost` all gave — `npm run selfhost`
 *      still printed "⚠ Docker published 54321, 54322 on ALL network interfaces",
 *      and `docker ps` showed 0.0.0.0:54321 and 0.0.0.0:54322. The Supabase CLI
 *      runs its containers on a network of its own; "ip" covers only Docker's
 *      default bridge (a container started on that bridge, same daemon, was bound
 *      to 127.0.0.1). With `default-network-opts` →
 *      `com.docker.network.bridge.host_binding_ipv4: 127.0.0.1`, then
 *      `selfhost:down` and `npm run selfhost`, the same command printed
 *      "✓ every published port is bound to this machine's loopback only" and
 *      `docker ps` showed 127.0.0.1:54321 and 127.0.0.1:54322.
 *
 *   2. Hiring with a repository the office has not registered is refused ("Not
 *      hired — repository not registered for this workspace"), and the worker
 *      claims only missions registered under the owner/name of its checkout's
 *      `origin` (otherwise: "nothing to claim on repos/ledger — 1 queued
 *      mission(s) registered to stranger/ledger", exit 0). SELF-HOST.md's three
 *      steps said neither, so a reader following them could not hire.
 *
 * Rule 9: a guard over prose is tested against a reformatted restatement of the
 * claim it forbids — see the last test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exposureWarning, lanDecision } from "../scripts/selfhost/lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

/** Markdown/JS prose as words: emphasis, code ticks and line wraps do not change meaning. */
const words = (s) => String(s).replace(/[`*]/g, "").replace(/\s+/g, " ").trim();

/** Paragraphs (blank-line separated, or list items), each as words. */
const paragraphs = (s) => String(s).split(/\n\s*\n|\n(?=\s*[-*]\s|\s*\d+\.\s)/).map(words).filter(Boolean);

const IP_KEY = /"ip"\s*:\s*"127\.0\.0\.1"/;
const SAYS_NOT_ENOUGH = /not enough|does not (reach|cover|apply)|is not the fix|did not keep|only (to|for|covers?) (Docker's )?default bridge/i;
const MEASURED_FIX = /com\.docker\.network\.bridge\.host_binding_ipv4/;

/** Every paragraph that offers `"ip": "127.0.0.1"` must say, in that paragraph, that it is not enough. */
function ipOfferedAsTheFix(text) {
  return paragraphs(text).filter((p) => IP_KEY.test(p) && !SAYS_NOT_ENOUGH.test(p));
}

const SOURCES = {
  "README.md": () => read("README.md"),
  "SELF-HOST.md": () => read("SELF-HOST.md"),
  "the ⚠ npm run selfhost prints": () => exposureWarning([{ hostPort: 54321, bind: "0.0.0.0" }, { hostPort: 54322, bind: "0.0.0.0" }]).join("\n"),
};

for (const [name, get] of Object.entries(SOURCES)) {
  test(`${name}: the way to keep 54321/54322 on this machine is the one measured to work (host_binding_ipv4), not "ip" alone`, () => {
    const text = get();
    assert.match(words(text), MEASURED_FIX, `${name} does not name default-network-opts → com.docker.network.bridge.host_binding_ipv4`);
    assert.deepEqual(ipOfferedAsTheFix(text), [], `${name} offers "ip": "127.0.0.1" as the fix — measured not to keep the Supabase CLI's ports on loopback`);
  });
}

test("the ⚠ names the ports, says the stack must be recreated, and is what bin/selfhost.mjs prints", () => {
  const lines = exposureWarning([{ hostPort: 54321, bind: "0.0.0.0" }, { hostPort: 54322, bind: "0.0.0.0" }]);
  const t = words(lines.join("\n"));
  assert.match(t, /54321, 54322 on ALL network interfaces \(0\.0\.0\.0\)/);
  assert.match(t, /selfhost:down/, "a network that already exists keeps its old binding: the warning must say to recreate it");
  const bin = read("bin/selfhost.mjs");
  // bin prints lanDecision's lines; with ports on 0.0.0.0 those lines are this warning.
  assert.match(bin, /lanDecision\(\{ psOk: ps\.code === 0, exposed, allowLan \}\)/, "bin/selfhost.mjs does not decide through lanDecision");
  assert.match(bin, /for \(const line of verdict\.lines\) say\(line\)/, "bin/selfhost.mjs does not print lanDecision's lines — the tested text would not be the printed text");
  const exposed = [{ hostPort: 54321, bind: "0.0.0.0" }];
  for (const allowLan of [false, true]) {
    assert.deepEqual(lanDecision({ psOk: true, exposed, allowLan }).lines.slice(0, exposureWarning(exposed).length), exposureWarning(exposed));
  }
  assert.doesNotMatch(bin, /daemon\.json/, "bin/selfhost.mjs carries its own copy of the fix text again");
});

test("SELF-HOST.md's steps register the repository, by its origin's owner/name, before the hire", () => {
  const md = read("SELF-HOST.md");
  const steps = md.slice(md.indexOf("When it finishes it prints what to do next"), md.indexOf("## What happens when you run it"));
  assert.ok(steps.length > 200, "the numbered steps after `npm run selfhost` were not found");
  const t = words(steps);
  const register = t.search(/register (the|that|your) repository/i);
  const hire = t.search(/Hire an employee/);
  assert.ok(register >= 0, "the steps never say to register the repository — the office refuses the hire without it");
  assert.ok(hire >= 0, "the steps no longer say to hire an employee");
  assert.ok(register < hire, "registering the repository comes after the hire it is required for");
  assert.match(t, /owner\/name/);
  assert.match(t, /origin/, "the steps do not say which owner/name — the worker matches the checkout's origin");
  assert.match(t, /Check code/, "the approval page asks for Check code before Approve this machine");
});

test("rule 9: the guard sees the forbidden fix when it is reformatted", () => {
  const restated = [
    "To keep them local, set **`\"ip\"`**:",
    "   `\"127.0.0.1\"` in the daemon's config and restart it.",
    "",
    "- **The fix:** `\"ip\"  :  \"127.0.0.1\"` in daemon.json.",
  ].join("\n");
  assert.equal(ipOfferedAsTheFix(restated).length, 2);
  assert.equal(ipOfferedAsTheFix(`Setting "ip": "127.0.0.1" alone is not enough here.`).length, 0);
});
