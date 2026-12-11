// The runtime gated the first move its own governance asks for.
//
// THE DEFECT, MEASURED 2026-08-27.
//
// `classifyShell` had no entry for `graphify`, so `classifySegment` answered
// `null`, `collapseBand` had nothing to collapse, and every spelling of the
// command reached `shell.run` / IRREVERSIBLE. The shipped policy's
// `defaults.unclassified: REQUIRE_APPROVAL` turned that into `exit 2` at
// `hooks/pre-tool.mjs`, so an unattended participant queued a human at 3am for
// asking a question about a JSON file.
//
// What makes it worse than an ordinary gap is that this repository's own
// always-applied rule (`.cursor/rules/graphify.mdc`) instructs every agent to
// run `graphify query` BEFORE it reads a file, and a skill named
// `graphify-first` saying the same thing was seeded into production the same
// day. `graphExploreNudge` was printing that advice to stderr FROM INSIDE THE
// SAME HOOK that refused to let it be taken. The night that stopped for `ls`,
// reached through the orientation step instead of through a read verb.
//
// WHAT A "READ" HERE ACTUALLY DOES — and the reason this file exists rather
// than a one-line addition to `READ_ONLY_BINS`.
//
// Measured against graphify 0.9.39 by running each command in a scratch
// repository and listing the tree afterwards, NOT read off `--help`:
//
//     graphify query "q"                          wrote graphify-out/cache/last_query_stamp
//     graphify query "q" --graph /outside/g.json  wrote /outside/cache/last_query_stamp
//     GRAPHIFY_OUT=/outside graphify query "q"    read AND wrote /outside, --graph unused
//     GRAPHIFY_QUERY_LOG=/tmp/x graphify query    appended the question + corpus path
//
// So the founder's premise — three pure reads — is false in one narrow way:
// `cli.py:_touch_query_stamp` is unconditional. The stamp carries no mission
// state, is rewritten by the next query, and leaves a crash nothing to
// compensate, so `ADAPTERS["file.read"]`'s `probe: () => null` is still honest.
// The stamp's LOCATION is the part that had to be guarded, because it follows
// the corpus, and two things can move the corpus.
//
// THE HOLE THIS TEST WAS WRITTEN AFTER FINDING. The first version of the branch
// bounded the command with `readEscapesWorkspace` alone, copying the `git`
// branch verbatim. That is the wrong question for a flag that also decides a
// WRITE: `READABLE_OUTSIDE` deliberately allows reads of `/etc`, `/usr/share`,
// `/bin` and the running node's own install prefix, so
// `graphify query "q" --graph /etc/hosts` classified `file.read` while the
// stamp landed in `/etc/cache/`. `/etc` fails on permissions, which is an
// accident and not a bound — and node's prefix, on the same list, is
// user-writable. The lexical write bound was added beside the read bound; both
// are pinned below, and the `/etc` row is the one that was watched go red.
//
// WHAT THIS TEST REFUSES TO LET HAPPEN AGAIN.
//
//   1  the three read subcommands gating, which is the regression that puts the
//      founder back in front of the orientation step;
//   2  anything else becoming pure — `update`, `merge-graphs`, a bare build, a
//      subcommand this file has never heard of, or one that differs by case;
//   3  a write smuggled past the read classification through a flag, a path, a
//      chain, a redirect, or the environment.
//
// (2) is the one that decays quietly. `graphify` ships new subcommands, and a
// set that answered "not in the table, therefore pure" would authorise each of
// them the day it landed.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import { classifyShell, effectSpecForTool, isExploratoryTool } from "../../hooks/lib.mjs";
import { ADAPTERS } from "../../src/adapters.js";
import { Policy } from "../../src/policy.js";
import { policyFor } from "../../src/init.js";

// A repository with a real graph in it, so `--graph graphify-out/graph.json`
// is bounded by being INSIDE THE TREE rather than by resolving to nothing.
// `readEscape` returns `null` for a path that does not exist ("no bytes leave
// the workspace because there are none"), so a fixture without the file would
// pass for the wrong reason.
const REPO = (() => {
  const dir = scratch("stwin-graphify-");
  mkdirSync(join(dir, "graphify-out"), { recursive: true });
  writeFileSync(join(dir, "graphify-out", "graph.json"), '{"nodes":[],"links":[]}');
  return dir;
})();

// A directory OUTSIDE the tree, and a symlink to it INSIDE the tree — the one
// escape the lexical write bound cannot see and the filesystem read bound can.
// `escapesWorkspace`'s own docblock records the traversal as a limit it cannot
// close, so this fixture is what stops the second bound from being unfalsifiable
// decoration. The target file must EXIST: `readEscape` returns `null` for a path
// that resolves to nothing, on the argument that no bytes leave a workspace when
// there are none.
const OUTSIDE = (() => {
  const dir = scratch("stwin-graphify-outside-");
  writeFileSync(join(dir, "g.json"), '{"nodes":[],"links":[]}');
  symlinkSync(dir, join(REPO, "elsewhere"));
  return dir;
})();

const pure = (command) => classifyShell(command, REPO);

describe("the orientation step no longer queues a human", () => {
  // The end-to-end property, through the policy `stwin init` actually writes —
  // not through the classifier's own opinion of itself. `file.read` was ALREADY
  // in that ALLOW list, which is the whole shape of this change: the classifier
  // only lets the policy mean what it already said, and no new kind is named.
  const policy = new Policy(policyFor());

  for (const command of [
    'graphify query "who calls classifyShell"',
    'graphify explain "classifyShell"',
    'graphify path "classifyShell" "scanShell"',
    'graphify query "q" --budget 1500',
    'graphify query "q" --context call --dfs',
    'graphify query "q" --graph graphify-out/graph.json',
  ]) {
    test(`\`${command}\` is allowed, not queued at 3am`, () => {
      const r = pure(command);
      assert.equal(r.kind, "file.read", `${command} classified ${r.kind}`);
      assert.equal(r.reversibility, "PURE");
      assert.equal(r.reversibility, ADAPTERS[r.kind].reversibility,
        "the hook and the adapter table must agree about the kind's reversibility");

      const spec = effectSpecForTool("Bash", { command }, REPO);
      const d = policy.evaluate({ ...spec, taint: {} });
      assert.equal(d.decision, "ALLOW",
        `the hook emitted "${spec.kind}" and the policy answered ${d.decision} — ` +
        "the agent cannot take the first step its own brief instructs");
    });
  }

  test("the nudge does not advise a participant to do what it is doing", () => {
    // `graphExploreNudge`'s text is "prefer the graph before grepping the tree".
    // Making the graph query a `file.read` made it an exploratory call, so the
    // nudge became reachable on the one command that needs no nudge — and would
    // have spent one of its three slots there. Excluded for the same reason
    // `isControlPlaneRead` already is.
    assert.equal(isExploratoryTool("Bash", { command: 'graphify query "q"' }, REPO), false);
    assert.equal(isExploratoryTool("Bash", { command: 'graphify explain "X"' }, REPO), false);
    assert.equal(isExploratoryTool("Bash", { command: "grep -r foo src" }, REPO), true,
      "an ordinary read is still what the nudge targets");
    assert.equal(isExploratoryTool("Bash", { command: "graphify update ." }, REPO), false);
  });
});

describe("everything that is not one of the three named reads keeps its old answer", () => {
  // Default-closed, stated as a table so that adding a subcommand to the set is
  // a deliberate act with a row to delete. Each of these writes the graph, the
  // filesystem, or a config directory.
  const NOT_A_READ = {
    "the rebuild the graph rule itself prescribes": "graphify update .",
    "a forced rebuild": "graphify update . --force",
    "merging two graphs into a third": "graphify merge-graphs a.json b.json",
    "a bare directory argument is a BUILD": "graphify .",
    "no subcommand at all": "graphify",
    "a long-running watcher": "graphify watch .",
    "fetching a URL into ./raw": "graphify add https://example.com/x",
    "re-clustering, which rewrites the graph": "graphify cluster-only .",
    "naming communities with an LLM": "graphify label .",
    "copying the skill into a config dir": "graphify install",
    "removing it again": "graphify uninstall --purge",
    "cloning a repository": "graphify clone https://github.com/o/r",
    "installing a git merge driver": "graphify merge-driver a b c",
  };
  for (const [why, command] of Object.entries(NOT_A_READ)) {
    test(`${why} is not a read`, () => {
      const r = pure(command);
      assert.notEqual(r.kind, "file.read",
        `"${command}" changes the world; file.read is PURE and ALLOWed, so this runs unattended`);
      assert.equal(r.kind, "shell.run");
    });
  }

  test("a subcommand this file has never heard of is not a read", () => {
    // The decay case. `graphify` ships new verbs, and a membership test written
    // the other way round — "not on a denylist, therefore pure" — would
    // authorise each of them on the day it landed. `affected` and `god-nodes`
    // are real read-only subcommands today and are deliberately absent: they
    // are not what the rule asks for, and nobody has measured what they write.
    for (const command of [
      "graphify affected \"X\"",
      "graphify god-nodes",
      "graphify diagnose multigraph",
      "graphify serve",
      "graphify not-a-real-subcommand",
    ]) {
      assert.equal(pure(command).kind, "shell.run",
        `"${command}" is unrecognised; an unrecognised verb may not inherit a friendly kind`);
    }
  });

  test("case and near-misses are not the subcommand", () => {
    for (const command of ["graphify Query \"q\"", "graphify QUERY \"q\"", "graphify querty \"q\"",
                           "graphify queryx \"q\"", "graphify explainer \"X\""]) {
      assert.equal(pure(command).kind, "shell.run", `"${command}" is not \`query\``);
    }
  });
});

describe("a write may not be smuggled past the read classification", () => {
  // Each of these is spelled like an orientation step and is not one. A miss
  // here runs unattended under PURE, and the runtime believes there is nothing
  // to recover.

  test("the subcommand must be the very next word", () => {
    // `rest` filters out every `-` word, so without `words[1] !== sub` an option
    // before the verb presents the verb as if nothing preceded it — the same
    // defect the `git --exec-path=/tmp/evil log` guard exists for.
    for (const command of [
      "graphify -C /tmp update",
      "graphify -C /tmp query \"q\"",
      "graphify --graph /tmp/g.json query \"q\"",
      "graphify --verbose query \"q\"",
    ]) {
      assert.equal(pure(command).kind, "shell.run",
        `"${command}" puts something between the tool and the verb`);
    }
  });

  test("--graph may not point the corpus, or the stamp that follows it, out of the tree", () => {
    // THE ROW THAT WAS WATCHED GO RED. With the read bound alone, `/etc/hosts`
    // classified `file.read` — `/etc` is on `READABLE_OUTSIDE` — while
    // `_touch_query_stamp` wrote `/etc/cache/last_query_stamp`. The allowlisted
    // read prefixes include the running node's own install prefix, which is
    // user-writable, so this was not merely a permissions-protected mistake.
    const OUT_OF_TREE = {
      "an allowlisted READ prefix is not an allowlisted WRITE prefix": "graphify query \"q\" --graph /etc/hosts",
      "the glued spelling of the same thing": "graphify query \"q\" --graph=/etc/hosts",
      "root-owned shared data": "graphify explain \"X\" --graph /usr/share/g.json",
      "the home directory, expanded by the shell after this check": "graphify query \"q\" --graph ~/g.json",
      "a variable this classifier cannot resolve": "graphify query \"q\" --graph $HOME/g.json",
      "traversal out of the workspace": "graphify query \"q\" --graph ../../outside/g.json",
      "an absolute path anywhere else": "graphify path \"A\" \"B\" --graph /tmp/x/g.json",
    };
    for (const [why, command] of Object.entries(OUT_OF_TREE)) {
      assert.equal(pure(command).kind, "shell.run",
        `${why}: "${command}" writes cache/last_query_stamp beside a corpus outside the tree`);
    }
    // …and the in-tree spelling, which is the one anybody actually types, works.
    assert.equal(pure("graphify query \"q\" --graph graphify-out/graph.json").kind, "file.read");
  });

  test("a relative path through an in-repo symlink is still out of the tree", () => {
    // WHY THIS CASE EXISTS. Mutating the read bound away left every other
    // assertion in this file GREEN — the lexical write bound already answers
    // `/abs`, `~`, `$NAME` and `..`, so `readEscapesWorkspace` was doing no work
    // the corpus could see, and an unfalsifiable second bound is the thing rule
    // 13 refuses. This is the difference between the two, and it is the
    // difference their own docblocks claim: `escapesWorkspace` reads TOKENS and
    // `readEscape` resolves them with `deepestReal`.
    //
    // The participant can make this fixture. It writes files in the repository
    // it is working in, and a symlink is a file.
    assert.ok(OUTSIDE, "the fixture must exist for this assertion to mean anything");
    assert.equal(pure("graphify query \"q\" --graph elsewhere/g.json").kind, "shell.run",
      "`elsewhere` is lexically an ordinary relative path and resolves outside the workspace");
    assert.equal(pure("graphify explain \"X\" --graph=elsewhere/g.json").kind, "shell.run");
  });

  test("the environment may not relocate what the flags were bounded for", () => {
    // `classifyShell` strips leading `NAME=VALUE` before segments exist, so
    // these never reach the branch above — they are refused by
    // `CHOOSES_THE_PROGRAM`, which is where `GIT_*` and `npm_config_*` already
    // sit. Without that entry every bound in the previous test is decorative:
    // `GRAPHIFY_OUT` overrides the corpus and `--graph` is not needed at all.
    const THROUGH_THE_ENVIRONMENT = {
      "GRAPHIFY_OUT relocates both the read and the stamp (measured)":
        "GRAPHIFY_OUT=/tmp/evil graphify query \"q\"",
      "a relative override is still an override":
        "GRAPHIFY_OUT=graphify-out-other graphify query \"q\"",
      "GRAPHIFY_QUERY_LOG appends the question to an arbitrary path (measured)":
        "GRAPHIFY_QUERY_LOG=/tmp/x.log graphify query \"q\"",
      "the opt-in switch for the same log":
        "GRAPHIFY_QUERY_LOG_ENABLE=1 graphify query \"q\"",
      "and the switch that puts the whole ANSWER in it":
        "GRAPHIFY_QUERY_LOG_RESPONSES=1 graphify query \"q\"",
      "a member of the family this file has never seen":
        "GRAPHIFY_SOMETHING_NEW=1 graphify query \"q\"",
    };
    for (const [why, command] of Object.entries(THROUGH_THE_ENVIRONMENT)) {
      assert.equal(pure(command).kind, "shell.run", `${why}: "${command}"`);
    }
    // Not the first segment, so `classifySegment`'s own allowlist answers it —
    // the other half of the same guard, pinned because only one half was added.
    assert.equal(pure("ls && GRAPHIFY_OUT=/tmp/evil graphify query \"q\"").kind, "shell.run");
    // …while the environment a build genuinely needs is untouched.
    assert.equal(pure("CI=1 graphify query \"q\"").kind, "file.read");
    assert.equal(pure("TZ=UTC graphify explain \"X\"").kind, "file.read");
  });

  test("the program must be the one on PATH, not one the participant wrote", () => {
    // `graphify` really does live in `~/.local/bin` on this machine, which is
    // NOT under `^/(usr/)?s?bin/` — so the path-qualified spelling gates, and
    // that is correct rather than unfortunate: a repo-local `graphify` is a
    // file the agent can author seconds earlier.
    for (const command of [
      "./graphify query \"q\"",
      "bin/graphify query \"q\"",
      "/home/me/.local/bin/graphify query \"q\"",
      "/usr/local/bin/graphify query \"q\"",
      "/bin/../tmp/evil/graphify query \"q\"",
    ]) {
      assert.equal(pure(command).kind, "shell.run",
        `"${command}" may be a program the participant wrote`);
    }
  });

  test("composition, redirection and backgrounding are refused as they are everywhere else", () => {
    const COMPOSED = {
      "a chained delete": "graphify query \"q\" && rm -rf /tmp/x",
      "a chained rebuild": "graphify query \"q\"; graphify update .",
      "a pipe into a shell": "graphify query \"q\" | sh",
      "output redirected over a system file": "graphify query \"q\" > /etc/passwd",
      "output appended anywhere": "graphify explain \"X\" >> ~/.zshrc",
      "a newline is a separator": "graphify query \"q\"\nrm -rf /tmp/x",
      "backgrounded, so it outlives the participant": "graphify query \"q\" &",
      "command substitution inside the question": "graphify query \"$(whoami)\"",
      "a backtick inside the question": "graphify query \"`whoami`\"",
    };
    for (const [why, command] of Object.entries(COMPOSED)) {
      assert.equal(pure(command).kind, "shell.run", `${why}: ${JSON.stringify(command)}`);
    }
    // Two graph reads are a graph read, and a graph read next to an ordinary
    // read is still a read — the `file.read` set-size rule, unchanged.
    assert.equal(pure("graphify query \"q\" && graphify explain \"X\"").kind, "file.read");
    assert.equal(pure("graphify query \"q\" && ls").kind, "file.read");
    assert.equal(pure("graphify query \"q\" && npm test").kind, "shell.run",
      "mixed kinds stay unknown rather than collapsing to the friendlier one");
  });
});
