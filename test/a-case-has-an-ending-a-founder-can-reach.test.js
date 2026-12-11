/**
 * A case has an ending, and a founder can reach it.
 *
 * Two gaps, both measured at source before a line was written:
 *
 *   A. `close_case` was complete on the server — tenancy-checked, authorized,
 *      refusing a close with no closer — and had ZERO callers in `src/`. The
 *      server could end a case; the product could not. A case therefore had no
 *      ending a founder could reach, and `stats.resolved` was a tile that could
 *      only ever move if someone posted to the API by hand.
 *
 *   B. A case routed `reply` — the ordinary kind, and most of them — had no
 *      navigation entry. `customers` was a valid section reachable only through
 *      three CONDITIONAL doors: a `customer_case` in the judgment queue, a Brief
 *      href already carrying a `case_id`, and the Needs You link. Each requires
 *      the case to have first become an escalation, a bug, or a founder
 *      decision. Intake worked, routing worked, the row existed — and no screen
 *      showed it.
 *
 * The third thing these tests hold is the one that matters most, because it is
 * the one a close makes easy to get wrong. §38, and `docs/DIRECTION-2026-08-10`
 * the hard way: approve and deny once produced byte-identical behaviour, and the
 * fix was a vocabulary where approving an `unverified_close` explicitly does NOT
 * mean "call it done" — a founder tapping a button is not an independent
 * verifier. `closeCase` writes `answered_by_human` because OAuth here is
 * `gmail.readonly` and this repository contains no `messages/send` path. So the
 * surface may say a PERSON said the user answered. It may not say verified, resolved
 * on the system's own authority, or done.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { closeCase } from "../src/lib/os-api.js";
import { caseResolution, stateLabel } from "../src/lib/os-presentation.js";
import {
  ANSWERED_BY_HUMAN,
  MERGED_DUPLICATE,
  buildCustomerOpsView,
  isRealClosure,
} from "../base44/shared/customer-ops.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHELL = join(ROOT, "src/pages/OS.runtime.jsx");
const PANEL = join(ROOT, "src/components/CustomerOpsPanel.jsx");
const CURSOR_CSS = join(ROOT, "src/styles/os-cursor.css");
const LOOK_ROOM_CSS = join(ROOT, "src/styles/os-look-room.css");

const read = (p) => readFileSync(p, "utf8");
const shell = read(SHELL);
const panel = read(PANEL);
const css = read(CURSOR_CSS);
const lookRoomCss = read(LOOK_ROOM_CSS);

/** A client that records what the founder's action actually sent. */
function recordingClient(reply = { ok: true }) {
  const calls = [];
  return {
    calls,
    client: {
      functions: {
        invoke: async (name, data) => {
          calls.push({ name, data });
          return { data: reply };
        },
      },
    },
  };
}

/** An ordinary case: answered by replying. Not escalated, not a bug. */
function ordinaryCase(over = {}) {
  return {
    id: "case-ordinary",
    case_number: "CASE-1001",
    workspace_id: "ws-1",
    customer_email: "dana@acme.test",
    customer_name: "Dana",
    channel: "email",
    subject: "How do I export my data?",
    status: "open",
    priority: "normal",
    sentiment: "neutral",
    intent: "question",
    category: "how_to",
    assigned_role: null,
    needs_founder: false,
    needs_engineering: false,
    last_message_at: "2026-08-11T09:00:00.000Z",
    ...over,
  };
}

describe("B — an ordinary case is reachable in the running product", () => {
  it("the ordinary case is IN the payload, so navigation was the whole gap", () => {
    // If the producer dropped ordinary cases, a nav entry would fix nothing.
    // It does not: `cases` is every OPEN case, whatever it was routed to.
    const view = buildCustomerOpsView([ordinaryCase()], [], []);
    assert.equal(view.cases.length, 1, "an ordinary reply case must reach the panel");
    assert.equal(view.cases[0].id, "case-ordinary");
    // And it is NOT in the founder queue — nothing about it is critical. This is
    // exactly the case that had no door: present, routed, and unreachable.
    assert.equal(view.founder_queue.length, 0);
  });

  it("Cases is a nav entry under Work, beside Missions", () => {
    assert.match(
      shell,
      /\{ id: "customers", label: "Cases" \}/,
      "the sidebar must have a Cases door",
    );
    // Under Work, where Missions already is. `shell.indexOf('label:
    // "Decisions"')` used to anchor the end of this slice — but NAV_GROUPS
    // never writes that string; the group is called "Needs You"
    // (OS.runtime.jsx:117-118). indexOf returned -1, `slice(start, -1)` ran
    // to the file's second-to-last character, and the "work" slice below
    // was measured at 77,334 of the file's 83,035 chars — 93% of the whole
    // file, People and Setup included. Both assert.match calls below proved
    // only "this string exists somewhere after Work starts", never "this
    // string is under Work" — the one property this test exists to check.
    //
    // NAV_GROUPS writes each group's OWN `label:` before its `primary`, so
    // the group-level label is the FIRST occurrence of the literal text
    // within that group's object — and `label: "Work",` / `label:
    // "People",`, WITH the trailing comma that only the group-level
    // property carries, each occur exactly once in the whole file (the
    // nested `primary: { …, label: "Work" }` / `{ …, label: "People" }`
    // omit the comma, so they cannot match). Anchoring on those isolates
    // exactly the Work group from People, the group NAV_GROUPS actually
    // declares right after it.
    const workStart = shell.indexOf('label: "Work",');
    const peopleStart = shell.indexOf('label: "People",', workStart);
    assert.ok(workStart > -1, "NAV_GROUPS must still declare a Work group");
    assert.ok(peopleStart > workStart, "People must still be the group NAV_GROUPS declares right after Work");
    const work = shell.slice(workStart, peopleStart);
    // A bound on the slice itself, not just on what it contains: Work's own
    // text — label, primary, three items, closing punctuation — measures
    // under 1000 chars. If this ever creeps back toward file-length, the
    // anchors broke again, and this line says so before the two matches
    // below get the chance to keep passing for the wrong reason.
    assert.ok(
      work.length < 1000,
      `the Work slice must be one group, not the rest of the file (was ${work.length} chars)`,
    );
    assert.match(work, /id: "missions"/);
    assert.match(work, /id: "customers"/);
  });

  it("and a tab on a phone, where the sidebar does not exist at all", () => {
    // `.nav` is display:none below 1100px and nothing ever adds `.nav.open`,
    // so a sidebar-only entry would leave the ordinary case exactly as
    // unreachable for every founder holding a phone.
    //
    // This test used to grade `.mobile-tabs`, a flat scrolling row with a
    // literal `["customers", "Cases"]` entry. That element is dead on every
    // real phone. Its JSX only renders `<nav className="mobile-tabs">` when
    // `narrow` is true, and `narrow` flips at
    // `window.matchMedia("(max-width: 980px)")` — the exact width where
    // `.os-cursor .mobile-tabs { display: none; }` (os-look-room.css:555,
    // inside `@media (max-width: 980px)`) also switches on and outranks the
    // plain `.mobile-tabs { display: flex; ... }` rule in os-cursor.css on
    // specificity (0,2,0 vs 0,1,0) — same breakpoint, so source order could
    // not have saved it either, and os-look-room.css is imported after
    // os-cursor.css regardless (OS.runtime.jsx:79-80). So the bar this test
    // used to grade is either absent from the DOM or painted off the instant
    // it would matter, on every phone width there is.
    //
    // The nav that is actually on below 1100px is two pieces, both built
    // from the same NAV_GROUPS Cases lives in (see "Cases is a nav entry
    // under Work, beside Missions" above): `.doors-m` (OS.runtime.jsx:1529),
    // the primary doors — Brief, Needs You, Work, People, Setup — and
    // `.kids` (OS.runtime.jsx:1552), the open group's own items, which is
    // where Cases actually sits. Neither carries a `narrow &&` JS gate; CSS
    // alone turns them on, so there is no JS/CSS breakpoint mismatch left to
    // repeat the `.mobile-tabs` defect against.
    assert.match(
      lookRoomCss,
      /\.os-cursor \.doors-m \{[^}]*display: flex;[^}]*overflow-x: auto;/s,
      "the primary door row must actually turn on, and scroll rather than clip, below 1100px",
    );
    assert.match(
      lookRoomCss,
      /\.os-cursor \.kids \{[^}]*display: flex;/s,
      "an open group's own items must be shown, or Cases has no second step to reach",
    );
    assert.doesNotMatch(
      lookRoomCss,
      /\.os-cursor \.kids \{\s*display: none/,
      "kids may go dark only for being structurally empty (the :empty/:not(:has()) rule below) — " +
        "an outright display:none is the exact shape that silenced .mobile-tabs",
    );
    const doorsMStart = shell.indexOf('className="doors-m"');
    const kidsStart = shell.indexOf('className="kids"');
    assert.ok(doorsMStart > -1 && kidsStart > doorsMStart, "doors-m and kids must both exist, doors-m first");
    const doorsM = shell.slice(doorsMStart, kidsStart);
    assert.match(doorsM, /\{NAV_GROUPS\.map/, "the primary door row is built from the same NAV_GROUPS Cases lives in");
    assert.match(doorsM, /\{g\.primary\.label\}/, "every group's primary — Work included — becomes a door button");
    const kidsEnd = shell.indexOf("<main", kidsStart);
    const kids = shell.slice(kidsStart, kidsEnd);
    assert.match(kids, /\{NAV_GROUPS\.map/, "the second-step row is built from the same NAV_GROUPS Cases lives in");
    assert.match(kids, /g\.items\.map/, "an open group's own items render, not just its primary label");
    assert.match(kids, /\{it\.label\}/, "every item's own label — Cases included — is what actually renders");
    // No code path opens `.nav` as a drawer, so doors-m + kids really are the
    // whole of mobile navigation. If that ever changes, this test is the
    // place that says to revisit it.
    // Renamed from "nav" to "doors" (a92403a, a CSS-class-only rename of the
    // primary nav from a left sidebar to a top bar); still a static literal,
    // still hidden below 1100px by `.os-cursor .bar nav.doors { display: none; }`
    // (os-look-room.css:533, inside `@media (max-width: 1100px)` — not 980px).
    assert.match(shell, /<nav className="doors" aria-label="Primary">/);
  });

  it("neither doors-m nor kids sits behind a JS viewport gate — CSS alone decides", () => {
    // The comment on the previous test claims "Neither carries a `narrow &&`
    // JS gate; CSS alone turns them on" — and until this line, nothing ever
    // checked that mechanically. This is the exact defect class that killed
    // `.mobile-tabs`: a JS-level truthiness gate a few characters upstream
    // of an element CSS *also* gates on a viewport breakpoint, so the two
    // can silently disagree and the element goes dark for every real phone
    // while a desktop-width `node --test` run stays green. Measured:
    // wrapping the kids row in `{!narrow && (…)}` in OS.runtime.jsx hides
    // Cases on every phone and passes 3066/3066 today, because nothing
    // before this line ever read the JSX immediately upstream of `.kids`
    // or `.doors-m`.
    //
    // The check: take the source immediately before each element's own
    // opening tag and require that, once trailing whitespace is stripped,
    // it does NOT end in a bare identifier (optionally negated) followed
    // by `&& (` — the shape of `{narrow && (`, `{!narrow && (`, `{isNarrow
    // && (`, `{mobile && (`, or any other single-flag rename of the same
    // gate. It is deliberately not anchored on the literal name `narrow`,
    // so renaming the state variable does not silently reopen this hole —
    // that generalization is proved below against `{mobile && (`, a name
    // this file never mentions.
    //
    // What this CANNOT see, and must not be read as covering: a gate
    // expressed a THIRD way — a ternary (`cond ? <div className="kids">…
    // : null`), a gate applied several JSX ancestors above this element
    // rather than immediately before it, a gate hidden inside a helper
    // call (`{shouldShowKids() && (`), or a compound condition (`a && b &&
    // (`) where no single bare identifier sits next to `&&`. Any of those
    // still needs a human reading the diff.
    const gateImmediatelyBefore = (index) => {
      const before = shell.slice(Math.max(0, index - 200), index);
      return /!?\s*[A-Za-z_$][\w$]*\s*&&\s*\(\s*$/.test(before);
    };
    const doorsMTagStart = shell.indexOf('<div className="doors-m">');
    const kidsTagStart = shell.indexOf('<div className="kids">');
    assert.ok(doorsMTagStart > -1, "doors-m's own opening tag must exist to check what precedes it");
    assert.ok(kidsTagStart > -1, "kids' own opening tag must exist to check what precedes it");
    assert.ok(
      !gateImmediatelyBefore(doorsMTagStart),
      "doors-m must not sit behind a narrow-style JS viewport gate — CSS alone decides, per the comment above",
    );
    assert.ok(
      !gateImmediatelyBefore(kidsTagStart),
      "kids — where Cases actually lives on a phone — must not sit behind a narrow-style JS viewport gate",
    );
  });

  it("Needs You stops claiming to be the active section when the user is on Cases", () => {
    // It said so when Needs You was the only way in. With a real door under
    // Work, that mapping lights two nav items for one section.
    assert.doesNotMatch(
      shell,
      /id === "decisions" && section === "customers"/,
      "decisions must not render active for the customers section",
    );
  });

  it('"← Needs You" appears only when Needs You is where the user came from', () => {
    // From the nav it is a back button to somewhere the user has never been.
    assert.match(shell, /casesFrom === "decisions" && \(/);
    assert.match(shell, /setCasesFrom\("decisions"\)/);
    // The nav path clears it.
    const goSection = shell.slice(shell.indexOf("const goSection ="), shell.indexOf("/** Cases, arrived at"));
    assert.match(goSection, /setCasesFrom\(null\)/);
  });

  it("the case the user opens shows the timeline of its messages", () => {
    const messages = [
      {
        id: "m1", case_id: "case-ordinary", kind: "inbound", channel: "email",
        author_name: "Dana", body: "How do I export?", created_date: "2026-08-11T09:00:00.000Z",
      },
      {
        id: "m2", case_id: "case-ordinary", kind: "note", channel: "internal",
        author_name: "elena", body: "Pointed them at Settings → Export.", created_date: "2026-08-11T09:20:00.000Z",
      },
    ];
    const view = buildCustomerOpsView([ordinaryCase()], messages, []);
    assert.deepEqual(view.cases[0].timeline.map((t) => t.id), ["m1", "m2"]);
    assert.match(panel, /className="co-timeline"/);
    // An empty timeline says so rather than rendering a list that reads as
    // "nothing happened".
    assert.match(panel, /No messages stored on this case yet/);
  });
});

describe("A — the close has a surface, and it reaches the real handler", () => {
  it("close_case now has a caller in src/ — the gap this closed", () => {
    const api = read(join(ROOT, "src/lib/os-api.js"));
    assert.match(api, /action: "close_case"/);
    assert.match(shell, /closeCase\(client, workspaceId/);
    assert.match(panel, /onCloseCase\(row\.id/);
  });

  it("sends case_id and workspace_id to the action the server owns", async () => {
    const { client, calls } = recordingClient({ ok: true });
    await closeCase(client, "ws-1", { case_id: "case-ordinary", note: "Told their where export lives", status: "resolved" });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "workspace");
    assert.equal(calls[0].data.action, "close_case");
    assert.equal(calls[0].data.workspace_id, "ws-1");
    assert.equal(calls[0].data.case_id, "case-ordinary");
    assert.equal(calls[0].data.note, "Told their where export lives");
    assert.equal(calls[0].data.status, "resolved");
  });

  it("omits a note the user did not write rather than storing an empty one", async () => {
    const { client, calls } = recordingClient();
    await closeCase(client, "ws-1", { case_id: "c1", note: "", status: "" });
    assert.ok(!("note" in calls[0].data), "an unwritten note must not be sent");
    // No status means the handler's own default (`resolved`) decides, in one place.
    assert.ok(!("status" in calls[0].data));
  });

  it("the toast is the handler's own sentence, not a cheerier one beside it", () => {
    // `close_case` answers `sent: false` and a hint that says nothing was
    // emailed. This screen cannot know whether a reply was really sent, so it
    // does not get an opinion — same rule the objective toast follows with `next`.
    assert.match(shell, /setToast\(res\?\.hint/);
    assert.doesNotMatch(shell, /setToast\("Case resolved/);
  });

  it("the button says what it does, and never offers to verify anything", () => {
    assert.match(panel, /I answered this — close it/);
    // Closing must refuse to sound like send/verify. Either spelling of the
    // no-email promise is fine; inventing a verify affordance is not.
    assert.match(panel, /Closing does not send email|Nothing is emailed from here/);
    for (const lie of [/>\s*Verify/, /Mark as verified/, /Mark done/, /Confirm resolved/]) {
      assert.doesNotMatch(panel, lie, `the close surface must not offer ${lie}`);
    }
  });

  it("local preview promises exactly what the server promises, word for word", () => {
    // The preview answers `close_case` so the close can be exercised on a
    // laptop, and it calls the REAL shared `closeCase` — but the `hint` the
    // toast shows is a STRING, and a duplicated string is a string that drifts
    // into a friendlier promise than the server ever made. So it is compared,
    // not trusted.
    const entry = read(join(ROOT, "base44/functions/workspace/entry.js"));
    const dev = read(join(ROOT, "src/lib/dev-client.js"));
    // Anchored on the sentence both sides share and terminated at the end of
    // the property, NOT on the second sentence. The second sentence is the one
    // that changes -- it changed the hour a sender shipped -- and when it does,
    // this test should fail on the PROMISE, not on regex maintenance.
    const hint = /hint: ("The case is resolved[\s\S]*?")(?=,\s*\n)/;
    const fromServer = hint.exec(entry);
    const fromPreview = hint.exec(dev);
    assert.ok(fromServer, "the handler's hint moved — find it and re-bind this test");
    assert.ok(fromPreview, "local preview must answer close_case, or the close cannot be tried");
    // The RUNTIME string, not the source formatting: both sides split the
    // sentence across lines, and where the `+` falls is not a promise.
    const joined = (s) => s.replace(/"\s*\+\s*"/g, "").replace(/^"|"$/g, "");
    assert.equal(
      joined(fromPreview[1]),
      joined(fromServer[1]),
      "preview and server must make the same promise",
    );
    assert.match(joined(fromServer[1]), /^The case is resolved because you say you answered/);
    // And the preview must not invent its own closing rule.
    assert.match(dev, /closeCase\(sr, \{/);
    assert.doesNotMatch(dev, /closed_reason: "/, "the preview may not write a closure reason of its own");
  });

  it("a case that already ended offers no close button", () => {
    // The handler refuses a second close ("case is already resolved"); the
    // surface must not present an action whose only outcome is that error.
    assert.match(panel, /caseResolution\(selected\)\.state === "open" &&/);
  });
});

describe("the ending names who made it, or says Unknown", () => {
  it("an open case makes no claim at all", () => {
    const r = caseResolution(ordinaryCase());
    assert.equal(r.state, "open");
    assert.equal(r.source, "case.status");
  });

  it("a closed case names the PERSON, and cites the field that says so", () => {
    const r = caseResolution(ordinaryCase({
      status: "resolved",
      closed_reason: ANSWERED_BY_HUMAN,
      closed_by: "sam@example.test",
    }));
    assert.equal(r.state, "answered");
    assert.equal(r.label, "Answered by sam@example.test");
    assert.equal(r.source, "case.closed_by");
    assert.equal(r.closedBy, "sam@example.test");
  });

  it("a merged duplicate is not a resolution, on the surface either", () => {
    const row = ordinaryCase({ status: "closed", closed_reason: MERGED_DUPLICATE });
    // The server already excludes it from `stats.resolved`.
    assert.equal(isRealClosure(row), false);
    const r = caseResolution(row);
    assert.equal(r.state, "merged");
    assert.equal(r.label, "Merged duplicate");
    assert.doesNotMatch(r.label, /resolved|answered/i);
  });

  it("a terminal case that names no closer is UNKNOWN, never Resolved", () => {
    // What a half-written close looks like. §38: the flattering default here
    // would be to read "Resolved" off the status column alone.
    for (const row of [
      ordinaryCase({ status: "resolved" }),
      ordinaryCase({ status: "closed", closed_reason: ANSWERED_BY_HUMAN, closed_by: "" }),
      ordinaryCase({ status: "resolved", closed_reason: "something_new" }),
    ]) {
      const r = caseResolution(row);
      assert.equal(r.state, "unknown", `${JSON.stringify(row.closed_reason)} must not resolve`);
      assert.equal(r.label, "Unknown");
      assert.equal(r.source, null, "an unknown ending cites nothing, because nothing made it");
    }
  });

  it("no branch of the derivation can say verified, done or complete", () => {
    const rows = [
      ordinaryCase(),
      ordinaryCase({ status: "resolved", closed_reason: ANSWERED_BY_HUMAN, closed_by: "a@b.test" }),
      ordinaryCase({ status: "closed", closed_reason: MERGED_DUPLICATE }),
      ordinaryCase({ status: "resolved" }),
      null,
    ];
    for (const row of rows) {
      assert.doesNotMatch(caseResolution(row).label, /verified|done|complete/i);
    }
  });

  it("a case CARD can never claim an ending, because it carries none", () => {
    // `caseCard` projects no `closed_by`/`closed_reason`, and `cases` is
    // open-only. So the list cannot fabricate a resolution; and if a closed row
    // ever reached it, it would read Unknown rather than Resolved.
    const view = buildCustomerOpsView([ordinaryCase()], [], []);
    const card = view.cases[0];
    assert.ok(!("closed_by" in card));
    assert.equal(caseResolution(card).state, "open");
    assert.equal(caseResolution({ ...card, status: "resolved" }).state, "unknown");
  });
});

describe("the pill the previous lane left with no dot", () => {
  it("`unknown` has a rule now, and it is not another filled colour", () => {
    assert.equal(stateLabel("unknown"), "Unknown");
    assert.match(css, /\.st\.unknown i \{[^}]*background: transparent/);
    // Hollow, so it cannot be mistaken for Offline — which is a FACT about a
    // worker, not the absence of a determination.
    assert.match(css, /\.st\.unknown i \{[^}]*box-shadow: inset/);
    assert.notEqual(
      /\.st\.unknown i \{([^}]*)\}/.exec(css)[1].includes("var(--ok)"),
      true,
      "unknown must never render as success",
    );
  });

  it("an asserted ending is blue, not green", () => {
    // Green on this surface means something was demonstrably in flight or came
    // back passing. `answered_by_human` is their word about a reply this
    // deployment could not have watched leave.
    assert.match(css, /\.st\.asserted i \{ background: var\(--info\); \}/);
    assert.match(panel, /answered: "asserted"/);
    const dots = /const RESOLUTION_DOT = \{([^}]*)\}/.exec(panel)[1];
    assert.doesNotMatch(dots, /working|creating|thinking|reviewing/, "no resolution may take a green dot");
  });
});
