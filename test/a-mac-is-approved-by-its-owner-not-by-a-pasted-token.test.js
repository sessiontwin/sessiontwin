/**
 * THE PAGE WHERE THE USER APPROVES A MAC — WHAT IT SHOWS AND WHAT IT MAY NOT SAY.
 *
 * `morning connect` prints `/settings?pair=<code>`. This suite runs the page's
 * decisions (`src/lib/approve-mac.js`) and reads the page and the router for
 * the two things a source scan can honestly check: the approval page is what
 * `/settings?pair=` renders, and the page never tells them a Mac is connected
 * when all the user did was approve it. The plane's half is graded by
 * supabase/test/a-mac-is-connected-by-a-code-the-user-approves.test.mjs.
 *
 * NOT MEASURED HERE: the page in a browser. No browser journey drives it.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PAIR_PARAM,
  isPairingSearch,
  codeFromSearch,
  ownedWorkspaces,
  approvalWorkspace,
} from "../src/lib/approve-mac.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("which /settings load is an approval", () => {
  it("only one carrying ?pair", () => {
    assert.equal(PAIR_PARAM, "pair");
    assert.equal(isPairingSearch("?pair=BCDF-GHJK"), true);
    assert.equal(isPairingSearch("?pair="), true, "an empty code still opens the page, to type it");
    assert.equal(isPairingSearch(""), false);
    assert.equal(isPairingSearch("?tab=plan"), false);
  });

  it("reads the code a link carries (never used to pre-fill — SEC-12), and drops anything that is not one", () => {
    assert.equal(codeFromSearch("?pair=BCDF-GHJK"), "BCDF-GHJK");
    assert.equal(codeFromSearch("?pair=bcdfghjk"), "BCDF-GHJK");
    assert.equal(codeFromSearch("?pair=AEIO-UBCD"), "", "a vowel is outside the alphabet — never repaired");
    assert.equal(codeFromSearch("?pair=%3Cscript%3E"), "");
    assert.equal(codeFromSearch("?other=1"), "");
  });
});

describe("whose company the approval goes to", () => {
  const list = [
    { id: "w1", name: "Theirs", owner_email: "Founder@Example.com" },
    { id: "w2", name: "Also theirs", owner_email: "founder@example.com" },
    { id: "w3", name: "Someone else's", owner_email: "boss@example.com" },
  ];

  it("only companies the user owns, compared the way the plane compares", () => {
    assert.deepEqual(ownedWorkspaces(list, " founder@example.com ").map((w) => w.id), ["w1", "w2"]);
    assert.deepEqual(ownedWorkspaces(list, ""), []);
  });

  it("the one the user last had open when the user owns it, else them first", () => {
    assert.equal(approvalWorkspace(list, "founder@example.com", "w2").id, "w2");
    assert.equal(approvalWorkspace(list, "founder@example.com", "w3").id, "w1",
      "a remembered company the user does not own must not be the approval target");
  });

  it("none — no button at all — for someone who owns no company", () => {
    assert.equal(approvalWorkspace(list, "teammate@example.com", "w3"), null);
  });
});

describe("the page and its route", () => {
  const app = read("src/App.jsx");
  const page = stripComments(read("src/pages/ApproveMac.jsx"));

  it("/settings?pair renders the approval page; every other /settings load is Settings", () => {
    assert.match(app, /<Route path="\/settings" element=\{<SettingsOrApproveMac \/>\} \/>/);
    assert.match(app, /isPairingSearch\(loc\.search\) \? <ApproveMac \/> : <Settings \/>/);
  });

  it("sends the three owner-only actions and nothing that mints", () => {
    for (const a of ["device_code_lookup", "device_code_approve", "device_code_deny"]) {
      assert.match(page, new RegExp(`"${a}"`), `${a} is not sent`);
    }
    assert.doesNotMatch(page, /create_cli_token|complete_device_pair|device_code_poll/);
  });

  it("shows what approving grants from the plane's own sentences, not its own", () => {
    assert.match(page, /waiting\.grants/);
    assert.match(page, /What approving grants/);
  });

  it("says the machine's name is self-reported, and when to deny", () => {
    assert.match(page, /what the machine reported about itself/);
    assert.match(page, /press Deny/);
  });

  it("never tells them the Mac is connected — approving hands nothing over by itself", () => {
    assert.doesNotMatch(page, /\bConnected\b/, "the page claims a connection it cannot see");
    assert.doesNotMatch(page, /is (now )?connected/i);
    assert.match(page, /done\.note/, "the decision sentence must be the plane's");
    assert.match(page, /morning doctor/);
  });

  it("a code the user already decided drops the buttons — a second press cannot look like a fresh choice (F175)", () => {
    assert.match(page, /DECIDED = "device_code_already_decided"/);
    const at = page.indexOf("async function decide(");
    const decide = page.slice(at, page.indexOf("\n  }\n", at));
    assert.match(decide, /ex\?\.data\?\.reason === DECIDED\) setWaiting\(null\)/,
      "after 'already approved' both buttons stayed live");
  });

  it("shows when the Mac asked, the one time fact the user can check against their own morning connect", () => {
    assert.match(page, /waiting\.requested_at/);
  });

  it("offers the buttons only once a company the user owns is known", () => {
    assert.match(page, /target === null &&/);
    assert.match(page, /Only a company&apos;s owner can connect a machine/);
    assert.match(page, /\{target && !done && \(/);
  });
});

/* SEC-12 remainder: the approver sees what the request reported about itself.
 * Distinguishing observable: the sentence for a lookup carrying
 * {country:"DE", agent:"node", requested_at: 3 minutes ago} — base: no such
 * helper and no line on the page; now: "Requested from Germany, …, 3 minutes ago". */
describe("the approver reads where the waiting request came from", async () => {
  const mod = await import("../src/lib/approve-mac.js");
  const NOW = Date.parse("2026-11-15T10:00:00Z");

  it("names the country, the client and how long ago, in that order", () => {
    assert.equal(typeof mod.requesterSentence, "function", "approve-mac.js has no requester sentence");
    const s = mod.requesterSentence({ country: "DE", agent: "node", requested_at: "2026-11-15T09:57:10Z" }, NOW, "en");
    assert.match(s, /^Requested from Germany, a Node\.js program .*, 2 minutes ago$/);
  });

  it("says what was not recorded instead of guessing", () => {
    const s = mod.requesterSentence({ country: null, agent: null, requested_at: null }, NOW, "en");
    assert.equal(s, "Requested from an unrecorded country, an unrecorded client, at an unrecorded time");
    assert.match(mod.requesterSentence({ country: "ZZZ", agent: "made-up", requested_at: "2026-11-15T10:00:00Z" }, NOW, "en"),
      /an unrecorded country, an unrecognised client, less than a minute ago/);
  });

  it("is null when the plane sent no requester at all (an older plane), so the page shows no line", () => {
    assert.equal(mod.requesterSentence(undefined, NOW), null);
  });

  it("covers every client family the plane can send", async () => {
    const plane = await import("../supabase/functions/_shared/device-code.ts");
    assert.deepEqual(Object.keys(mod.AGENT_FAMILY_WORDS), [...plane.REQUESTER_AGENT_FAMILIES]);
  });

  it("the page renders it beside the machine label, as reported, with when to deny", () => {
    const page = stripComments(read("src/pages/ApproveMac.jsx"));
    assert.match(page, /requesterSentence\(waiting\.requester\)/);
    assert.match(page, /as the request reported it/);
  });
});
