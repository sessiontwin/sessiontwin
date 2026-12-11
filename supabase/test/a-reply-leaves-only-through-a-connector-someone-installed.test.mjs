/**
 * A REPLY LEAVES ONLY THROUGH A CONNECTOR SOMEONE INSTALLED.
 *
 * Stage 1 of the Company OS plan (docs/loop/COMPANY-OS-PLAN.md in the
 * workspace root) is the support department: a customer writes, a case opens,
 * the support employee drafts a reply, the founder approves it, and the reply
 * leaves through a connector. This file holds the door that last step goes
 * through: `supabase/functions/_shared/support-connector.ts`.
 *
 * The door has exactly two states, and both are graded here:
 *
 *   · NOTHING INSTALLED. `resolveSupportConnector()` answers
 *     `configured: false` with the reason `connector_not_configured` and a
 *     sentence that says nothing was sent. This is production today: there is
 *     no outbound mail connector on Edge, so a send path built on this door can
 *     only say "not configured" and can never report a reply that did not go.
 *
 *   · SOMETHING INSTALLED. Only the local-plane rig installs one, and the one it
 *     installs is `test/harness/support-journey/fake-connector.mjs`, a recorder
 *     with no network of its own. Production code never calls
 *     `installSupportConnector`, and the source scan below holds that.
 *
 * WHAT WOULD MAKE THIS STOP BEING A CHECK. The scan walks every `*.ts` under
 * supabase/functions. If the walk found nothing, "zero calls outside the
 * definition" would pass on an empty set. So the walk must find the module
 * itself and a floor of other files, and the detector is run on a planted call
 * (which it must find) and on a planted call inside a comment (which it must
 * not count) before it is trusted on the real tree.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const FUNCTIONS = join(REPO, "supabase", "functions");
const MODULE = join(FUNCTIONS, "_shared", "support-connector.ts");
const FAKE = join(REPO, "test", "harness", "support-journey", "fake-connector.mjs");

const sc = await import(pathToFileURL(MODULE).href);
const { createFakeConnector } = await import(pathToFileURL(FAKE).href);

const NOT_CONFIGURED_SENTENCE =
  "No outbound connector is on this plane — Gmail OAuth is not on Edge. Nothing was sent.";

/** A well-formed connector that is not the fake, so identity is tested on a plain object. */
function plainConnector(name = "test://plain") {
  return {
    name,
    async listInbound() { return { ok: true, messages: [] }; },
    async send() { return { ok: true, external_id: "plain-1" }; },
  };
}

const MESSAGE = Object.freeze({
  to: "customer@example.invalid",
  subject: "Re: your question",
  body: "Thanks for writing.",
  case_id: "case-1",
  draft_id: "draft-1",
});

describe("with nothing installed, the door says so and sends nothing", () => {
  it("resolve answers configured:false with the named reason and the sentence", () => {
    sc.uninstallSupportConnector();
    const r = sc.resolveSupportConnector();
    assert.equal(r.configured, false);
    assert.equal(r.reason, "connector_not_configured");
    assert.equal(r.error, NOT_CONFIGURED_SENTENCE);
    assert.equal("connector" in r, false, "a not-configured answer must not carry a connector");
  });

  it("CONNECTOR_NOT_CONFIGURED is the reason the answer carries", () => {
    sc.uninstallSupportConnector();
    assert.equal(sc.CONNECTOR_NOT_CONFIGURED, "connector_not_configured");
    assert.equal(sc.resolveSupportConnector().reason, sc.CONNECTOR_NOT_CONFIGURED);
  });
});

describe("install, resolve, uninstall", () => {
  it("install then resolve returns the same object", () => {
    const c = plainConnector();
    try {
      sc.installSupportConnector(c);
      const r = sc.resolveSupportConnector();
      assert.equal(r.configured, true);
      assert.equal(r.connector, c, "resolve must hand back the installed object itself");
      assert.equal(r.reason, undefined);
    } finally {
      sc.uninstallSupportConnector();
    }
  });

  it("uninstall restores not_configured", () => {
    sc.installSupportConnector(plainConnector());
    sc.uninstallSupportConnector();
    const r = sc.resolveSupportConnector();
    assert.equal(r.configured, false);
    assert.equal(r.reason, "connector_not_configured");
  });

  it("the fake installs through the same door", () => {
    const fake = createFakeConnector();
    try {
      sc.installSupportConnector(fake);
      assert.equal(sc.resolveSupportConnector().connector, fake);
      assert.equal(sc.resolveSupportConnector().connector.name, "fake://support-outbox");
    } finally {
      sc.uninstallSupportConnector();
    }
  });
});

describe("a malformed connector is refused at install", () => {
  const good = plainConnector();
  const cases = [
    ["null", null],
    ["undefined", undefined],
    ["a string", "fake://support-outbox"],
    ["no name", { listInbound: good.listInbound, send: good.send }],
    ["an empty name", { name: "  ", listInbound: good.listInbound, send: good.send }],
    ["a non-string name", { name: 7, listInbound: good.listInbound, send: good.send }],
    ["no listInbound", { name: "x", send: good.send }],
    ["listInbound not a function", { name: "x", listInbound: [], send: good.send }],
    ["no send", { name: "x", listInbound: good.listInbound }],
    ["send not a function", { name: "x", listInbound: good.listInbound, send: "send" }],
  ];
  for (const [label, bad] of cases) {
    it(`refuses ${label}, and leaves the door not configured`, () => {
      sc.uninstallSupportConnector();
      assert.throws(() => sc.installSupportConnector(bad), TypeError);
      const r = sc.resolveSupportConnector();
      assert.equal(r.configured, false, `${label} must not have been installed`);
      assert.equal(r.reason, "connector_not_configured");
    });
  }

  it("a refused install does not replace one already installed", () => {
    const c = plainConnector("test://kept");
    try {
      sc.installSupportConnector(c);
      assert.throws(() => sc.installSupportConnector({ name: "x" }), TypeError);
      assert.equal(sc.resolveSupportConnector().connector, c);
    } finally {
      sc.uninstallSupportConnector();
    }
  });
});

describe("the fake records exactly the sends made", () => {
  it("listInbound returns the inbox it was given, and deliverInbound adds to it", async () => {
    const first = { external_id: "in-1", from_email: "a@example.invalid", subject: "Help", body: "It broke." };
    const fake = createFakeConnector({ inbox: [first] });
    let r = await fake.listInbound();
    assert.equal(r.ok, true);
    assert.deepEqual(r.messages, [first]);
    const second = { external_id: "in-2", from_email: "b@example.invalid", from_name: "B", subject: "Hi", body: "Q?" };
    fake.deliverInbound(second);
    r = await fake.listInbound();
    assert.deepEqual(r.messages, [first, second]);
  });

  it("an empty fake has an empty inbox and an empty outbox", async () => {
    const fake = createFakeConnector();
    assert.deepEqual((await fake.listInbound()).messages, []);
    assert.deepEqual(fake.sent, []);
  });

  it("every send is recorded, in order, with ids fake-1, fake-2", async () => {
    const fake = createFakeConnector();
    const a = await fake.send({ ...MESSAGE });
    const b = await fake.send({ ...MESSAGE, case_id: "case-2", draft_id: "draft-2" });
    assert.deepEqual(a, { ok: true, external_id: "fake-1" });
    assert.deepEqual(b, { ok: true, external_id: "fake-2" });
    assert.equal(fake.sent.length, 2);
    assert.equal(fake.sent[0].case_id, "case-1");
    assert.equal(fake.sent[1].case_id, "case-2");
    assert.equal(fake.sent[1].external_id, "fake-2");
  });

  it("no send means nothing recorded", async () => {
    const fake = createFakeConnector({ inbox: [{ external_id: "x", from_email: "x@example.invalid", subject: "s", body: "b" }] });
    await fake.listInbound();
    assert.equal(fake.sent.length, 0);
  });

  it("failNextSend fails exactly one send, which is not recorded as sent", async () => {
    const fake = createFakeConnector();
    fake.failNextSend("mailbox unavailable");
    const failed = await fake.send({ ...MESSAGE });
    assert.deepEqual(failed, { ok: false, error: "mailbox unavailable" });
    assert.equal(fake.sent.length, 0, "a failed send did not leave, so it is not in sent");
    const next = await fake.send({ ...MESSAGE });
    assert.deepEqual(next, { ok: true, external_id: "fake-1" });
    const third = await fake.send({ ...MESSAGE });
    assert.equal(third.ok, true, "the failure is armed for one send only");
    assert.equal(fake.sent.length, 2);
  });

  it("a malformed message is refused and not recorded", async () => {
    const fake = createFakeConnector();
    for (const field of ["to", "subject", "body", "case_id", "draft_id"]) {
      const r = await fake.send({ ...MESSAGE, [field]: "" });
      assert.equal(r.ok, false, `an empty ${field} must be refused`);
      assert.match(r.error, new RegExp(field));
    }
    assert.equal(fake.sent.length, 0);
  });

  it("the recorded send is a copy, so the caller cannot rewrite history", async () => {
    const fake = createFakeConnector();
    const msg = { ...MESSAGE };
    await fake.send(msg);
    msg.body = "rewritten";
    assert.equal(fake.sent[0].body, "Thanks for writing.");
  });
});

/* ───────────────────── production never installs ───────────────────── */

function tsSources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (name.endsWith(".ts")) out.push(abs);
    }
  };
  walk(FUNCTIONS);
  return out;
}

const INSTALL_CALL = /installSupportConnector\s*\(/g;
const DEFINITION = /export\s+function\s+$/;

/** Every `installSupportConnector(` in comment-blanked source, minus its own definition. */
function callsIn(source) {
  const code = blankComments(source);
  const hits = [];
  for (const m of code.matchAll(INSTALL_CALL)) {
    const before = code.slice(Math.max(0, m.index - 40), m.index);
    const prev = code[m.index - 1];
    if (prev !== undefined && /[A-Za-z0-9_$]/.test(prev)) continue;
    hits.push({ index: m.index, definition: DEFINITION.test(before) });
  }
  return hits;
}

describe("production code never calls installSupportConnector", () => {
  it("the detector finds a planted call and ignores one in a comment", () => {
    assert.equal(callsIn("const r = installSupportConnector(fake);").filter((h) => !h.definition).length, 1);
    assert.equal(callsIn("// installSupportConnector(fake)\n/* installSupportConnector(x) */").length, 0);
    assert.equal(callsIn("export function installSupportConnector(c) {}").filter((h) => !h.definition).length, 0);
    assert.equal(callsIn("uninstallSupportConnector();").length, 0, "uninstall is not install");
  });

  it("the walk reaches the module and the rest of the plane", () => {
    const files = tsSources();
    assert.ok(files.includes(MODULE), "the walk did not reach support-connector.ts");
    assert.ok(files.length >= 50, `the walk found only ${files.length} .ts files; is the path right?`);
  });

  it("the only occurrence under supabase/functions is the definition", () => {
    const offenders = [];
    let definitions = 0;
    for (const abs of tsSources()) {
      for (const h of callsIn(readFileSync(abs, "utf8"))) {
        if (h.definition && abs === MODULE) definitions++;
        else offenders.push(`${relative(REPO, abs)} at offset ${h.index}`);
      }
    }
    assert.equal(definitions, 1, "support-connector.ts must define installSupportConnector exactly once");
    assert.deepEqual(offenders, [], "production code installed a support connector:\n  " + offenders.join("\n  "));
  });

  it("the module header says production must never call it", () => {
    const head = readFileSync(MODULE, "utf8").slice(0, 4000);
    assert.match(head, /Production code must never call\s+`?installSupportConnector/);
  });
});

/* ───────────────────── neither file can reach a mailbox ───────────────────── */

const MAIL_TRANSPORT = [
  /\bfetch\s*\(/,
  /smtp/i,
  /nodemailer/i,
  /sendmail/i,
  /gmail\.googleapis|googleapis\.com/i,
  /\bDeno\.(connect|connectTls|startTls)\b/,
  /["'](node:)?(net|tls|http|https|dgram)["']/,
  /XMLHttpRequest|WebSocket|EventSource/,
  /\bmailto:/i,
];

describe("neither file contains fetch( or a mail-transport identifier", () => {
  it("each pattern fires on a planted line, so a clean scan means something", () => {
    const planted = [
      "await fetch('https://x')", "SMTP_HOST", "import nodemailer", "sendmail -t",
      "https://gmail.googleapis.com/x", "Deno.connect({ port: 25 })", "import net from 'node:net'",
      "new WebSocket(u)", "mailto:a@b",
    ];
    for (const [i, re] of MAIL_TRANSPORT.entries()) assert.match(planted[i], re);
  });

  for (const [label, path] of [["support-connector.ts", MODULE], ["fake-connector.mjs", FAKE]]) {
    it(`${label} has none`, () => {
      const src = readFileSync(path, "utf8");
      const found = MAIL_TRANSPORT.filter((re) => re.test(src)).map(String);
      assert.deepEqual(found, [], `${label} contains a transport identifier`);
    });
  }

  it("the fake has no imports at all", () => {
    const code = blankComments(readFileSync(FAKE, "utf8"));
    assert.doesNotMatch(code, /^\s*import\b/m);
    assert.doesNotMatch(code, /\bimport\s*\(/);
    assert.doesNotMatch(code, /\brequire\s*\(/);
  });

  it("the fake's file name is not a harness shape the harness census counts", () => {
    const base = FAKE.split("/").pop();
    assert.equal(base.endsWith("-run.js") || base === "run.js", false);
  });
});
