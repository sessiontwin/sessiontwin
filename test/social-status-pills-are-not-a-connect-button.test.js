/**
 * "LINKEDIN · CONNECT" POSTED THE WORD "LINKEDIN" AS THE PUBLISHER KEY.
 *
 * The Accounts panel rendered four pills — `linkedin · Connect` and so on —
 * enabled whenever the deployment has a publisher, and their onClick passed
 * `a.network` to `onConnect`.
 *
 * `onConnect` is `handleConnectSocial`, whose single parameter is `apiKey`:
 *
 *     (apiKey) => connectSocialKey(client, workspaceId, apiKey)
 *       → workspace { action: "social_connect_key", api_key }
 *
 * The only other caller passes `keyDraft.trim()`, the field's real value. So the
 * pill posted `api_key: "linkedin"`, the publisher rejected it, and the Edge
 * answered 400 "The publisher did not accept that key." — which the view paints
 * in its red error panel, on a screen that is simultaneously showing them the
 * EMPTY Publisher key field. The user goes looking for a bad key that does not exist,
 * or concludes their publisher account is broken.
 *
 * THERE WAS NEVER AN ACTION FOR THAT CONTROL TO PERFORM. Connecting is not a
 * per-network operation here: one publisher key connects whatever accounts it
 * actually reaches, the field that takes it sits directly below, and
 * disconnecting has its own row of pills. The pills are a status. The only thing
 * wrong with them was the verb.
 *
 * So they are status chips now, and the word is "Not connected" — which is what
 * they were always saying.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\/.*$/gm, "");

const VIEW = read("src/components/os/views/SocialView.jsx");
const RUNTIME = read("src/pages/OS.runtime.jsx");

/** The Accounts pills, bounded by their own map. */
function accountPills() {
  const code = codeOf(VIEW);
  const at = code.indexOf("{accounts.map((a) => (");
  assert.ok(at > 0, "HARNESS: the accounts pills were not found");
  const end = code.indexOf("))}", at);
  assert.ok(end > at, "HARNESS: could not bound the accounts pills");
  return code.slice(at, end);
}

describe("PREMISE — onConnect takes a key, not a network", () => {
  it("its parameter is the publisher API key", () => {
    assert.match(RUNTIME, /const handleConnectSocial = useCallback\(\s*\n?\s*\(apiKey\) =>/);
    assert.match(RUNTIME, /connectSocialKey\(client, workspaceId, apiKey\)/);
  });

  it("and the field that supplies it is the other caller", () => {
    assert.match(codeOf(VIEW), /onConnect\(keyDraft\.trim\(\)\)/);
  });

  it("the Edge refusal the user read is real, and correct", () => {
    assert.match(
      read("supabase/functions/workspace/index.ts"),
      /The publisher did not accept that key/,
    );
  });
});

describe("THE DEFECT — a status pill was posting a key", () => {
  it("the pills do not call onConnect at all", () => {
    assert.doesNotMatch(
      accountPills(),
      /onConnect/,
      "a status pill posts something to the publisher again",
    );
  });

  it("they are not controls", () => {
    assert.doesNotMatch(accountPills(), /<button/, "a chip that cannot act is rendered as a button");
    assert.doesNotMatch(accountPills(), /onClick/);
  });

  it("and none of them reads as a verb", () => {
    const pills = accountPills();
    assert.doesNotMatch(pills, /: "Connect"/);
    assert.match(pills, /: "Not connected"/);
  });
});

describe("everything the panel said that was true, it still says", () => {
  const pills = accountPills();

  it("Blocked, with the reason on it", () => {
    assert.match(pills, /!a\.configured\s*\n?\s*\? "Blocked"/);
    assert.match(pills, /a\.blocked_reason/);
  });

  it("Connected only from a row", () => {
    assert.match(pills, /a\.status === "connected"\s*\n?\s*\? "Connected"/);
  });

  it("Needs reconnect stays a distinct state", () => {
    assert.match(pills, /"Needs reconnect"/);
  });

  it("the real Connect control is untouched, and still needs a key", () => {
    const code = codeOf(VIEW);
    assert.match(code, /Connect accounts/);
    assert.match(code, /disabled=\{busy \|\| !keyDraft\.trim\(\)\}/);
    assert.match(code, /id="social-key"/);
    assert.match(code, /type="password"/);
  });

  it("and disconnecting still has its own row", () => {
    assert.match(codeOf(VIEW), /onDisconnect\(a\.network\)/);
  });
});
