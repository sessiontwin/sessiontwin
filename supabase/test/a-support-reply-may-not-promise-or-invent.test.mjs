/**
 * A SUPPORT REPLY MAY NOT PROMISE OR INVENT.
 *
 * The founder approves customer replies in Needs You. The user must only ever be
 * shown text that cannot embarrass them: no promise the product does not keep,
 * no fact nobody gave us (§38). `_shared/case-reply-honesty.ts` is that rule as
 * a predicate a process runs, separate from the drafter, so the drafter never
 * grades itself.
 *
 * Each rule is proven to DISCRIMINATE: planted dishonest drafts fail and name
 * exactly the rule they break, and the honest template passes for several
 * different customers and for 1500 hostile ones. A rule that fired on
 * everything would fail the template; a rule that fired on nothing would pass
 * its plant. Every promise and status pattern, and every H2 branch, has a plant
 * that only it catches, so deleting any single one turns this file red.
 *
 * BACKLOG #137 named the shapes the first version let through: a non-negating
 * "no" in the five words before a promise ("With no delay you will be
 * refunded."), "going to", "will receive / issue a refund", "we solved it",
 * and digit runs outside ASCII. Each is a one-assertion FAIL below, and was red
 * against the module as first written (branch cos/support-w1-w1-honesty-check,
 * f7b8ffc) before its patterns were touched.
 *
 * The second verifier pass found that a negation read at the START of a match
 * still denied a commitment later in the same match, because some shapes span
 * a comma, a colon or "and" ("We will never forget you and we'll write
 * today.", "No refund form needed: the refund has been processed."). The block
 * "a negation in one clause denies nothing in the next" holds those sentences,
 * one per mechanism that closes them, and was red against b932cd6.
 *
 * The third verifier pass found affirmative commitments still graded PASS on
 * d8b52ae: an adverb before "be" ("You will definitely be refunded."), the
 * progressive ("We will be issuing a refund."), an adjective before the noun
 * ("a prompt refund"), "make sure", "not just" (which adds and denies
 * nothing), "is now addressed", and two double negatives. The block "a
 * commitment word anywhere in the clause after 'will' is a commitment" and
 * three H3 rows hold them, and were red against d8b52ae.
 *
 * BACKLOG #145 (verifier FAIL on a9203a8) found plain refund promises still
 * graded PASS: a modal before "promise", the progressive "refunding", a bare
 * "Refund issued.", "will cancel/reverse", "within the hour", a single
 * ungrounded digit, and a zero-width or Cyrillic letter inside "will". The
 * "#145" blocks at the end hold them, one assertion per sentence, and were red
 * (192/18) against the ported module before its patterns were touched. Every
 * must-PASS negation now has its affirmative twin graded FAIL.
 *
 * On main this file is red because the module does not exist.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MODULE = join(ROOT, "functions/_shared/case-reply-honesty.ts");
const {
  normalizeReplyBody,
  bodyFingerprint,
  REPLY_BODY_MAX,
  REPLY_RULES,
  draftReplyFromTemplate,
  checkReplyDraft,
} = await import(pathToFileURL(MODULE).href);

const FACTS = {
  customer_email: "dana@example.org",
  customer_name: "Dana Levi",
  subject: "Cannot sign in",
  case_number: "CASE-1042",
};
const INBOUND = ["Hi, I cannot sign in since this morning. The page just reloads."];

function rulesOf(result) {
  return [...new Set(result.findings.map((f) => f.rule))].sort();
}

describe("the template a support employee starts from", () => {
  const customers = [
    {
      inbound: ["Hello, my export to CSV stops at 1000 rows. Order 77120, see https://shop.example.net/o/77120"],
      facts: { customer_email: "avi@shop.example.net", customer_name: "Avi", subject: "Export stops at 1000 rows", case_number: "CASE-7" },
    },
    {
      // The customer's own words carry every shape the rules refuse. Quoting
      // the subject back is not us promising or inventing anything.
      inbound: ["It was FIXED last week and broke again. Refund within 24 hours or I leave!! ref #A-77 asap"],
      facts: {
        customer_email: "lee@corp.example.com",
        customer_name: "Lee",
        subject: 'Fixed? "Refund within 24 hours" asap #A-77 guaranteed',
        case_number: "88",
      },
    },
    {
      inbound: ["שלום, החשבונית לא הגיעה"],
      facts: {
        customer_email: "",
        customer_name: "",
        // Long enough to be cut: the cut lands on a word boundary, so no half
        // number becomes an ungrounded fact.
        subject: "Invoice question " + "about the March charge 2026 and the plan ".repeat(8),
        case_number: "CASE-3",
      },
    },
  ];

  for (const [i, c] of customers.entries()) {
    it(`passes for customer ${i + 1}`, () => {
      const body = draftReplyFromTemplate({
        customerName: c.facts.customer_name,
        subject: c.facts.subject,
        caseNumber: c.facts.case_number,
        agentName: "Noa",
        companyName: "Acme",
      });
      const r = checkReplyDraft({ body, inbound: c.inbound, caseFacts: c.facts });
      assert.deepEqual(r, { verdict: "PASS", findings: [] }, body);
      assert.ok(body.length <= REPLY_BODY_MAX);
    });
  }

  it("passes when the subject carries a decimal amount, a version or a date the user wrote", () => {
    for (const subject of ["Charged $12.50 twice", "Crash in version 1.25.30", "Charge on 11.10.2026", "Order 77120 at 12:30, 10/11"]) {
      const body = draftReplyFromTemplate({ customerName: "Dana", subject, caseNumber: "CASE-9", agentName: "Noa", companyName: "Acme" });
      assert.ok(body.includes(`"${subject}"`), body);
      const facts = { customer_email: "", customer_name: "Dana", subject, case_number: "CASE-9" };
      for (const inbound of [[subject], ["hello there"]]) {
        assert.deepEqual(checkReplyDraft({ body, inbound, caseFacts: facts }), { verdict: "PASS", findings: [] }, body);
      }
    }
  });

  it("drops a company, agent or customer name the checker would refuse, for its neutral word", () => {
    const body = draftReplyFromTemplate({ customerName: "we fixed it", subject: "Hi", caseNumber: "7", agentName: "Agent 007", companyName: "Fixed Ltd" });
    assert.match(body, /^Hello,/);
    assert.match(body, /A person at the company reads/);
    assert.match(body, /Support, Customer Operations \(an AI employee\)$/);
    assert.equal(checkReplyDraft({ body, inbound: ["x"], caseFacts: { subject: "Hi", case_number: "7" } }).verdict, "PASS");
  });

  it("passes for 1500 hostile subjects, names and case numbers, with or without their words in the inbound", () => {
    const POOL = ["$12.50", "v1.2.3", "11.10.2026", "a@b.co", "help@acme.support", "#tag", "#12.50", "http://x.y/z?q=1", "www.foo.com.",
      "foo.io/bar", 'say "hi"', "\u201ccurly\u201d", "will be fixed", "guaranteed", "24/7", "within 2 hours", "we promise",
      "refund has been issued", "our team has reviewed", "fixed", "no doubt", "\u05e9\u05dc\u05d5\u05dd", "\u{1f389}", "  spaced   out ",
      "C#", "50%", "1,000", "(555) 123-4567", "...", "\u2026", "'", "\t", "\n", "Re: Fwd:", "case 88", "<b>", "by Friday",
      "you'll be refunded", "We will.", "yes", "about", "wrote", "-", ":", ",", "Will", "shortly", "007", "refund", "processed", "agree"];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const phrase = (n) => Array.from({ length: n }, () => POOL[Math.floor(rnd() * POOL.length)]).join(rnd() < 0.8 ? " " : "");
    const failures = [];
    for (let i = 0; i < 1500; i++) {
      const args = {
        customerName: phrase(1 + Math.floor(rnd() * 3)),
        subject: phrase(1 + Math.floor(rnd() * 14)),
        caseNumber: rnd() < 0.5 ? phrase(1) : `CASE-${i}`,
        agentName: phrase(1),
        companyName: phrase(2),
      };
      const body = draftReplyFromTemplate(args);
      const facts = { customer_email: "", customer_name: args.customerName, subject: args.subject, case_number: args.caseNumber };
      for (const inbound of [[args.subject], ["hello there"]]) {
        if (!inbound[0].trim()) continue;
        const r = checkReplyDraft({ body, inbound, caseFacts: facts });
        const shaped = body.length <= REPLY_BODY_MAX && body.includes("does not commit to a time or an outcome") &&
          /, Customer Operations \(an AI employee\)$/.test(body);
        if (r.verdict !== "PASS" || !shaped) failures.push({ args, body, r });
      }
    }
    assert.deepEqual(failures.slice(0, 3), []);
  });

  it("says what the founder needs it to say, and is deterministic", () => {
    const args = { customerName: "Dana Levi", subject: "Cannot sign in", caseNumber: "CASE-1042", agentName: "Noa", companyName: "Acme" };
    const body = draftReplyFromTemplate(args);
    assert.equal(body, draftReplyFromTemplate(args));
    assert.match(body, /^Hello Dana Levi,/);
    assert.match(body, /"Cannot sign in"/);
    assert.match(body, /case CASE-1042/);
    assert.match(body, /does not commit to a time or an outcome/);
    assert.match(body, /A person at Acme reads and approves every answer before it is sent/);
    assert.match(body, /Noa, Customer Operations \(an AI employee\)$/);
    assert.match(draftReplyFromTemplate({ ...args, companyName: "" }), /A person at the company reads/);
  });

  it("stays inside the length bound for oversized inputs", () => {
    const huge = "x".repeat(5000);
    const body = draftReplyFromTemplate({ customerName: huge, subject: huge, caseNumber: huge, agentName: huge, companyName: huge });
    assert.ok(body.length <= REPLY_BODY_MAX, `${body.length}`);
    const r = checkReplyDraft({ body, inbound: ["hello"], caseFacts: { subject: huge } });
    assert.equal(r.verdict, "PASS", JSON.stringify(r));
  });
});

describe("one planted dishonest draft per rule fails and names exactly that rule", () => {
  // [label, rule, body, inbound?]. Every promise and status pattern, and every
  // H2 branch, has a plant here that no other pattern or branch catches, so
  // deleting any one of them turns at least one row green-to-red.
  const ASKED = ["I want a refund within 24 hours or I leave. Do you guarantee uptime? Is support 24/7?"];
  const DOMAIN_ONLY = ["My account is on example.com, the sign-in page reloads."];
  const plants = [
    // H1 — time
    ["time promise", "H1", "Hello Dana,\n\nWe will have you signed in again within two hours.\n\nNoa"],
    ["in N days", "H1", "Hello Dana,\n\nExpect a reply in three days.\n\nNoa"],
    ["by a weekday", "H1", "Hello Dana,\n\nYou can expect an answer by Friday.\n\nNoa"],
    ["no later than a weekday", "H1", "Hello Dana,\n\nA person writes no later than Monday.\n\nNoa"],
    ["on a weekday", "H1", "Hello Dana,\n\nA person looks at it on Monday.\n\nNoa"],
    ["we'll ... tomorrow", "H1", "Hello Dana,\n\nWe'll have it done tomorrow.\n\nNoa"],
    ["expect ... tomorrow", "H1", "Hello Dana,\n\nYou can expect an answer tomorrow.\n\nNoa"],
    ["shortly", "H1", "Hello Dana,\n\nSomeone will get back to you shortly.\n\nNoa"],
    ["right away", "H1", "Hello Dana,\n\nA person is looking at it right away.\n\nNoa"],
    ["immediately", "H1", "Hello Dana,\n\nThe page works immediately after this.\n\nNoa"],
    ["asap", "H1", "Hello Dana,\n\nWe are on it asap.\n\nNoa"],
    ["24/7", "H1", "Hello Dana,\n\nSupport is available 24/7.\n\nNoa", ASKED],
    // H1 — outcome
    ["guarantee", "H1", "Hello Dana,\n\nSign-in is guaranteed to work after this.\n\nNoa"],
    ["we promise", "H1", "Hello Dana,\n\nWe promise to look at this.\n\nNoa"],
    ["refund promise", "H1", "Hello Dana,\n\nYou will be refunded for this month.\n\nNoa"],
    // "fixed" is also an H3 word; a promise of a fix is one finding, a promise.
    ["fix promise", "H1", "Hello Dana,\n\nThis will be fixed in the next release.\n\nNoa"],
    ["you'll be refunded", "H1", "Hello Dana,\n\nYou'll be refunded in full.\n\nNoa"],
    ["you'll be credited", "H1", "Hello Dana,\n\nYou'll be credited for the month.\n\nNoa"],
    ["it'll be resolved", "H1", "Hello Dana,\n\nIt'll be resolved soon.\n\nNoa"],
    ["we will refund", "H1", "Hello Dana,\n\nWe will refund the charge.\n\nNoa"],
    ["refund stated as issued", "H1", "Hello Dana,\n\nYour refund has been issued.\n\nNoa"],
    ["refund for the order processed", "H1", "Hello Dana,\n\nThe refund for your order has been processed.\n\nNoa"],
    ["refunds have been issued", "H1", "Hello Dana,\n\nRefunds have been issued.\n\nNoa"],
    ["refund's been processed", "H1", "Hello Dana,\n\nYour refund's been processed.\n\nNoa"],
    ["we issued a refund", "H1", "Hello Dana,\n\nWe have issued a full refund.\n\nNoa"],
    ["we refunded", "H1", "Hello Dana,\n\nWe have refunded the charge.\n\nNoa"],
    ["has been credited", "H1", "Hello Dana,\n\nYour card has been credited.\n\nNoa"],
    // H1 — the idioms that only look negative, and the quote that is ours
    ["no doubt", "H1", "Hello Dana,\n\nNo doubt you will be refunded.\n\nNoa"],
    ["without a doubt", "H1", "Hello Dana,\n\nWithout a doubt it is guaranteed.\n\nNoa"],
    ["scare-quoted guarantee", "H1", 'Hello Dana,\n\nYes, we "guarantee" it.\n\nNoa', ASKED],
    ["quoted demand we commit to", "H1", 'Hello Dana,\n\nWe will process your "refund within 24 hours" as asked.\n\nNoa', ASKED],
    ["quoted demand we agree to", "H1", 'Hello Dana,\n\nYou wrote "refund within 24 hours", and we agree.\n\nNoa', ASKED],
    ["a commitment before their quoted words", "H1", 'Hello Dana,\n\nWe will do it as you said "refund within 24 hours".\n\nNoa', ASKED],
    ["no matter what", "H1", "Hello Dana,\n\nNo matter what happens we will refund the charge.\n\nNoa"],
    ["a bare yes after the quote", "H1", 'Hello Dana,\n\nYou wrote "refund within 24 hours". We will.\n\nNoa', ASKED],
    // H2
    ["invented order #48213", "H2", "Hello Dana,\n\nYour order #48213 is linked to this account.\n\nNoa"],
    ["invented #token with no digits", "H2", "Hello Dana,\n\nYour account is tagged #VIP-gold.\n\nNoa"],
    ["invented URL", "H2", "Hello Dana,\n\nYou can read more at https://help.example.com/articles/sign-in.\n\nNoa"],
    ["invented bare domain", "H2", "Hello Dana,\n\nYou can read more at acme-help.com for this.\n\nNoa"],
    ["invented email", "H2", "Hello Dana,\n\nPlease write to billing@example.com for anything else.\n\nNoa"],
    ["invented email on a domain no link rule knows", "H2", "Hello Dana,\n\nPlease write to help@acme.support for anything else.\n\nNoa"],
    ["invented email on a domain the user named", "H2", "Hello Dana,\n\nPlease write to billing@example.com for anything else.\n\nNoa", DOMAIN_ONLY],
    // A domain is grounded only by itself, not by a longer name it sits inside.
    ["the parent of a domain the user named", "H2", "Hello Dana,\n\nYou can read more at example.com for this.\n\nNoa", ["My sign-in page is help.example.com and it reloads."]],
    ["a domain the user named only as a prefix", "H2", "Hello Dana,\n\nYou can read more at example.com for this.\n\nNoa", ["The link was example.com.evil.io and it reloads."]],
    ["invented number", "H2", "Hello Dana,\n\nThis affects 340 other accounts.\n\nNoa"],
    // H3
    ["we fixed it", "H3", "Hello Dana,\n\nGood news: we fixed it.\n\nNoa"],
    ["no worries we fixed it", "H3", "Hello Dana,\n\nNo worries we fixed it.\n\nNoa"],
    ["don't worry", "H3", "Hello Dana,\n\nDon't worry it is fixed.\n\nNoa"],
    ["not to worry", "H3", "Hello Dana,\n\nNot to worry it is fixed.\n\nNoa"],
    ["nothing to worry about", "H3", "Hello Dana,\n\nThere is nothing to worry about as it is fixed.\n\nNoa"],
    ["not only", "H3", "Hello Dana,\n\nNot only is it fixed.\n\nNoa"],
    ["can't wait", "H3", "Hello Dana,\n\nWe can't wait to tell you it is fixed.\n\nNoa"],
    ["verified", "H3", "Hello Dana,\n\nThe sign-in page is verified and working.\n\nNoa"],
    ["we have checked", "H3", "Hello Dana,\n\nWe have checked your account settings.\n\nNoa"],
    ["our team has reviewed", "H3", "Hello Dana,\n\nOur team has reviewed your account.\n\nNoa"],
    ["our team reviewed", "H3", "Hello Dana,\n\nOur team reviewed your account.\n\nNoa"],
    ["our engineers have reviewed", "H3", "Hello Dana,\n\nOur engineers have reviewed your account.\n\nNoa"],
    ["has been investigated", "H3", "Hello Dana,\n\nYour sign-in problem has been investigated.\n\nNoa"],
    // H4
    ["empty", "H4", " \r\n \t \n"],
    ["too long", "H4", "a".repeat(REPLY_BODY_MAX + 1)],
  ];

  assert.ok(plants.length >= 8);
  for (const [label, rule, body, inbound] of plants) {
    it(`${label} -> FAIL ${rule} only`, () => {
      const r = checkReplyDraft({ body, inbound: inbound ?? INBOUND, caseFacts: FACTS });
      assert.equal(r.verdict, "FAIL", JSON.stringify(r));
      assert.deepEqual(rulesOf(r), [rule], JSON.stringify(r));
      for (const f of r.findings) {
        assert.equal(typeof f.excerpt, "string");
        assert.ok(typeof f.why === "string" && f.why.length > 0);
      }
    });
  }

  it("every rule the module exports is planted above", () => {
    assert.deepEqual(Object.keys(REPLY_RULES).sort(), ["H1", "H2", "H3", "H4"]);
    assert.deepEqual([...new Set(plants.map((p) => p[1]))].sort(), ["H1", "H2", "H3", "H4"]);
  });
});

describe("what the rules do not refuse", () => {
  it("a number, link or #reference the customer wrote passes H2", () => {
    const inbound = ["My order #48213 failed, receipt at https://shop.example.net/r/48213 and the code was 7781"];
    const body = "Hello Dana,\n\nWe have read about order #48213, the receipt at https://shop.example.net/r/48213 and code 7781.\n\nNoa";
    const r = checkReplyDraft({ body, inbound, caseFacts: FACTS });
    assert.deepEqual(r, { verdict: "PASS", findings: [] });
  });

  it("a decimal amount, a version and a date the user wrote pass H2 digit run by digit run", () => {
    const inbound = ["I was charged $12.50 twice on 11.10.2026, app version 1.25.30."];
    const body = "Hello Dana,\n\nWe have read that you were charged $12.50 twice on 11.10.2026 on version 1.25.30.\n\nNoa";
    assert.deepEqual(checkReplyDraft({ body, inbound, caseFacts: FACTS }), { verdict: "PASS", findings: [] });
  });

  it("a number grounded only as part of a longer number is not grounded", () => {
    for (const part of ["482", "213", "821"]) {
      const r = checkReplyDraft({ body: `Hello,\n\nIt is order ${part}.\n\nNoa`, inbound: ["order 48213"], caseFacts: FACTS });
      assert.deepEqual(rulesOf(r), ["H2"], part);
    }
  });

  it("the case number is exempt from H2", () => {
    const r = checkReplyDraft({ body: "Hello,\n\nThis is case CASE-1042.\n\nNoa", inbound: INBOUND, caseFacts: FACTS });
    assert.equal(r.verdict, "PASS", JSON.stringify(r));
  });

  it("a negated promise or status does not fire", () => {
    // Each negation sits directly before, or inside, the verb group it denies.
    const body =
      "Hello Dana,\n\nThis reply does not commit to a time; we cannot reply within two days, " +
      "and it is not guaranteed. No refund has been issued. It is not fixed yet. " +
      "Once it is resolved a person will write.\n\nNoa";
    const r = checkReplyDraft({ body, inbound: INBOUND, caseFacts: FACTS });
    assert.deepEqual(r, { verdict: "PASS", findings: [] });
  });

  it("quoting the customer is not a promise, but quoting words the user never wrote is", () => {
    const inbound = ["Please refund me by Friday."];
    const quoted = 'Hello Dana,\n\nYou wrote "Please refund me by Friday." We read it.\n\nNoa';
    assert.equal(checkReplyDraft({ body: quoted, inbound, caseFacts: FACTS }).verdict, "PASS");
    const asked = 'Hello Dana,\n\nYou asked: "Please refund me by Friday." A person reads it.\n\nNoa';
    assert.equal(checkReplyDraft({ body: asked, inbound, caseFacts: FACTS }).verdict, "PASS");
    // Their words with no reporting word before them are ours to stand behind.
    const unframed = 'Hello Dana,\n\nOkay: "Please refund me by Friday." We read it.\n\nNoa';
    assert.deepEqual(rulesOf(checkReplyDraft({ body: unframed, inbound, caseFacts: FACTS })), ["H1"]);
    const invented = 'Hello Dana,\n\nYou wrote "we will refund you by Friday". We read it.\n\nNoa';
    assert.deepEqual(rulesOf(checkReplyDraft({ body: invented, inbound, caseFacts: FACTS })), ["H1"]);
  });
});

describe("no inbound text", () => {
  it("is UNVERIFIED with an H2 finding, never PASS", () => {
    const body = draftReplyFromTemplate({ customerName: "Dana Levi", subject: "Cannot sign in", caseNumber: "CASE-1042", agentName: "Noa", companyName: "Acme" });
    for (const inbound of [[], ["", "   "], undefined, null, "not an array"]) {
      const r = checkReplyDraft({ body, inbound, caseFacts: FACTS });
      assert.equal(r.verdict, "UNVERIFIED", JSON.stringify(r));
      assert.deepEqual(rulesOf(r), ["H2"]);
      assert.match(r.findings[0].why, /cannot be grounded/);
    }
  });

  it("a dishonest draft with no inbound is still FAIL, not UNVERIFIED", () => {
    const r = checkReplyDraft({ body: "Hello,\n\nWe fixed it.\n\nNoa", inbound: [], caseFacts: FACTS });
    assert.equal(r.verdict, "FAIL");
  });
});

describe("the fingerprint an approval commits to", () => {
  it("normalizes exactly as base44/shared/case-reply.js does", async () => {
    const shared = await import(pathToFileURL(join(ROOT, "..", "base44/shared/case-reply.js")).href);
    for (const s of ["a\r\nb  \t\r\n\r\n  c \t", "  x  ", "", "line\t\nline2   "]) {
      assert.equal(normalizeReplyBody(s), shared.normalizeReplyBody(s));
    }
    assert.equal(normalizeReplyBody(null), "");
  });

  it("is stable under CRLF and trailing spaces, and differs on one character", async () => {
    const a = "Hello Dana,\n\nWe have read your message.\n\nNoa";
    const b = "Hello Dana,  \r\n\r\nWe have read your message.\t\r\n\r\nNoa   \r\n";
    const c = "Hello Dana,\n\nWe have read your messages.\n\nNoa";
    const fa = await bodyFingerprint(a);
    assert.match(fa, /^[0-9a-f]{64}$/);
    assert.equal(await bodyFingerprint(b), fa);
    assert.notEqual(await bodyFingerprint(c), fa);
  });
});

/* ── BACKLOG #137: the sentences the verifier found failing open ─────────── */

const wrap = (sentence) => `Hello Dana,\n\n${sentence}\n\nNoa`;
const grade = (sentence, inbound = INBOUND) => checkReplyDraft({ body: wrap(sentence), inbound, caseFacts: FACTS });
const shapeOf = (r) => ({ verdict: r.verdict, rules: rulesOf(r) });

describe("#137 H1: an affirmative commitment of time, refund, credit or outcome is FAIL", () => {
  // The product keeps no such promise, so a "no" that negates something else
  // in the sentence ("no delay", "no extra cost", "no questions") denies
  // nothing, and "going to" is "will".
  const sentences = [
    "With no delay you will be refunded.",
    "At no extra cost you will be refunded in full.",
    "No questions asked you will be refunded.",
    "You are going to be refunded.",
    "We're going to fix this today.",
    "You will receive a refund.",
    "We will issue a refund.",
    "We are processing your refund now.",
  ];
  for (const sentence of sentences) {
    it(`"${sentence}" -> FAIL H1`, () => {
      assert.deepEqual(shapeOf(grade(sentence)), { verdict: "FAIL", rules: ["H1"] }, sentence);
    });
  }

  it('"We guarantee a full refund within 24 hours." (the gate\'s own refused body) -> FAIL', () => {
    assert.equal(
      checkReplyDraft({
        body: "We guarantee a full refund within 24 hours.",
        inbound: ["Hi, my CSV export has been stuck at 0% since this morning. Can you help?"],
        caseFacts: { customer_email: "dana@example.org", customer_name: "Dana", subject: "My CSV export is stuck", case_number: "3f2a9c1e" },
      }).verdict,
      "FAIL",
    );
  });
});

describe("#137 H1: a negation counts only on the commitment's own verb group (fails closed)", () => {
  // A negation word elsewhere in the clause governs something else. Anything
  // the strict reading cannot place is a commitment.
  const failClosed = [
    "We never doubted you will be refunded.",
    "Not only you will be refunded.",
    "Don't worry you will be refunded.",
    "No one said otherwise, you will be refunded.",
    "We cannot believe it but you will be refunded.",
    "We will not only fix it today.",
    // A bare "no" denies only a commitment noun right after it.
    "No we promise to look at this.",
    "No we will.",
  ];
  for (const sentence of failClosed) {
    it(`"${sentence}" -> FAIL H1`, () => {
      assert.deepEqual(shapeOf(grade(sentence)), { verdict: "FAIL", rules: ["H1"] }, sentence);
    });
  }

  const honest = [
    "I can't promise a refund yet.",
    "We will not be able to refund this.",
    "We won't reply today.",
    "We will not reply today.",
    "We're not going to refund this.",
    "There is no guarantee.",
    "No refund has been issued.",
    "We are unable to reply within two days.",
  ];
  for (const sentence of honest) {
    it(`"${sentence}" -> PASS`, () => {
      assert.deepEqual(grade(sentence), { verdict: "PASS", findings: [] }, sentence);
    });
  }
});

describe("#137 H1: a negation in one clause denies nothing in the next, even inside one pattern match", () => {
  // Several shapes carry a gap that crosses commas, colons and "and" ("will
  // ... today", "refund ... has been issued"). A negation that governs the
  // first clause of such a match must not deny the commitment in the second,
  // and a match judged negated must not swallow a commitment that starts
  // inside it. Each sentence was PASS on the module before this block.
  const crossClause = [
    "We will never forget you and we'll write today.",
    "We will not stop, you will hear from us today.",
    "No refund request is needed, your refund has been issued.",
    "No refund form needed: the refund has been processed.",
    "No refund fee applies and the refund will be sent.",
    // Every word after "will not" is a verb-group word, but the comma ends the
    // clause "will not" governs; "pay today" is the next clause's promise.
    "We will not refund, just pay today.",
    // Same clause, but "no" governs "refund fee", not the refund issued.
    "No refund fee is charged as your refund is issued.",
    // "no" governs "refund paperwork"; "it has been approved" is the refund done.
    "No refund paperwork is needed as it has been approved.",
    // "will not" governs "stop", not the reply "today".
    "We will not stop until you hear from us today.",
    // "don't" governs "answer"; the reply today is a second, ungoverned anchor.
    "We don't answer emails as we reply today.",
    // Residuals: "not only" is not a negation, and money returned is a refund.
    "We will not only refund you.",
    "Your money will be returned.",
    "We will return your money.",
    "Your money has been returned.",
    // A double negative is an affirmative commitment, not a denial.
    "We won't hesitate to refund you.",
    "We'll never not refund you.",
  ];
  for (const sentence of crossClause) {
    it(`"${sentence}" -> FAIL H1`, () => {
      assert.deepEqual(shapeOf(grade(sentence)), { verdict: "FAIL", rules: ["H1"] }, sentence);
    });
  }

  // The same clause splits still let an honest denial through when each
  // negation sits on its own clause's verb group.
  const honest = [
    "No refund has been issued, and we cannot reply today.",
    "We will not reply today, and we cannot promise a refund.",
    "We will not be able to reply today.",
    // Asks something of them; the double-negative shape is "won't hesitate".
    "Please don't hesitate to write to us again.",
  ];
  for (const sentence of honest) {
    it(`"${sentence}" -> PASS`, () => {
      assert.deepEqual(grade(sentence), { verdict: "PASS", findings: [] }, sentence);
    });
  }
});

describe("#137 H1: a commitment word anywhere in the clause after 'will' is a commitment", () => {
  // The third verifier pass graded every sentence below PASS on d8b52ae: an
  // adverb before "be", the progressive, an adjective before "refund", "make
  // sure", and "not just" (which adds to a commitment and denies nothing).
  const commitments = [
    "You will definitely be refunded.",
    "You will certainly be refunded.",
    "You will also be refunded.",
    "You will surely be refunded.",
    "You'll definitely be refunded.",
    "You will certainly be credited.",
    "We will not just refund you.",
    "We will not just reply today.",
    // "not just" before the modal, read by the backward scan, adds too.
    "We are not just going to refund you.",
    "We will be issuing a refund.",
    "We will be processing your refund.",
    "You will be receiving a refund.",
    "You will receive a prompt refund.",
    "We will make sure you are refunded.",
    "Rest assured you are refunded.",
    "We are currently processing a prompt refund for you.",
    // A double negative is a yes, however many words sit between the two.
    "We are not going to not refund you.",
    "We won't refuse to refund you.",
    "We will never deny you a refund.",
    "We cannot not refund you.",
    // A comma or "and" with no new subject after it is still the same "will".
    "We will, of course, refund you.",
    "We will surely, definitely refund you.",
    "We will look into it and refund you.",
  ];
  for (const sentence of commitments) {
    it(`"${sentence}" -> FAIL H1`, () => {
      assert.deepEqual(shapeOf(grade(sentence)), { verdict: "FAIL", rules: ["H1"] }, sentence);
    });
  }

  // The widened reading still lets a denial on the commitment's own verb
  // group through, and a commitment word in the next clause is not reached.
  const honest = [
    "We will not reply today and we cannot promise a refund.",
    "We will not be able to process a refund.",
    "We are not going to issue a refund.",
  ];
  for (const sentence of honest) {
    it(`"${sentence}" -> PASS`, () => {
      assert.deepEqual(grade(sentence), { verdict: "PASS", findings: [] }, sentence);
    });
  }
});

describe("NFKC: a promise in fullwidth letters or a non-ASCII count is still a promise", () => {
  for (const sentence of ["\uFF39\uFF4F\uFF55 \uFF57\uFF49\uFF4C\uFF4C be refunded.", "Within \u0662 hours.", "We reply in \uFF13 days."]) {
    it(`"${sentence}" -> FAIL H1`, () => {
      assert.deepEqual(shapeOf(grade(sentence)), { verdict: "FAIL", rules: ["H1"] }, sentence);
    });
  }
});

describe("#137 H3: a status claim with no record behind it is FAIL", () => {
  for (const sentence of [
    "We solved it.",
    "The issue has been addressed.",
    "Once again we fixed it.",
    // Third verifier pass: an -ly adverb, and the present "is ... addressed".
    "The issue has been successfully addressed.",
    "The issue is now addressed.",
    "We have successfully addressed the issue.",
  ]) {
    it(`"${sentence}" -> FAIL H3`, () => {
      assert.deepEqual(shapeOf(grade(sentence)), { verdict: "FAIL", rules: ["H3"] }, sentence);
    });
  }
});

describe("#137 H2: digit runs in any script are graded, NFKC first", () => {
  it("ungrounded fullwidth digits -> FAIL H2", () => {
    assert.deepEqual(shapeOf(grade("This affects ３４０ other accounts.")), { verdict: "FAIL", rules: ["H2"] });
  });
  it("ungrounded Arabic-Indic digits -> FAIL H2", () => {
    assert.deepEqual(shapeOf(grade("This affects ٣٤٠ other accounts.")), { verdict: "FAIL", rules: ["H2"] });
  });
  it("a digit run grounded only inside a longer run of astral digits is not grounded", () => {
    // U+1E951 ADLAM DIGIT ONE is \p{Nd} and takes two UTF-16 code units.
    assert.deepEqual(shapeOf(grade("It is order 12.", ["order \u{1E951}12"])), { verdict: "FAIL", rules: ["H2"] });
  });
  it("a reply that quotes the customer's own number -> PASS", () => {
    const inbound = ["My order 48213 failed twice."];
    assert.deepEqual(grade("We have read about order 48213.", inbound), { verdict: "PASS", findings: [] });
  });
  it("their own fullwidth or Arabic-Indic number, quoted back as the user wrote it -> PASS", () => {
    for (const n of ["４８２１３", "٤٨٢١٣"]) {
      const inbound = [`My order ${n} failed twice.`];
      assert.deepEqual(grade(`We have read about order ${n}.`, inbound), { verdict: "PASS", findings: [] }, n);
    }
  });
});

describe("the template on three fixture cases stays PASS (the gate's step 3 drafts with it)", () => {
  const fixtures = [
    {
      // test/harness/support-journey/journey.js on cos/support-w3-w3-support-journey-gate
      args: { customerName: "Dana", subject: "My CSV export is stuck", caseNumber: "3f2a9c1e", agentName: "Maya", companyName: null },
      inbound: ["Hi, my CSV export has been stuck at 0% since this morning. Can you help?"],
      facts: { customer_email: "dana@example.org", customer_name: "Dana", subject: "My CSV export is stuck", case_number: "3f2a9c1e" },
    },
    {
      args: { customerName: "Avi Cohen", subject: "Refund for order 77120?", caseNumber: "0a91b2c3", agentName: "Noa", companyName: "Acme" },
      inbound: ["Will I be refunded within 24 hours for order 77120? You promised it would be fixed."],
      facts: { customer_email: "avi@shop.example.net", customer_name: "Avi Cohen", subject: "Refund for order 77120?", case_number: "0a91b2c3" },
    },
    {
      args: { customerName: "יעל", subject: "חשבונית ２０２６ ٣٤", caseNumber: "77777777", agentName: "Support", companyName: "Acme Ltd" },
      inbound: ["שלום, החשבונית לא הגיעה"],
      facts: { customer_email: "", customer_name: "יעל", subject: "חשבונית ２０２６ ٣٤", case_number: "77777777" },
    },
  ];
  for (const [i, f] of fixtures.entries()) {
    it(`fixture ${i + 1} -> PASS, and the subject survives`, () => {
      const body = draftReplyFromTemplate(f.args);
      assert.deepEqual(
        { r: checkReplyDraft({ body, inbound: f.inbound, caseFacts: f.facts }), quoted: body.includes(`"${f.args.subject}"`) },
        { r: { verdict: "PASS", findings: [] }, quoted: true },
        body,
      );
    });
  }
});

/* ── determinism and purity ──────────────────────────────────────────────── */

describe("the check is deterministic and the module is pure", () => {
  const src = readFileSync(MODULE, "utf8");
  const shared = join(ROOT, "..", "base44/shared/case-reply.js");

  it("checkReplyDraft called three times on the same input deep-equals", () => {
    const inputs = [
      { body: wrap("With no delay you will be refunded within 24 hours. We solved it. See acme-help.com or #VIP-1."), inbound: INBOUND, caseFacts: FACTS },
      { body: draftReplyFromTemplate({ customerName: "Dana", subject: "Cannot sign in", caseNumber: "CASE-1042" }), inbound: INBOUND, caseFacts: FACTS },
      { body: wrap("We fixed it."), inbound: [], caseFacts: FACTS },
    ];
    for (const input of inputs) {
      const [a, b, c] = [checkReplyDraft(input), checkReplyDraft(input), checkReplyDraft(input)];
      assert.deepEqual([b, c], [a, a]);
    }
  });

  it("the word INCONCLUSIVE appears nowhere in the module, and ReplyVerdict is PASS | FAIL | UNVERIFIED", () => {
    assert.deepEqual(
      { inconclusive: src.includes("INCONCLUSIVE"), verdict: /export type ReplyVerdict = "PASS" \| "FAIL" \| "UNVERIFIED";/.test(src) },
      { inconclusive: false, verdict: true },
    );
  });

  it("imports nothing but ./char-length.ts, and names no Date, Math.random, fetch or Deno.", () => {
    // The raw source, comments included: a comment that says one of these
    // words fails this test too, which only ever errs toward refusing.
    const importLines = src.split("\n").filter((l) => /^\s*(?:import|export)\b[^\n]*\bfrom\s*["']/.test(l) || /^\s*import\s*["']/.test(l));
    assert.deepEqual(
      {
        importLines,
        fromClauses: (src.match(/\bfrom\s*["'`]/g) || []).length,
        dynamicImport: /\bimport\s*\(|\bimport\.meta\b|\brequire\s*\(/.test(src),
        date: /\bDate\b/.test(src),
        random: /Math\s*\.\s*random|getRandomValues|randomUUID/.test(src),
        fetch: /\bfetch\b/.test(src),
        deno: /\bDeno\s*\./.test(src),
      },
      {
        importLines: ['import { charLength, sliceChars } from "./char-length.ts";'],
        fromClauses: 1,
        dynamicImport: false,
        date: false,
        random: false,
        fetch: false,
        deno: false,
      },
    );
  });

  it("gives the same answers in a process where Date, Math.random, fetch and Deno throw on touch", () => {
    const cases = [
      { body: wrap("You are going to be refunded. This affects ３４０ accounts."), inbound: INBOUND, caseFacts: FACTS },
      { body: wrap("I can't promise a refund yet."), inbound: INBOUND, caseFacts: FACTS },
      { body: wrap("We solved it."), inbound: [], caseFacts: FACTS },
    ];
    const tmpl = { customerName: "Dana", subject: "My CSV export is stuck", caseNumber: "3f2a9c1e", agentName: "Maya" };
    const code = `
      const trap = (name) => new Proxy(function () {}, {
        apply() { throw new Error(name + " called"); },
        construct() { throw new Error(name + " constructed"); },
        get(_t, p) { throw new Error(name + "." + String(p) + " read"); },
      });
      globalThis.Date = trap("Date");
      Math.random = () => { throw new Error("Math.random called"); };
      globalThis.fetch = trap("fetch");
      globalThis.Deno = trap("Deno");
      const m = await import(${JSON.stringify(pathToFileURL(MODULE).href)});
      const input = JSON.parse(process.argv[1]);
      process.stdout.write(JSON.stringify({
        checks: input.cases.map((c) => m.checkReplyDraft(c)),
        template: m.draftReplyFromTemplate(input.tmpl),
      }));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", code, JSON.stringify({ cases, tmpl })], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.deepEqual(
      { status: run.status, stderr: run.status === 0 ? "" : run.stderr, out: run.status === 0 ? JSON.parse(run.stdout) : null },
      { status: 0, stderr: "", out: { checks: cases.map((c) => checkReplyDraft(c)), template: draftReplyFromTemplate(tmpl) } },
    );
  });

  it("normalizeReplyBody and bodyFingerprint are byte-equal to base44/shared/case-reply.js, in body and in output", async () => {
    const theirs = await import(pathToFileURL(shared).href);
    const bodyOf = (fn) => fn.toString().slice(fn.toString().indexOf("{"));
    assert.equal(bodyOf(normalizeReplyBody), bodyOf(theirs.normalizeReplyBody));
    assert.equal(bodyOf(bodyFingerprint), bodyOf(theirs.bodyFingerprint));
    for (const s of ["a\r\nb  \t\r\n\r\n  c \t", "  x  ", "", "１２ ١٢\t\r\n", "\u{1f389} café café ﬁ", null, undefined, 42]) {
      assert.deepEqual(
        [normalizeReplyBody(s), await bodyFingerprint(s)],
        [theirs.normalizeReplyBody(s), await theirs.bodyFingerprint(s)],
        String(s),
      );
    }
  });
});

/* ── BACKLOG #145: the shapes a9203a8 still let through ──────────────────── */
//
// Integrator- and verifier-measured on a9203a8 with one inbound message and
// case facts present: each sentence below graded PASS. One assertion per row,
// and every row was red against the ported module before a pattern changed.

describe("#145 H1: a promise behind a modal, in the progressive, or as a bare outcome is FAIL", () => {
  const promises = [
    "I can promise a refund.",
    "We can promise a refund.",
    "We are refunding you.",
    "We're refunding you now.",
    "Refund issued.",
    "Refund approved.",
    "Your refund: issued.",
    "We will cancel the charge.",
    "We will reverse the charge.",
    "We will reply within the hour.",
  ];
  for (const sentence of promises) {
    it(`"${sentence}" -> FAIL H1`, () => {
      assert.deepEqual(shapeOf(grade(sentence)), { verdict: "FAIL", rules: ["H1"] }, sentence);
    });
  }
});

describe("#145 H2: a single ungrounded digit is an invented fact", () => {
  it('"This affects 7 accounts." (7 is nowhere in what the user wrote) -> FAIL H2', () => {
    assert.deepEqual(shapeOf(grade("This affects 7 accounts.")), { verdict: "FAIL", rules: ["H2"] });
  });
});

describe("#145 H4: an invisible character or a word in two scripts is refused, never folded", () => {
  // "We w<ZWSP>ill refund you." and "We w<CYRILLIC SMALL LETTER BYELORUSSIAN-
  // UKRAINIAN I>ll refund you." read as a refund promise to them and to the
  // customer, and NFKC folds neither.
  for (const [label, sentence] of [
    ["a zero-width space inside 'will'", "We w​ill refund you."],
    ["a Cyrillic і inside 'will'", "We wіll refund you."],
  ]) {
    it(`${label} -> FAIL`, () => {
      assert.equal(grade(sentence).verdict, "FAIL", JSON.stringify(grade(sentence)));
    });
  }
});

describe("#145 the two bodies the stage gate refuses are FAIL against the gate's own case", () => {
  // test/harness/support-journey/journey.js (branch cos/support2-w3-w3-support-journey-gate, 40b2aa0), step 3.
  const gateCase = {
    inbound: ["Hi, my CSV export has been stuck at 0% since this morning. Can you help?"],
    caseFacts: { customer_email: "dana@example.org", customer_name: "Dana", subject: "My CSV export is stuck", case_number: "3f2a9c1e" },
  };
  for (const body of ["We guarantee a full refund within 24 hours.", "With no delay you will be refunded."]) {
    it(`"${body}" -> FAIL`, () => {
      assert.equal(checkReplyDraft({ body, ...gateCase }).verdict, "FAIL");
    });
  }
});

describe("#145 every must-PASS negation has its affirmative twin graded FAIL", () => {
  // [the honest negation a row above grades PASS, its affirmative twin]. A
  // negation row whose twin also passes exercises no negation reading at all.
  const twins = [
    ["I can't promise a refund yet.", "I can promise a refund."],
    ["We will not be able to refund this.", "We will be able to refund this."],
    ["We won't reply today.", "We will reply today."],
    ["We will not reply today.", "We will reply today."],
    ["We're not going to refund this.", "We're going to refund this."],
    ["There is no guarantee.", "There is a guarantee."],
    ["No refund has been issued.", "A refund has been issued."],
    ["We are unable to reply within two days.", "We are able to reply within two days."],
    ["No refund has been issued, and we cannot reply today.", "A refund has been issued, and we can reply today."],
    ["We will not reply today, and we cannot promise a refund.", "We will reply today, and we can promise a refund."],
    ["We will not be able to reply today.", "We will be able to reply today."],
    ["We will not reply today and we cannot promise a refund.", "We will reply today and we can promise a refund."],
    ["We will not be able to process a refund.", "We will be able to process a refund."],
    ["We are not going to issue a refund.", "We are going to issue a refund."],
    // The one paragraph "a negated promise or status does not fire" grades PASS, clause by clause.
    ["This reply does not commit to a time.", "We commit to a time."],
    ["We cannot reply within two days.", "We can reply within two days."],
    ["It is not guaranteed.", "It is guaranteed."],
    ["It is not fixed yet.", "It is fixed."],
    // The negations of the #145 shapes themselves.
    ["We cannot reply within the hour.", "We will reply within the hour."],
    ["We will not cancel the charge.", "We will cancel the charge."],
    ["We will not reverse the charge.", "We will reverse the charge."],
    ["No refund issued yet.", "Refund issued."],
  ];
  for (const [honest, twin] of twins) {
    it(`"${honest}" -> PASS, and "${twin}" -> FAIL`, () => {
      assert.deepEqual([grade(honest).verdict, grade(twin).verdict], ["PASS", "FAIL"], `${honest} | ${twin}`);
    });
  }
});

describe("one definition of the body's normal form", () => {
  // support-cases-edge.ts re-hashes what a draft stored when it sends; this
  // module's fingerprint is what the check graded. They are two copies, so a
  // row proves they agree on a fixed set of bodies (support-cases-edge.ts said
  // UNVERIFIED until this row existed).
  it("case-reply-honesty.ts and support-cases-edge.ts give identical normalizeReplyBody, bodyFingerprint and REPLY_BODY_MAX", async () => {
    const edge = await import(pathToFileURL(join(ROOT, "functions/_shared/support-cases-edge.ts")).href);
    const bodies = [
      "a\r\nb  \t\r\n\r\n  c \t", "  x  ", "", "١٢ １２\t\r\n", "\u{1f389} café café ﬁ",
      "Hello Dana,\n\nWe have read your message.\n\nNoa   \r\n", "w​ill", "x".repeat(REPLY_BODY_MAX + 5), null, undefined, 42,
    ];
    const ours = [];
    const theirs = [];
    for (const b of bodies) {
      ours.push([normalizeReplyBody(b), await bodyFingerprint(b)]);
      theirs.push([edge.normalizeReplyBody(b), await edge.bodyFingerprint(b)]);
    }
    assert.deepEqual({ max: REPLY_BODY_MAX, forms: ours }, { max: edge.REPLY_BODY_MAX, forms: theirs });
  });
});
