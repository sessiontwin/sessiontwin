/**
 * Stage 5 — the model lane. The one place this plane may call an LLM, and the
 * shape of the cage: dark until armed, output validated against a closed
 * grammar or schema and refused when it does not fit, and structurally unable
 * to reach the facts path, the Verdict, or the database.
 *
 * Refusal codes named (the enumerator's ratchet): model_lane_unconfigured,
 * model_lane_failed, model_proposal_invalid, model_labels_invalid.
 *
 * ── A HELPER NAME IS NOT `.from(` ────────────────────────────────────────────
 *
 * MEASURED 2026-09-06. The line that held the cage on the routing handler was
 *
 *     assert.doesNotMatch(block, /\.from\(|\.rpc\(/, "the routing handler touches no table");
 *
 * and the message was false about the code it graded. The handler DOES write a
 * table on every call — `recordModelLaneCall(sr, …)` at workspace/index.ts:3554,
 * whose body is `sr.from(MODEL_LANE_CALLS_TABLE).insert(row)` in
 * `_shared/model-lane-meter.ts:285`. It passed because the write sits one
 * function call away, which is also how a later
 * `const rows = await loadRecentMissions(sr, workspaceId)` fed into the prompt
 * would pass: a spelling test cannot see through a name.
 *
 * So the cage is now asserted as a property. Each handler's CALLEES must be a
 * subset of a named set — nothing else may be reached from inside it, whatever
 * it is called — and the direct-access line says what it actually checks.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const ml = await import(
  pathToFileURL(join(ROOT, "functions/_shared/model-lane.ts")).href
);

const workspace = read("functions/workspace/index.ts");
/* Live code only. The handler preambles quote the very identifiers these
 * assertions look for — the route_question comment block names `callModelLane`
 * and `recordModelLaneCall` while explaining them — so a reader that counts
 * prose is counting the explanation of the cage as part of the cage. */
const workspaceCode = blankComments(workspace);

/**
 * One handler's `if (action === "x") { … }` body, bounded by the next handler.
 *
 * Sliced out of the comment-blanked source, so a doc comment that mentions the
 * next action cannot move the window — the old slices took the FIRST textual
 * occurrence, comments included.
 */
function handlerBlock(action, nextAction) {
  const start = workspaceCode.indexOf(`action === "${action}"`);
  const end = workspaceCode.indexOf(`action === "${nextAction}"`);
  assert.ok(start > 0, `HARNESS: no ${action} handler in workspace/index.ts`);
  assert.ok(end > start, `HARNESS: ${action} no longer sits before ${nextAction}`);
  return workspaceCode.slice(start, end);
}

/** Every `name(` reached from a block. */
function calleesIn(block) {
  return [...new Set([...block.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]))].sort();
}

/**
 * JavaScript itself, plus the string/array shaping the founder's own text gets
 * on the way in. None of these can reach a row.
 */
const LANGUAGE = [
  "Boolean", "JSON", "Number", "String", "catch", "filter", "for", "if", "includes",
  "isArray", "join", "map", "parse", "replace", "return", "slice", "split",
  "startsWith", "stringify", "switch", "toLowerCase", "toUpperCase", "trim",
  "typeof", "while",
];

/**
 * THE CAGE, AS A PROPERTY RATHER THAN A SPELLING.
 *
 * A handler may reach these and nothing else. The day someone adds
 * `loadRecentMissions`, `founderQuery`, or any other reader — under any name —
 * this goes red, because the name is not in the set. That is the check the
 * `.from(`/`.rpc(` regex could never be.
 */
function assertCagedTo(block, allowed, what) {
  const callees = calleesIn(block);
  /* Rule 11 — what makes this stop being a check. A block that parsed to
   * nothing, or a slice that collapsed to a few characters, would satisfy
   * "subset of allowed" trivially. The smallest real handler here is
   * model_lane_status, at four callees. */
  assert.ok(block.length > 300, `HARNESS: ${what} sliced to ${block.length} characters — the window is wrong`);
  assert.ok(callees.length >= 3, `HARNESS: only ${callees.length} callees found in ${what} — the slice is wrong`);
  const strangers = callees.filter((c) => !allowed.includes(c) && !LANGUAGE.includes(c));
  assert.deepEqual(
    strangers,
    [],
    `${what} reaches ${strangers.join(", ")}, which is not in its cage.\n`
      + "  The model lane may see the founder's typed text and nothing else. If the new\n"
      + "  call cannot reach a row, add it to this handler's allow-list with the reason.\n"
      + "  If it CAN — a mission reader, a ledger query, anything taking `sr` — then the\n"
      + "  founder's rows are one prompt away from a third-party model, which is what\n"
      + "  the module header forbids.",
  );
}

describe("dark until armed", () => {
  it("without the secret, the lane refuses by name and no request leaves", async () => {
    const noEnv = () => undefined;
    assert.equal(ml.modelLaneConfigured(noEnv).configured, false);
    const out = await ml.callModelLane({
      system: "s", prompt: "p", getenv: noEnv,
      fetchImpl: () => { throw new Error("must not be called"); },
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "model_lane_unconfigured");
    assert.match(out.error, /SESSIONTWIN_ANTHROPIC_KEY/);
  });

  it("the default model obeys NOW.md §2, and the override is the founder's env", () => {
    assert.equal(ml.MODEL_LANE_DEFAULT_MODEL, "claude-haiku-4-5");
    assert.equal(ml.MODEL_LANE_ENV_KEYS.model, "SESSIONTWIN_MODEL_LANE_MODEL");
  });

  it("a failing or empty upstream is model_lane_failed, never a guess", async () => {
    const env = (k) => (k === "SESSIONTWIN_ANTHROPIC_KEY" ? "sk-test" : undefined);
    const down = await ml.callModelLane({
      system: "s", prompt: "p", getenv: env,
      fetchImpl: async () => new Response("{}", { status: 529 }),
    });
    assert.equal(down.reason, "model_lane_failed");
    const empty = await ml.callModelLane({
      system: "s", prompt: "p", getenv: env,
      fetchImpl: async () => new Response(JSON.stringify({ content: [] }), { status: 200 }),
    });
    assert.equal(empty.reason, "model_lane_failed");
  });
});

describe("the language half — drafted, never trusted", () => {
  it("only the closed grammar passes", () => {
    assert.equal(ml.proposalIsTypedCommand("Schedule: run the suite / daily 09:00"), true);
    assert.equal(ml.proposalIsTypedCommand("Objective: ship billing"), true);
    assert.equal(ml.proposalIsTypedCommand("Approve: ap-123"), true);
    assert.equal(ml.proposalIsTypedCommand("sure, I'll set that up for you"), false);
    assert.equal(ml.proposalIsTypedCommand("Schedule: a\nDeny: b"), false, "one line only");
    assert.equal(ml.proposalIsTypedCommand(""), false);
  });

  it("NONE and out-of-grammar output both come back as null", () => {
    assert.equal(ml.parseComposeProposal("NONE"), null);
    assert.equal(ml.parseComposeProposal("I think you should hire someone"), null);
    assert.equal(ml.parseComposeProposal("Schedule: check PRs / daily 09:00"), "Schedule: check PRs / daily 09:00");
  });

  it("the workspace handler validates before returning and refuses the dark lane at 503", () => {
    const block = handlerBlock("compose_command", "label_company_map");
    assertCagedTo(
      block,
      [
        "requireOwnerMutation", "json", "modelLaneConfigured", "callModelLane",
        "composeCommandSystem", "parseComposeProposal", "recordModelLaneCall",
        // 2026-10-03: the founder's typed text is cut by character before the
        // prompt (`_shared/char-length.ts`). sliceChars(s: string, max: number)
        // takes no client and returns a prefix of the string it was handed.
        "sliceChars",
        // Audit F229: the free plan's allowance. It takes `sr` and reads ONE
        // number — a head-only count — and returns a refusal or null; the
        // assertion after the meter's below is what keeps that true.
        "modelLaneAllowanceRefusal",
      ],
      "the compose_command handler",
    );
    const gate = block.indexOf("requireOwnerMutation");
    const armed = block.indexOf("modelLaneConfigured");
    const call = block.indexOf("callModelLane");
    const parse = block.indexOf("parseComposeProposal");
    assert.ok(gate > 0 && armed > gate && call > armed && parse > call,
      "owner gate → armed check → call → validation, in that order");
    assert.match(block, /model_lane_unconfigured/);
    assert.match(block, /model_proposal_invalid/);
    assert.match(block, /503/);
  });
});

describe("the naming half — Inferred, refused whole when malformed", () => {
  it("labels validate against the sent paths and a closed shape", () => {
    const sent = ["src/lib", "docs"];
    assert.deepEqual(
      ml.parseAreaLabels('[{"path":"src/lib","label":"Client core"}]', sent),
      [{ path: "src/lib", label: "Client core" }],
    );
    assert.equal(ml.parseAreaLabels('[{"path":"etc/passwd","label":"x"}]', sent), null, "invented path");
    assert.equal(ml.parseAreaLabels('[{"path":"src/lib","label":"<script>"}]', sent), null, "markup");
    assert.equal(ml.parseAreaLabels("not json", sent), null);
    assert.equal(ml.parseAreaLabels('[{"path":"src/lib","label":"' + "x".repeat(41) + '"}]', sent), null, "too long");
  });

  it("labels are returned beside the map, never written into company_maps", () => {
    const block = handlerBlock("label_company_map", "founder_instruct");
    /* Was `/from\("company_maps"\)[\s\S]{0,200}(insert|update)/` — a 200-character
     * window, which is a magic number standing in for "nearby", and a write 201
     * characters later was invisible to it. The cage below is the real check:
     * this handler reaches no writer at all, under any name or any distance. */
    assertCagedTo(
      block,
      [
        "requireOwner", "json", "modelLaneConfigured", "callModelLane",
        "labelAreasSystem", "parseAreaLabels", "recordModelLaneCall",
        // Audit F229: the free plan's allowance. It takes `sr` and reads ONE
        // number — a head-only count — and returns a refusal or null; the
        // assertion after the meter's below is what keeps that true.
        "modelLaneAllowanceRefusal",
      ],
      "the label_company_map handler",
    );
    assert.doesNotMatch(block, /\.from\(|\.rpc\(/, "no direct table access from this handler");
    assert.match(block, /source: "inferred"/);
    assert.match(block, /model_labels_invalid/);
  });
});

describe("the routing half — the model picks the question, never the answer", () => {
  it("only a bare word from the closed set is a route", () => {
    assert.deepEqual([...ml.ROUTE_KINDS], ["why_failed", "steps", "cost", "working_on"]);
    assert.equal(ml.parseQuestionRoute("why_failed"), "why_failed");
    assert.equal(ml.parseQuestionRoute("  Working_On.\n"), "working_on", "trimmed, cased, one line");
    assert.equal(ml.parseQuestionRoute("none"), null);
    assert.equal(ml.parseQuestionRoute("why_failed because the tests broke"), null, "a sentence is not a route");
    assert.equal(ml.parseQuestionRoute("verdict"), null, "a kind we cannot answer is not a route");
    assert.equal(ml.parseQuestionRoute(""), null);
  });

  it("the closed set is exactly what the client can answer — no route to a reply that does not exist", async () => {
    const facts = await import(
      pathToFileURL(join(ROOT, "../src/lib/employee-chat-facts.js")).href
    );
    assert.deepEqual(
      [...ml.ROUTE_KINDS].sort(),
      [...facts.ANSWERABLE_KINDS].sort(),
      "a word the lane may return that the ledger cannot answer is a dead route",
    );
  });

  it("the handler validates before returning and refuses the dark lane at 503", () => {
    const block = handlerBlock("route_question", "compose_command");
    const gate = block.indexOf("requireOwnerMutation");
    const armed = block.indexOf("modelLaneConfigured");
    const call = block.indexOf("callModelLane");
    const parse = block.indexOf("parseQuestionRoute");
    assert.ok(gate > 0 && armed > gate && call > armed && parse > call,
      "owner gate → armed check → call → validation, in that order");
    assert.match(block, /model_lane_unconfigured/);
    assert.match(block, /model_route_invalid/);
    assert.match(block, /503/);
  });

  it("and it can reach the founder's typed text and nothing else", () => {
    /* The assertion this replaces read `doesNotMatch(block, /\.from\(|\.rpc\(/)`
     * with the message "the routing handler touches no table". That message was
     * FALSE: `recordModelLaneCall` writes a meter row on every call, one
     * function away, and the regex could not see it. Worse, it could not see a
     * mission READER either — `loadRecentMissions(sr, workspaceId)` is not
     * `.from(`, and its rows in the prompt is precisely the thing the module
     * header forbids. The set is the check now. */
    const block = handlerBlock("route_question", "compose_command");
    assertCagedTo(
      block,
      [
        "requireOwnerMutation", "json", "modelLaneConfigured", "callModelLane",
        "routeQuestionSystem", "parseQuestionRoute", "recordModelLaneCall",
        // 2026-10-03: the founder's typed text is cut by character before the
        // prompt (`_shared/char-length.ts`). sliceChars(s: string, max: number)
        // takes no client and returns a prefix of the string it was handed.
        "sliceChars",
        // Audit F229: the free plan's allowance. It takes `sr` and reads ONE
        // number — a head-only count — and returns a refusal or null; the
        // assertion after the meter's below is what keeps that true.
        "modelLaneAllowanceRefusal",
      ],
      "the route_question handler",
    );
    assert.doesNotMatch(
      block,
      /\.from\(|\.rpc\(/,
      "no DIRECT table access from the routing handler — the one writer it reaches "
        + "is recordModelLaneCall, and the next assertion says what that may write",
    );
  });

  it("and the one writer it reaches writes the meter row, nothing else", () => {
    // The honest half of the old message. `recordModelLaneCall` IS a table
    // write; what makes it safe is that it writes one row to one table and
    // reads nothing — so that, and not "touches no table", is what is checked.
    const meter = blankComments(read("functions/_shared/model-lane-meter.ts"));
    const tables = [...meter.matchAll(/\.from\(([^)]*)\)/g)].map((m) => m[1].trim());
    assert.deepEqual(tables, ["MODEL_LANE_CALLS_TABLE"], "the meter reaches a second table");
    assert.match(meter, /export const MODEL_LANE_CALLS_TABLE = "model_lane_calls"/);
    assert.doesNotMatch(meter, /\.select\(|\.rpc\(/, "the meter reads rows — it may only count calls");
  });

  it("and the allowance the handlers reach reads one count from the meter, never a row", () => {
    // Audit F229 added `modelLaneAllowanceRefusal` to all three cages above. It
    // is allowed there because of THIS: one table, one head-only count, no
    // rows, and nothing it returns is built from a row of theirs.
    const allowance = blankComments(read("functions/_shared/model-lane-allowance.ts"));
    const tables = [...allowance.matchAll(/\.from\(([^)]*)\)/g)].map((m) => m[1].trim());
    assert.deepEqual(tables, ["MODEL_LANE_CALLS_TABLE"], "the allowance reaches a second table");
    const selects = [...allowance.matchAll(/\.select\(([^)]*)\)/g)].map((m) => m[1].replace(/\s+/g, " ").trim());
    assert.deepEqual(selects, ['"id", { count: "exact", head: true }'], "the allowance reads rows, not a count");
    assert.doesNotMatch(allowance, /\.rpc\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(/, "the allowance writes");
  });

  it("the ledger composes the answer, and it never learns the lane exists", () => {
    const factsSrc = read("../src/lib/employee-chat-facts.js");
    assert.doesNotMatch(factsSrc, /model-lane|routeQuestion|callModelLane/,
      "the facts path must not know the lane exists");
    // A route arriving from outside is checked against this module's own set.
    assert.match(factsSrc, /ANSWERABLE_KINDS\.has\(forced\)/);
  });

  it("the view asks the lane only after its own ladder found nothing", () => {
    const view = read("../src/components/os/views/EmployeeChatView.jsx");
    const guard = view.indexOf("if (!classifyEmployeeQuestion(q))");
    const call = view.indexOf("await routeQuestion(");
    assert.ok(guard > 0 && call > guard, "a phrasing we already understand never costs a call");
    // The routed reply is composed by the deterministic answerer, not the lane.
    const routedBlock = view.slice(guard, view.indexOf("fetchFounderQuery(client, workspaceId, scoped)"));
    assert.match(routedBlock, /answerEmployeeQuestion\(\{/);
    assert.match(routedBlock, /kind: routed\.kind/);
    assert.match(routedBlock, /· routed/, "the cite says the route was inferred");
  });
});

describe("armed-ness is measurable, and only armed-ness", () => {
  const block = () => handlerBlock("model_lane_status", "route_question");

  it("the handler reports presence and never the key, the model, or a row", () => {
    const b = block();
    assertCagedTo(b, ["requireOwner", "json", "modelLaneConfigured"], "the model_lane_status handler");
    assert.match(b, /model_lane_configured: armed\.configured/);
    assert.doesNotMatch(b, /callModelLane/, "asking whether the lane is armed must not arm it");
    assert.doesNotMatch(b, /\.from\(|\.rpc\(/, "no table");
    assert.doesNotMatch(b, /MODEL_LANE_ENV_KEYS\.apiKey\)|getenv\(/, "the value never leaves");
  });

  it("modelLaneConfigured returns a boolean and NAMES, never the secret", () => {
    const armed = ml.modelLaneConfigured((k) => (k === "SESSIONTWIN_ANTHROPIC_KEY" ? "sk-secret-value" : undefined));
    assert.deepEqual(armed, { configured: true, missing: [] });
    const dark = ml.modelLaneConfigured(() => undefined);
    assert.deepEqual(dark, { configured: false, missing: ["SESSIONTWIN_ANTHROPIC_KEY"] });
    assert.doesNotMatch(JSON.stringify(armed), /sk-secret-value/);
  });

  it("the gate measures it instead of printing ? at it", () => {
    const gate = read("../bin/check-secrets.js");
    assert.match(gate, /action: "model_lane_status"/);
    assert.match(gate, /model_lane_configured/);
    // The three answers: refusal, older deploy, measured.
    assert.match(gate, /answered 200 without a model_lane_configured boolean/);
    // And it no longer claims nothing can read it.
    const notReadable = gate.slice(gate.indexOf("NOT_READABLE_FROM_HERE = "), gate.indexOf("console.log(\"\")"));
    assert.doesNotMatch(notReadable, /\["SESSIONTWIN_ANTHROPIC_KEY"/,
      "a secret that is measured must not also be listed as unmeasurable");
  });
});

describe("guards the guard — the cage fires on the mutation that defeated the old one", () => {
  const PAD = "\n      // padding so the slice-size floor is not what fails\n".repeat(8);
  const ALLOWED = [
    "requireOwnerMutation", "json", "modelLaneConfigured", "callModelLane",
    "routeQuestionSystem", "parseQuestionRoute", "recordModelLaneCall",
  ];
  const HANDLER = (extra) => `action === "route_question") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error }, iam.status);
      const text = String(body.text || "").trim().slice(0, 500);
      const armed = modelLaneConfigured();
      if (!armed.configured) return json({ reason: "model_lane_unconfigured" }, 503);
${extra}      const lane = await callModelLane({ system: routeQuestionSystem(), prompt: text });
      const kind = lane.ok ? parseQuestionRoute(lane.text) : null;
      await recordModelLaneCall(sr, { use: "routing" });
      return json({ ok: true, kind });${PAD}
    }`;

  it("the handler as it stands is inside the cage", () => {
    assertCagedTo(HANDLER(""), ALLOWED, "fixture");
  });

  it("THE MUTATION: a ledger read reaches the prompt under a helper name", () => {
    /* The exact change the old assertion could not see. `loadRecentMissions`
     * is not `.from(` and it is not `.rpc(`, so the founder's mission rows
     * would arrive in a third-party model's prompt with the suite green. */
    const mutant = HANDLER(
      "      const rows = await loadRecentMissions(sr, workspaceId);\n",
    );
    assert.doesNotMatch(mutant, /\.from\(|\.rpc\(/, "the old assertion still passes on this — that is the defect");
    assert.throws(
      () => assertCagedTo(mutant, ALLOWED, "fixture"),
      /loadRecentMissions/,
      "the cage did not notice a mission reader in the routing handler",
    );
  });

  it("and on the same read renamed to look innocent", () => {
    const mutant = HANDLER("      const ctx = await context(sr, workspaceId);\n");
    assert.throws(() => assertCagedTo(mutant, ALLOWED, "fixture"), /context/);
  });
});

describe("the cage — where the lane may never reach", () => {
  it("nothing in the lane touches the database", () => {
    const lane = read("functions/_shared/model-lane.ts");
    assert.doesNotMatch(lane, /SupabaseClient|\.from\(|\.rpc\(/);
  });

  it("the facts path and the verifier never import the lane", () => {
    for (const rel of [
      "functions/_shared/founder-query-edge.ts",
      "functions/_shared/employee-chat.ts",
      "functions/_shared/verdict-write.ts",
      "functions/verify/index.ts",
      "functions/report/index.ts",
    ]) {
      assert.doesNotMatch(read(rel), /model-lane/, `${rel} must not know the lane exists`);
    }
  });

  it("callModelLane is invoked only by the named handlers", () => {
    const calls = workspace.split("callModelLane(").length - 1;
    /* The ratchet that keeps the lane narrow. Raised 2 → 3 on 2026-09-04 for
     * `route_question` (Stage 6) — deliberately, and named here so the next
     * raise is a decision someone has to write down rather than a number that
     * drifted. The three: compose_command, label_company_map, route_question. */
    assert.equal(calls, 3, "exactly three call sites in workspace");
    for (const handler of ['action === "compose_command"', 'action === "label_company_map"', 'action === "route_question"']) {
      assert.ok(workspace.includes(handler), `${handler} is one of the three`);
    }
    assert.doesNotMatch(read("functions/answer/index.ts"), /callModelLane/);
  });
});
