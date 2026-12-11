// B1d — the tool matcher is a fixed list, and a list can fall behind.
//
// `.claude/settings.json` routes PreToolUse for a named set of tools. A tool
// that is not on that list never reaches the hook at all: it is ungoverned by
// construction, no matter how carefully `effectSpecForTool` and
// `touchesRuntime` handle it. During the 2026-08-03 lock-out an agent could see
// that gap and chose not to use it; the gap is the finding, not the restraint.
//
// THE CHOICE, and its cost. Two options were available:
//   (a) govern by default — route `.*` and let the hook pass through what it
//       cannot classify. Closes the class completely, and spawns a hook process
//       for every Read, Grep and Glob: real latency on every tool call, for a
//       set of tools that provably propose nothing.
//   (b) keep the explicit list and make the DRIFT impossible to ship — a test
//       that fails the moment the classifier learns a tool the matcher does not
//       route. Zero runtime cost. Does not protect against a tool nobody has
//       written a classifier for yet.
//
// (b) was what this file used to be, and its own closing test declared the
// remaining hole in one line: an unknown tool "proposes nothing and is refused
// by nothing".
//
// ── THE TRADE-OFF WAS RE-TAKEN, 2026-08-10, AND (a) WON. Read before reverting.
//
// The declared boundary stopped being hypothetical. `mcp__*` is a tool surface
// that GROWS at runtime from servers this repository has never seen — an MCP
// server with filesystem or shell capability was a complete bypass, because
// neither half of option (b) could reach it: the classifier had no name for it,
// and the matcher could not have routed a name nobody knows in advance. "A
// brand-new harness tool that writes files is ungoverned until someone teaches
// the classifier about it" is not a documented limit when the tool surface is
// extensible; it is the governed path being optional.
//
// So both halves changed together, and neither works alone:
//   · the classifier now ALLOWLISTS the read-only tools and gates everything
//     else as `shell.run`/IRREVERSIBLE (`an-unclassified-tool-is-not-an-
//     unnoticed-one`), and
//   · the matcher routes every tool, because a gate the call never reaches is
//     not a gate.
//
// The latency objection that chose (b) is answered where it belongs: the
// exploratory tools return from `effectSpecForTool` with `null` before the hook
// spawns anything, so the cost of routing them is one short-lived node process,
// which the matcher already paid for Read/Grep/Glob.
//
// Two tests below were INVERTED by that decision. Each says so in place, with
// what it used to assert and why the new assertion is strictly stronger.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { claudeSettings, cursorSettings } from "../../src/hooks.js";
import { governed } from "../../src/participant.js";
import {
  effectSpecForTool, touchesRuntime, isExploratoryTool, TOOLS_THAT_MUST_REACH_THE_HOOK,
} from "../../hooks/lib.mjs";
import { mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = "/repo";

/** Routed for graph nudge only — pass-through, no effect, no tamper verdict. */
const NUDGE_ONLY = new Set(["Read", "Grep", "Glob"]);

/**
 * Every tool name this runtime has an opinion about.
 *
 * Derived by ASKING the code, not by copying the matcher — a list copied from
 * the thing under test agrees with it by construction and proves nothing. A
 * tool is "governed" if either the classifier makes an effect for it or the
 * tamper check refuses it.
 */
const CANDIDATES = [
  "Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "Shell",
  "WebFetch", "WebSearch", "Read", "Grep", "Glob", "Task", "TodoWrite",
  // The names that made option (b) untenable. They are not hypothetical: the
  // first is what an MCP filesystem server is called, and the second is what
  // every tool this runtime meets after today is called.
  "mcp__filesystem__write_file", "SomeToolInventedNextYear",
];

/** The effective predicate of a Claude Code matcher: absent means every tool. */
const coversWith = (entries) => (tool) => entries.some((e) => {
  if (e.matcher === undefined || e.matcher === null || e.matcher === "") return true;
  try { return new RegExp(e.matcher).test(tool); } catch { return false; }
});

function governedTools() {
  const out = [];
  for (const t of CANDIDATES) {
    const input = { file_path: "/repo/.claude/settings.json", command: "rm -rf .stwin/hooks",
                    notebook_path: "/repo/.claude/settings.json", url: "https://example.com" };
    const spec = effectSpecForTool(t, input, REPO);
    const tamper = touchesRuntime(t, input, REPO);
    if (spec || tamper) out.push(t);
  }
  return out;
}

const matcherOf = (settings) => settings.hooks.PreToolUse[0].matcher;

describe("the matcher routes every tool the runtime has an opinion about", () => {
  // THREE-CASE OBSERVABLE — the value is the set difference:
  //   healthy   every governed tool is in the matcher   -> empty difference
  //   drifted   the classifier knows a tool the matcher does not route
  //                                                     -> this test names it
  //   crashed   the settings have no matcher at all     -> asserted separately

  test("harness: the settings really do carry a matcher", () => {
    const m = matcherOf(claudeSettings(REPO));
    assert.equal(typeof m, "string", "no matcher means this test proves nothing");
    assert.ok(m.length > 0);
  });

  test("harness: the classifier really does govern something", () => {
    const g = governedTools();
    assert.ok(g.length >= 5,
      `only ${g.length} governed tools found — the probe is broken, not the product`);
  });

  test("every governed tool is routed by the Claude Code matcher", () => {
    // Written as the effective regex predicate rather than `split("|")` set
    // membership, because the shipped matcher is no longer a list of names and a
    // membership test would report a correct `.*` as covering nothing.
    const covers = coversWith(claudeSettings(REPO).hooks.PreToolUse);
    const missing = governedTools().filter((t) => !covers(t));
    assert.deepEqual(missing, [],
      `these tools produce an effect or a tamper verdict and reach the hook for neither: ${missing.join(", ")}`);
  });

  // ── INVERTED, DELIBERATELY. Read before restoring it. ─────────────────────
  //
  // This used to assert that the matcher names NO tool the runtime ignores —
  // the latency half of the (a)/(b) trade-off in the header. It was a real
  // check of a real cost, and it is incompatible with the answer to `mcp__*`:
  // a matcher that routes only names someone wrote down cannot route a name
  // nobody knows yet, and an unroutable tool call is ungoverned no matter what
  // the classifier would have said about it.
  //
  // The cost it guarded has not been waved away, it has been MOVED, and the
  // replacement measures it at the layer that now pays it: an ignored tool must
  // cost nothing beyond the hook process, i.e. it must produce no effect
  // proposal, so `pre-tool.mjs` returns before it spawns the control plane.
  // That is the assertion below, and it fails for exactly the regression the
  // discarded one existed to catch — a classifier that starts proposing effects
  // for Read and Grep.
  test("routing every tool is not the same as governing every tool", () => {
    const covers = coversWith(claudeSettings(REPO).hooks.PreToolUse);
    assert.equal(covers("mcp__filesystem__write_file"), true,
      "an MCP tool must reach the hook, or the classifier never gets to see it");
    assert.equal(covers("SomeToolInventedNextYear"), true,
      "a tool nobody has named must reach the hook — that is what closes the boundary");

    // The instrument, proved before it is trusted (R13): a narrowed matcher must
    // NOT cover these, or the two assertions above hold for any input at all.
    const narrow = coversWith([{ matcher: "Write|Edit|Bash" }]);
    assert.equal(narrow("mcp__filesystem__write_file"), false,
      "harness failure: the coverage predicate cannot distinguish a narrowed matcher");

    // …and the cost the discarded test guarded, at its new layer.
    for (const t of [...NUDGE_ONLY, "TodoWrite"]) {
      assert.equal(effectSpecForTool(t, { path: "x", pattern: "x", file_path: "/repo/a" }, REPO), null,
        `${t} now proposes an effect — every exploratory call would spawn the control plane`);
    }
    for (const t of NUDGE_ONLY) {
      assert.equal(isExploratoryTool(t, { path: "x", pattern: "x" }, REPO), true,
        `${t} must be nudge-eligible when routed`);
    }
  });

  // ── THIS TEST WAS INVERTED, DELIBERATELY. Read before restoring it. ──────
  //
  // It used to read `cursorSettings(REPO).hooks.preToolUse[0].matcher` and check
  // that every tool NAMED there was one the runtime governs or nudges — the
  // "no spurious tools" direction, which is the latency question.
  //
  // That test passed for the entire time the defect existed, because it was
  // pointed the wrong way. The shipped Cursor matcher was
  // `Write|Shell|Read|Grep|Glob` beside a Claude matcher naming eleven tools:
  // **Bash, Edit, MultiEdit and WebFetch were in Claude's and in neither of
  // Cursor's** — four of the five ways an agent changes the world, installed and
  // never routed. Every name Cursor DID list was governed, so "no spurious
  // tools" was true and green throughout. A test can only see the direction it
  // is written in, and this one was written in the cheap direction.
  //
  // The fix in `src/hooks.js` ships NO matcher, which in this codebase's own
  // convention (and in `governed()`'s) means EVERY tool — the only choice that
  // cannot be wrong in the dangerous direction on a machine with no
  // `cursor-agent` to ask what Cursor calls its tools.
  //
  // So the assertion is now COVERAGE, not spuriousness, and it is strictly
  // stronger: it fails for the original defect, and it keeps its meaning if
  // someone later writes a real matcher from a real Cursor. Nothing was weakened
  // — the discarded half asked about latency, and the half that replaced it asks
  // whether the agent is governed at all.
  test("Cursor routes every governed tool, not merely no ungoverned ones", () => {
    const entries = cursorSettings(REPO).hooks.preToolUse;
    assert.ok(entries.length >= 1, "harness failure: Cursor ships no preToolUse entry to inspect");

    // An absent matcher is "every tool"; a present one is a regex over the name.
    // Written as the effective predicate rather than as `split("|")` so the
    // check does not stop being a check the moment the matcher is a real regex.
    const covers = coversWith(entries);

    // Prove the instrument before trusting it (R13): a `covers` that answered
    // true for everything — which is what an absent matcher legitimately does —
    // is indistinguishable from a broken predicate. A name no vocabulary
    // contains must still be covered under "no matcher", and a deliberately
    // narrow matcher must NOT be, or this test cannot fail.
    assert.equal(covers("SomeToolInventedNextYear"), true,
      "harness failure: the shipped config is supposed to route every tool");
    const narrow = [{ matcher: "Write|Read" }];
    const narrowCovers = (tool) => narrow.some((e) => new RegExp(e.matcher).test(tool));
    assert.equal(narrowCovers("Bash"), false,
      "harness failure: the coverage predicate cannot distinguish a narrowed matcher");

    // THE DISTINGUISHING OBSERVABLE: the governed tools Cursor does not route.
    // Empty is healthy. Under the old shipped matcher this list was
    // Edit, MultiEdit, NotebookEdit, Bash, WebFetch, WebSearch.
    const missing = governedTools().filter((t) => !covers(t));
    assert.deepEqual(missing, [],
      `Cursor does not route governed tools — installed, and never called for: ${missing.join(", ")}`);

    // And the nudge-only tools stay reachable, so the two agents behave the same
    // way about CODE CONTEXT rather than only about effects.
    for (const t of NUDGE_ONLY) {
      assert.equal(covers(t), true, `${t} must reach the Cursor hook for the graph nudge`);
    }
  });

  // ── INVERTED, DELIBERATELY. This is the hole, not a limit. ────────────────
  //
  // It used to read: "an unknown tool proposes nothing and is refused by
  // nothing", pinned as a declared boundary. The declaration was honest and the
  // boundary was the defect — with `mcp__*` the set of unknown tools is not a
  // tail of exotic cases, it is every tool an operator adds after install. A
  // test that pins a hole keeps the hole; this one now pins its closure, and it
  // fails the moment `effectSpecForTool` goes back to answering `null` for a
  // name it does not recognise.
  test("the boundary is closed: an unknown tool is gated, not ignored", () => {
    const unknown = "SomeToolInventedNextYear";
    const spec = effectSpecForTool(unknown, { file_path: "/repo/x" }, REPO);
    assert.ok(spec, "an unknown tool proposed nothing — it reaches the world ungoverned");
    assert.equal(spec.kind, "shell.run", "an unnamed capability is the unknown kind");
    assert.equal(spec.reversibility, "IRREVERSIBLE",
      "…and IRREVERSIBLE is what makes `defaults.unclassified` gate it");
    assert.ok(touchesRuntime(unknown, { file_path: "/repo/.claude/settings.json" }, REPO),
      "an unknown tool writing the governance itself must trip the guard, not merely queue a decision");
  });
});

// ── H6 — `matcherCovers()` asked about three tools out of eight ─────────────
//
// `governed()` refuses a matcher that cannot fire for the tools that change the
// world, and its list was `["Bash", "Write", "Edit"]`. A matcher naming exactly
// those three passed the launch check while `MultiEdit`, `NotebookEdit`,
// `WebFetch`, `WebSearch` and every `mcp__*` call went straight past the hook —
// the `"NoSuchToolEver"` defect at three-eighths strength, and green.
//
// The repair is not a longer literal list. `governed()` now asks the classifier
// itself which tool names produce an effect, so the two cannot drift: teaching
// the classifier a tool the matcher does not route makes the LAUNCH refuse,
// which is one layer earlier than this file's own drift test.
describe("the launch check refuses a matcher narrower than the classifier", () => {
  function repoWithMatcher(matcher) {
    const repo = scratch("stwin-h6-");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    mkdirSync(join(repo, ".stwin", "hooks"), { recursive: true });
    for (const f of ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"]) {
      copyFileSync(join(HERE, "..", "..", "hooks", f), join(repo, ".stwin", "hooks", f));
    }
    const cmd = (n) => `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/${n}"`;
    writeFileSync(join(repo, ".claude", "settings.json"), JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher, hooks: [{ type: "command", command: cmd("pre-tool.mjs") }] }],
        PostToolUse: [{ matcher, hooks: [{ type: "command", command: cmd("post-tool.mjs") }] }],
      },
    }));
    return repo;
  }
  const HOOKED = { id: "claude-code", command: "node", governance: "hooks" };

  // THREE-CASE OBSERVABLE — the value is `governed(...).ok`:
  //   healthy   the matcher the installer writes    -> true
  //   narrowed  a matcher missing any effect tool   -> false, and it names them
  //   crashed   the fixture is not really governed  -> the healthy case catches it

  test("healthy: the matcher the real installer writes is accepted", () => {
    // The control. Without it every refusal below could be the fixture failing
    // some unrelated check, and the test would prove nothing about matchers.
    const repo = scratch("stwin-h6-ok-");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    mkdirSync(join(repo, ".stwin", "hooks"), { recursive: true });
    for (const f of ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"]) {
      copyFileSync(join(HERE, "..", "..", "hooks", f), join(repo, ".stwin", "hooks", f));
    }
    writeFileSync(join(repo, ".claude", "settings.json"), JSON.stringify(claudeSettings(repo)));
    assert.equal(governed(HOOKED, repo).ok, true,
      "harness failure — the fixture is refused for some reason other than its matcher");
  });

  const NARROWED = {
    "the old three-tool list, which used to pass": "Bash|Write|Edit",
    "every named effect tool, but no MCP call": "Bash|Shell|Write|Edit|MultiEdit|NotebookEdit|WebFetch|WebSearch",
    "file writes only": "Write|Edit|MultiEdit",
    "a matcher anchored so nothing else can match": "^(Bash|Write|Edit)$",
  };
  for (const [why, matcher] of Object.entries(NARROWED)) {
    test(`${why} is refused`, () => {
      const r = governed(HOOKED, repoWithMatcher(matcher));
      assert.equal(r.ok, false,
        `matcher ${JSON.stringify(matcher)} was accepted — every tool it omits is ungoverned by construction`);
      // The refusal must name the MATCHER, not the routing. Before this branch
      // existed the narrowed case fell through to "does not route
      // pre-tool.mjs", which is false — the hook is routed, under a matcher
      // that cannot fire for it — so an operator reinstalls, reads the same
      // sentence, and learns nothing (B1b).
      assert.match(r.reason, /matcher/i,
        `the refusal blamed the routing rather than the matcher: ${r.reason}`);
      assert.match(r.reason, /hooks install/, "…and it must name the command that fixes it");
    });
  }

  test("the list `governed()` consults is bound to what the classifier does", () => {
    // `TOOLS_THAT_MUST_REACH_THE_HOOK` is a constant, and a constant can go
    // stale exactly the way `MUST_MATCH` did — it named three tools while the
    // classifier answered for eight, and nothing compared them. Importing it
    // stops the two from being edited separately; this stops it from listing a
    // tool the classifier ignores, which would make `governed()` demand
    // coverage for a name that needs none.
    for (const t of TOOLS_THAT_MUST_REACH_THE_HOOK) {
      assert.ok(effectSpecForTool(t, { file_path: "/repo/x", command: "rm -rf /", url: "https://x" }, REPO),
        `${t} is required to reach the hook and the classifier proposes nothing for it`);
    }
    // …and the two sentinels really are sentinels: names no vocabulary
    // contains, so requiring them forces a matcher that routes everything.
    for (const t of ["mcp__stwin_probe__write_file", "AToolThisRuntimeHasNeverHeardOf"]) {
      assert.ok(TOOLS_THAT_MUST_REACH_THE_HOOK.includes(t),
        `${t} left the list — a matcher naming only known tools would pass again`);
    }
  });

  test("the accepted matcher covers every tool the classifier answers for", () => {
    // Derived from the classifier rather than copied from the installer: a list
    // taken from the thing under test agrees with it by construction.
    const covers = coversWith(claudeSettings(REPO).hooks.PreToolUse);
    for (const t of CANDIDATES) {
      if (!effectSpecForTool(t, { file_path: "/repo/x", command: "rm -rf /", url: "https://x" }, REPO)) continue;
      assert.equal(covers(t), true, `${t} produces an effect and the matcher cannot fire for it`);
    }
  });
});
