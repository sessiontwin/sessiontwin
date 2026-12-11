/**
 * A pre-flight that read a stray environment variable and asked for money.
 *
 * REGRESSION SOURCE — 2026-08-27. `scripts/skills-ab.js` smoke-tested the
 * launcher with a bare `claude -p`, inheriting whatever the calling shell had,
 * and treated `Credit balance is too low` as proof the Anthropic account was
 * unfunded. It was not. The string means `claude` found an ANTHROPIC_API_KEY in
 * the environment — normal in an IDE or agent shell — and billed the key
 * instead of the Max/Pro OAuth the RUNTIME uses, because the runtime launches
 * through `preferClaudeSubscriptionEnv` and this check did not.
 *
 * The product had already written the warning down. `stwin/src/prefer-
 * subscription-env.js` names this exact false alarm in its own docstring, and
 * still the pre-flight tested the one auth path the product deliberately does
 * not take. Measured minutes apart on one Mac, one shell:
 *
 *   claude -p …                          → Credit balance is too low
 *   env -u ANTHROPIC_API_KEY claude -p … → You've hit your session limit ·
 *                                          resets 1:10am (Asia/Jerusalem)
 *
 * The subscription worked. It was rate-limited, which is free and passes on its
 * own. The founder was told the company needed funding.
 *
 * Second fact, and the reason `status` is not an input anywhere below: a refusal
 * has been observed coming back with EXIT CODE 0, so a check that trusts the
 * exit code calls a launcher that will do no work healthy. (On this Mac today,
 * `claude 2.1.169 -p` exited 1 for both refusals — which is the same lesson from
 * the other side: the number is not a verdict, and a probe that demanded 0 would
 * refuse a healthy CLI.)
 *
 * So this file pins the four outcomes apart, because they cost four different
 * things: proceed, wait, log in, pay. `funding: true` is reachable from exactly
 * one of them, and it is not the one that fired.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CLAUDE_PROBE_PROMPT,
  classifyClaudeProbe,
  probeAuthPath,
  probeClaude,
  resetTimeFrom,
} from "../scripts/skills-ab.js";

/* The two answers this Mac actually gave, byte for byte. */
const CREDIT = "Credit balance is too low";
const SESSION_LIMIT = "You've hit your session limit · resets 1:10am (Asia/Jerusalem)";

/**
 * The runner, injected. Nothing here spawns `claude`, and nothing spends.
 *
 * It also KEEPS every call, because the strip only counts if it reaches the
 * child — "we computed a clean env" and "the child was handed one" are two
 * different claims and only the second one is the fix.
 */
function harness(claudeAnswer, baseEnv, { onPath = true } = {}) {
  const calls = [];
  const run = (cmd, argv, opts = {}) => {
    calls.push({ cmd, argv, opts });
    if (cmd === "sh") {
      return onPath
        ? { ok: true, status: 0, timedOut: false, stdout: "/opt/homebrew/bin/claude\n", stderr: "", error: null }
        : { ok: false, status: 1, timedOut: false, stdout: "", stderr: "", error: null };
    }
    return {
      ok: (claudeAnswer.status ?? 1) === 0,
      status: claudeAnswer.status ?? 1,
      timedOut: Boolean(claudeAnswer.timedOut),
      stdout: claudeAnswer.stdout || "",
      stderr: claudeAnswer.stderr || "",
      error: claudeAnswer.error || null,
    };
  };
  return { calls, ...probeClaude({ run, baseEnv, timeoutMs: 90_000 }) };
}

// 2026-11-13 (legal audit L-17): the runtime now KEEPS an explicitly provided
// API key and strips it only on STWIN_PREFER_SUBSCRIPTION=1. The "stray key"
// scenario this file was written for is therefore a shell that opted into the
// subscription path and still carried a key; a shell with a key and no opt-in
// is a deliberate API-key run (`keyShell`). The earlier fixture, with no
// opt-in, pinned the old strip-by-default, which was the defect.
const strayKeyShell = { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk" + "-ant-api03-stray-key-from-the-agent-shell", STWIN_PREFER_SUBSCRIPTION: "1" };
const keyShell = { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk" + "-ant-api03-stray-key-from-the-agent-shell" };

test("the credit string from a shell carrying an API key is not a bill", () => {
  const { verdict, auth } = harness({ stdout: CREDIT, status: 1 }, strayKeyShell);

  assert.equal(verdict.funding, false,
    "this is the original defect: the founder was told to fund an account that was fine");
  assert.notEqual(verdict.state, "unfunded");
  assert.equal(verdict.state, "api-key-shadow");
  assert.equal(auth.apiKeyMode, false,
    "STWIN_PREFER_SUBSCRIPTION was set, so this was never a deliberate API-key run");
  assert.match(verdict.headline, /false alarm/i);
  assert.doesNotMatch(`${verdict.headline} ${verdict.fix}`, /fund the Anthropic account/,
    "the one sentence that must never appear on this path");
});

test("the strip reaches the child, not just the helper's return value", () => {
  const { calls } = harness({ stdout: CREDIT, status: 1 }, strayKeyShell);
  const probe = calls.find((c) => c.cmd === "claude");

  assert.ok(probe, "the launcher was never probed at all");
  assert.equal(probe.argv[0], "-p");
  assert.equal(probe.argv[1], CLAUDE_PROBE_PROMPT);
  assert.equal(probe.opts.env.ANTHROPIC_API_KEY, undefined,
    "the pre-flight handed the child the key again — it is testing a path the runtime never takes");
  assert.equal(probe.opts.timeout, 90_000,
    "macOS has no timeout(1); the bound has to come from the spawn itself");
});

test("which auth path was tested is printed, so a reader can tell which one it was", () => {
  assert.match(probeAuthPath(strayKeyShell).label, /subscription OAuth.*stripped ANTHROPIC_API_KEY/,
    "a pre-flight that does not say which auth path it tested cannot be checked by a person");
  assert.match(
    probeAuthPath(keyShell).label,
    /API key, deliberately/);
});

test("a session limit is temporary, and carries the reset time the CLI gave", () => {
  const { verdict } = harness({ stdout: SESSION_LIMIT, status: 1 }, { PATH: "/usr/bin" });

  assert.equal(verdict.state, "rate-limited");
  assert.equal(verdict.temporary, true);
  assert.equal(verdict.funding, false, "a rate limit is a clock, not an invoice");
  assert.equal(verdict.resetAt, "1:10am (Asia/Jerusalem)");
  assert.match(verdict.fix, /retry after 1:10am \(Asia\/Jerusalem\)/);
  assert.equal(resetTimeFrom("Claude usage limit reached · resets at 3pm"), "3pm");
  assert.equal(resetTimeFrom(CREDIT), null, "a reset time is reported, never invented");
});

test("a rate limit with no reset time says so instead of guessing one", () => {
  const { verdict } = harness({ stdout: "Claude usage limit reached", status: 1 }, { PATH: "/usr/bin" });
  assert.equal(verdict.state, "rate-limited");
  assert.equal(verdict.resetAt, null);
  assert.match(verdict.fix, /retry after the limit resets/);
});

test("exit code 0 with a refusal in the output is not success", () => {
  for (const answer of [CREDIT, SESSION_LIMIT, "Invalid API key · Please run /login"]) {
    const { verdict } = harness({ stdout: answer, status: 0 }, strayKeyShell);
    assert.equal(verdict.proceed, false,
      `exit 0 made a refusal read as a working launcher: ${answer}`);
    assert.notEqual(verdict.state, "healthy");
  }
});

test("an answer nobody wrote a pattern for is unknown, never success", () => {
  for (const answer of ["", "Something went wrong (request_id: abc123)", "API Error: 529 overloaded"]) {
    const { verdict } = harness({ stdout: answer, status: 0 }, { PATH: "/usr/bin" });
    assert.equal(verdict.state, "unknown",
      `unrecognised output scored as healthy — both arms then produce no work `
      + `and the report reads "the skill changes nothing": ${JSON.stringify(answer)}`);
    assert.equal(verdict.proceed, false);
    assert.equal(verdict.funding, false, "unknown is not a diagnosis, least of all a financial one");
  }
});

test("healthy is something the CLI said, and the exit code decides nothing", () => {
  const ok = harness({ stdout: "READY\n", status: 1 }, strayKeyShell).verdict;
  assert.equal(ok.state, "healthy", "a probe that demanded exit 0 would refuse a working CLI");
  assert.equal(ok.proceed, true);
  assert.match(ok.headline, /subscription OAuth/, "the passing line must name the path it passed on");
});

test("out of credit on a DELIBERATE api-key run is the one real funding blocker", () => {
  const { verdict, auth } = harness({ stdout: CREDIT, status: 1 },
    keyShell);

  assert.equal(auth.apiKeyMode, true, "the operator asked for the API path on purpose");
  assert.equal(verdict.state, "unfunded");
  assert.equal(verdict.funding, true, "refusing to ever say 'unfunded' would be the opposite lie");
  assert.match(verdict.fix, /fund the Anthropic account/);
});

test("not logged in is a login, not a payment", () => {
  const { verdict } = harness({ stderr: "Invalid API key · Please run /login", status: 1 },
    { PATH: "/usr/bin" });
  assert.equal(verdict.state, "not-logged-in");
  assert.equal(verdict.funding, false);
  assert.equal(verdict.temporary, false, "a login does not resolve itself by waiting");
  assert.match(verdict.fix, /LOGIN blocker/);
});

test("a launcher that never answered is not a launcher that failed to pay", () => {
  const timedOut = harness({ timedOut: true, status: null }, strayKeyShell).verdict;
  assert.equal(timedOut.state, "timeout");
  assert.equal(timedOut.temporary, true);
  assert.equal(timedOut.funding, false);

  const missing = harness({ stdout: "" }, strayKeyShell, { onPath: false }).verdict;
  assert.equal(missing.state, "missing");
  assert.equal(missing.funding, false);
});

test("every state is decided without reading the exit code", () => {
  const answers = [
    { stdout: CREDIT }, { stdout: SESSION_LIMIT }, { stdout: "READY" },
    { stdout: "Invalid API key · Please run /login" }, { stdout: "who knows" },
  ];
  for (const a of answers) {
    const zero = harness({ ...a, status: 0 }, strayKeyShell).verdict.state;
    const one = harness({ ...a, status: 1 }, strayKeyShell).verdict.state;
    assert.equal(zero, one,
      `the verdict for ${JSON.stringify(a.stdout)} moved with the exit code — `
      + "it has been observed as 0 on a refusal and 1 on a working CLI, so it is not a signal");
  }
});

test("the classifier is pure enough to be checked without the harness", () => {
  const shadow = classifyClaudeProbe({ stdout: CREDIT, status: 0 },
    { apiKeyMode: false, stripped: ["ANTHROPIC_API_KEY"], label: "Max/Pro subscription OAuth" });
  assert.equal(shadow.funding, false);
  assert.match(shadow.fix, /prefer-subscription-env/,
    "the fix should point at the file that predicted this, so the next reader stops sooner");
});
