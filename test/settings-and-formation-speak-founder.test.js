/**
 * SETTINGS AND FORMATION SPEAK THE FOUNDER'S WORDS.
 *
 * THE GAP (2026-10-11). Settings → Connections is where every connect error
 * and onboarding step sends them, and on the Supabase plane it read as deploy
 * vocabulary: GitHub "Not on tip yet" in a warning pill directly beside a
 * sentence saying sign-in DOES list their repositories (one row, two opposite
 * claims); Gmail "Gmail OAuth + CX cases are not on Supabase tip yet"; the
 * Mac note "this plane cannot mint a terminal token". Formation's empty
 * recommendations said "Recommendations read connection_health — that call
 * FAILED", and its error fallbacks named the RPC.
 *
 * WHAT THIS FILE PROVES. The strings the user sees on those rows — evaluated from
 * the real source with the Supabase branch's inputs, not grepped — carry none
 * of `tip`, `plane`, `OAuth`, `CX` or `connection_health`, and say the same
 * true thing in their words:
 *   · GitHub reads "Repository list only" in a NEUTRAL pill (no ok, no warn)
 *     and is still `connected: false` — a list is not a connection;
 *   · Gmail reads "Not available yet", and Customer Ops stays Not staffed;
 *   · the Mac note sends them to setup;
 *   · a failed connection check keeps §38's meaning: the list is Unknown, not
 *     empty — and the fallbacks are non-empty sentences, never "".
 *
 * WHAT IT DOES NOT PROVE: any other visible sentence on these pages (other
 * "the plane gave no reason" fallbacks in Settings are outside this lane), or
 * how the pill looks — no visual oracle reads Settings.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NOT_STAFFED, UNKNOWN } from "../src/lib/honest-display.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");
const FORMATION = readFileSync(join(ROOT, "src/pages/Formation.jsx"), "utf8");

const JARGON = /\b(tip|plane|OAuth|CX)\b/i;
const RPC = /connection_health/;

function speaksFounder(text, where) {
  assert.equal(typeof text, "string", `${where}: not a string (${String(text)})`);
  assert.ok(text.trim().length > 0, `${where}: empty — silence is not a sentence`);
  assert.doesNotMatch(text, JARGON, `${where}: engineering vocabulary on their screen: ${JSON.stringify(text)}`);
  assert.doesNotMatch(text, RPC, `${where}: an RPC name on their screen: ${JSON.stringify(text)}`);
}

/** The source between two anchors; both must exist, in order. */
function between(src, from, to, startAt = 0) {
  const a = src.indexOf(from, startAt);
  assert.ok(a >= 0, `HARNESS: anchor not found: ${from}`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `HARNESS: end anchor not found after ${from}: ${to}`);
  return { text: src.slice(a + from.length, b), at: a };
}

/** Evaluate one JS expression lifted from the page, with named inputs. */
function evaluate(expr, scope = {}) {
  const keys = Object.keys(scope);
  return new Function(...keys, `return (${expr});`)(...keys.map((k) => scope[k]));
}

/** `className={`...`}` → the class string, evaluated. */
function pillClass(region, scope) {
  const m = /className=\{(`pill[^`]*`)\}/.exec(region);
  assert.ok(m, "HARNESS: no pill className in the region");
  return evaluate(m[1], scope).trim().split(/\s+/);
}

describe("Settings → Connections, Supabase branch, in their words", () => {
  const git = between(SETTINGS, 'id="conn-git"', "{repositories.length > 0 &&");
  const ghExpr = between(git.text, "const gh = isSupabase", ": githubConnectorStatus(").text.replace(/^\s*\?/, "");
  const gh = evaluate(ghExpr);

  it("GitHub says what it is: a repository list, not a connection", () => {
    assert.equal(gh.label, "Repository list only");
    assert.equal(gh.connected, false, "a repository list is not a connection");
    speaksFounder(gh.label, "GitHub pill");
    speaksFounder(gh.detail, "GitHub detail");
    assert.match(gh.detail, /No GitHub connection is kept/);
  });

  it("the GitHub pill is neutral — neither ok nor a warning about a working list", () => {
    const classes = pillClass(git.text, { gh });
    assert.deepEqual(classes, ["pill"], `pill classes: ${classes.join(" ")}`);
    // The other branch keeps its colours: a broken, unconnected status still warns.
    assert.ok(pillClass(git.text, { gh: { connected: false, label: "Broken" } }).includes("warn"));
    assert.ok(pillClass(git.text, { gh: { connected: true, label: "Connected" } }).includes("ok"));
  });

  const mail = between(SETTINGS, 'id="conn-mail"', "{isOwner && !isSupabase");
  const detailExpr = between(mail.text, "<p>", "</p>").text.trim().replace(/^\{|\}$/g, "");
  const pillExpr = between(mail.text, "<span", "</span>").text.replace(/^[^>]*>/, "").trim().replace(/^\{|\}$/g, "");
  const scope = { isSupabase: true, mailConnections: [] };

  it("Gmail says it is not available yet, and Customer Ops stays Not staffed", () => {
    const detail = evaluate(detailExpr, scope);
    const label = evaluate(pillExpr, scope);
    assert.equal(label, "Not available yet");
    assert.equal(detail, `Connecting a mailbox is not available yet — Customer Ops stays ${NOT_STAFFED}.`);
    speaksFounder(label, "Gmail pill");
    speaksFounder(detail, "Gmail detail");
    assert.doesNotMatch(label, /^Connected$/);
  });

  it("the Mac note sends them to setup", () => {
    // The note under the Mac row: the one gated on "not the owner, or this
    // platform cannot mint" — anchored there, since role === "unknown" recurs.
    const gate = SETTINGS.indexOf("{(!isOwner || !canMintCliToken(");
    assert.ok(gate >= 0, "HARNESS: the Mac note's gate moved");
    const note = between(SETTINGS, '{role === "unknown"', "</p>", gate);
    const expr = `role === "unknown"${note.text}`.trim().replace(/\}\s*$/, "");
    const owner = evaluate(expr, { role: "owner", isOwner: true, ownerUnread: "x" });
    assert.equal(owner, "Connect this machine from setup.");
    speaksFounder(owner, "Mac note (owner)");
    speaksFounder(evaluate(expr, { role: "member", isOwner: false, ownerUnread: "x" }), "Mac note (member)");
  });
});

describe("Formation: a failed connection check is Unknown, not empty — in their words", () => {
  function loadFn(source, name) {
    const start = source.indexOf(`export function ${name}(`);
    assert.ok(start >= 0, `HARNESS: ${name} is not exported from Formation.jsx`);
    const end = source.indexOf("\n}\n", start);
    return new Function(`${source.slice(start, end + 2).replace(/^export /, "")}\nreturn ${name};`)();
  }
  const healthFromSettled = loadFn(FORMATION, "healthFromSettled");

  it("the error fallbacks are founder sentences, never empty", () => {
    const nothing = healthFromSettled({ status: "fulfilled", value: null });
    assert.equal(nothing.health, null);
    assert.equal(nothing.error, "The connection check returned nothing");
    const failed = healthFromSettled({ status: "rejected", reason: undefined });
    assert.equal(failed.health, null);
    assert.equal(failed.error, "The connection check failed");
    speaksFounder(nothing.error, "fallback (nothing)");
    speaksFounder(failed.error, "fallback (rejected)");
    // A real reason is still passed through verbatim — the fallback is only a fallback.
    assert.equal(healthFromSettled({ status: "rejected", reason: new Error("edge 503") }).error, "edge 503");
  });

  it("the empty recommendation list says Unknown, not empty, and points at Retry", () => {
    const rec = between(FORMATION, '<div className="rec-empty">', "</div>");
    const m = /\{healthError\s*\?\s*(`[^`]*`|"[^"]*")/.exec(rec.text);
    assert.ok(m, "HARNESS: the healthError branch of rec-empty is not a literal");
    const line = evaluate(m[1], { UNKNOWN });
    assert.equal(line, `Your connections could not be checked just now, so this list is ${UNKNOWN}, not empty. Retry above.`);
    assert.match(line, new RegExp(`${UNKNOWN}, not empty`), "§38: the meaning is kept");
    speaksFounder(line, "rec-empty (health failed)");
  });
});
