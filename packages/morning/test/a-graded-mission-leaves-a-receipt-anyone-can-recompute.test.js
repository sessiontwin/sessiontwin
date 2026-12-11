/**
 * A GRADED MISSION LEAVES A RECEIPT ANYONE HOLDING THE LEDGER CAN RECOMPUTE.
 *
 * Teams review work through PRs, and until lib/receipt.js the work and the
 * PASS stayed in one checkout on one Mac. After a mission is graded,
 * `runMission` now writes `.stwin/receipt.json` and `.stwin/receipt.md` beside
 * the ledger: the bar, the honest label, the ledger head hash, the base and
 * head commits, human interventions, timestamps and the stwin version.
 *
 * What this file holds the receipt to:
 *   R1  a real graded run (stwin's real supervisor and verifier, the bundled
 *       scripted participant) leaves both files, and every field is the
 *       ledger's or git's own value, read back independently here.
 *   R2  it is a fold of the ledger: recomputed from the file, it is equal.
 *   R3  a ledger changed after the fact does not recompute.
 *   R4  it never calls itself tamper-proof and never calls its verifier
 *       independent — though the ledger it folds says "independent-verifier".
 *   R5  the label: participant-executed unless every graded command was
 *       morning's own read-only typed verifier.
 *   R6  human interventions count a person answering, not the Twin or a
 *       default.
 *   R7  an ungraded mission gets no receipt; a FAIL is labelled FAIL.
 *   R8  `morning receipt <mission>` prints it, checks it, and finds an
 *       archived one. The five observed fields recompute by construction, so
 *       the head commit is held to git and the written time to the verdict,
 *       and a Mission Control id it was found by is labelled unconfirmed.
 *
 * RED WITHOUT THE CHANGE: lib/receipt.js does not exist on the base branch
 * (claude/build-2026-10-07-integrate), so this file fails at import; with
 * lib/receipt.js present but the run.js hook removed, R1-R4 and R8 fail
 * ("runMission wrote no receipt").
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashEvent } from "stwin";

import {
  buildReceipt, checkReceipt, readLedger, parseLedger, writeReceipt, receiptMarkdown, RECEIPT_SCHEMA,
} from "../lib/receipt.js";
import { runMission } from "../lib/run.js";
import { hermeticGit } from "./helpers/hermetic-git.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");
const FIXTURE = join(HERE, "..", "demo", "fixture");
const STWIN_VERSION = createRequire(import.meta.url)("stwin/package.json").version;

const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}

/** The demo fixture as a committed repository: a broken divide() its own tests catch. */
function fixtureRepo() {
  const repo = scratch("morning-receipt-repo-");
  cpSync(FIXTURE, repo, { recursive: true });
  git(repo, "init", "-q", ".");
  // Their repository has a committer identity of its own, as `morning demo`'s
  // scratch repo does (lib/paths.js demoRepo). The scripted participant
  // commits with whatever identity the repo resolves; without this the
  // commit leaned on the machine's — a global gitconfig, or one git derives
  // from the hostname — and the run FAILED on a CI runner that has neither.
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@t");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "broken divide()");
  return { repo, base: git(repo, "rev-parse", "HEAD") };
}

/** A hash-chained ledger built the way stwin's Log.append builds one. */
function chain(cores) {
  let prev = "0".repeat(64);
  return cores.map((core, i) => {
    const full = { seq: i + 1, ts: new Date(Date.UTC(2026, 9, 7, 12, 0, i)).toISOString(), actor: "runtime", ...core };
    const hash = hashEvent(prev, full);
    const ev = { ...full, prev, hash };
    prev = hash;
    return ev;
  });
}
const TYPED_RUN = "node /opt/morning/lib/typed-verifier.js '{\"verifier\":\"grep-q\",\"path\":\"README.md\",\"pattern\":\"ok\"}'";
function created(contract, extra = {}) {
  return { type: "MissionCreated", payload: { id: "mi_SYNTH01", goal: "synthetic", contract, baseRev: "a".repeat(40), ...extra } };
}
const verdict = (word, extra = {}) => ({
  type: "VerificationVerdict",
  payload: { verdict: word, results: [{ id: "done-when", status: word, judged: "deterministic", detail: "x", output: "secret-ish output" }], verifier: "independent-verifier", checkout: "clean worktree @ HEAD", ...extra },
});
const completedTail = [
  { type: "MissionPhaseChanged", payload: { from: "VERIFYING", to: "COMPLETED" } },
  { type: "MissionCompleted", payload: { verdict: "PASS" } },
];

let HOME;
let run;          // { repo, base, out, head }
const prevHome = process.env.HOME;
let restoreGit = () => {};

before(async () => {
  // The machine's git identity and global config are not this test's
  // subject, and the participant's commit would read them. Measured
  // (2026-10-21, with HOME moved below): no identity, so the run FAILED on
  // `Author identity unknown`, with no product cause. hermetic-git.mjs says
  // what else it closes, and which part of that was not measured here.
  restoreGit = hermeticGit();
  HOME = scratch("morning-receipt-home-");
  process.env.HOME = HOME;
  const { repo, base } = fixtureRepo();
  const out = await runMission({ repo, goal: "fix divide() so zero division raises ValueError", demo: true, cloud: false });
  run = { repo, base, out, head: git(repo, "rev-parse", "HEAD") };
});
after(() => {
  process.env.HOME = prevHome;
  restoreGit();
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});

function storedReceipt() {
  const p = join(run.repo, ".stwin", "receipt.json");
  assert.ok(existsSync(p), `runMission wrote no receipt beside the ledger (${p}); run result: ${JSON.stringify({ ok: run.out.ok, phase: run.out.phase })}`);
  return JSON.parse(readFileSync(p, "utf8"));
}
function ledgerLines(repo) {
  return readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

describe("R1 a real graded run leaves a receipt beside its ledger", () => {
  it("the run itself was graded PASS and completed (HARNESS: otherwise nothing below is about a PASS)", () => {
    assert.equal(run.out.ok, true, `the demo run did not complete: ${run.out.phase} ${run.out.error || ""}`);
    assert.notEqual(run.head, run.base, "HARNESS: the participant committed nothing");
  });

  it("writes receipt.json and receipt.md in .stwin, and runMission returns where", () => {
    const r = storedReceipt();
    assert.ok(existsSync(join(run.repo, ".stwin", "receipt.md")));
    assert.equal(r.schema, RECEIPT_SCHEMA);
    assert.equal(run.out.receipt?.path, join(run.repo, ".stwin", "receipt.json"));
    assert.equal(run.out.receipt?.label, "PASS (participant-executed)");
  });

  it("every field is the ledger's or git's own value", () => {
    const r = storedReceipt();
    const events = ledgerLines(run.repo);
    const last = events[events.length - 1];
    const created = events.find((e) => e.type === "MissionCreated");
    const verdicts = events.filter((e) => e.type === "VerificationVerdict");
    assert.equal(r.mission.local_id, created.payload.id);
    assert.equal(r.mission.goal, "fix divide() so zero division raises ValueError");
    assert.equal(r.mission.cloud_id, null, "a run that reported to no Mission Control has no cloud id");
    assert.equal(r.bar.done_when, created.payload.contract.outcomes[0].run);
    assert.equal(r.verdict.word, "PASS");
    assert.equal(r.verdict.label, "PASS (participant-executed)", "the unittest bar runs the repository's code");
    assert.equal(r.verdict.participant_executed, true);
    assert.equal(r.verdict.mission_status, "completed");
    assert.equal(r.ledger.events, events.length);
    assert.equal(r.ledger.head_seq, last.seq);
    assert.equal(r.ledger.head_hash, last.hash);
    assert.equal(r.ledger.verdict_hash, verdicts[verdicts.length - 1].hash);
    assert.equal(r.ledger.chain_recomputes, true);
    assert.equal(r.commits.base, run.base, "base is the commit the mission started from");
    assert.equal(r.commits.head, run.head, "head is the commit git holds after the run");
    assert.match(r.commits.head_source, /ledger does not record/, "the receipt says where its head commit came from");
    assert.equal(r.human_interventions.count, 0);
    assert.equal(r.timestamps.mission_created, created.ts);
    assert.equal(r.timestamps.verdict, verdicts[verdicts.length - 1].ts);
    assert.equal(r.stwin.version, STWIN_VERSION);
    assert.equal(r.verdict.results.every((x) => !("output" in x) && !("detail" in x)), true, "command output stays on the Mac");
  });

  it("the markdown names the bar, the label, both commits and the ledger head", () => {
    const md = readFileSync(join(run.repo, ".stwin", "receipt.md"), "utf8");
    const r = storedReceipt();
    assert.equal(md, receiptMarkdown(r), "the markdown is the JSON rendered, nothing more");
    for (const needle of ["PASS (participant-executed)", r.bar.done_when, run.base, run.head, r.ledger.head_hash, STWIN_VERSION]) {
      assert.ok(md.includes(needle), `receipt.md does not carry ${needle}:\n${md}`);
    }
  });
});

describe("R2 the receipt is a fold of the ledger", () => {
  it("recomputed from the ledger file with its own observed inputs, it is equal", () => {
    const r = storedReceipt();
    const again = buildReceipt(readLedger(join(run.repo, ".stwin")), r.observed);
    assert.deepEqual(again, r);
    assert.deepEqual(checkReceipt(r, readLedger(join(run.repo, ".stwin"))), { ok: true, differences: [], chain_recomputes: true });
  });

  it("only five inputs come from outside the ledger, and they are kept apart", () => {
    const r = storedReceipt();
    // The fifth (M8, fifth round): the git configuration the launch withheld
    // from the agent, by name — morning's environment at launch, not the ledger.
    assert.deepEqual(Object.keys(r.observed).sort(),
      ["agent_git_config_withheld", "cloud_mission_id", "head_commit", "stwin_version", "written_at"]);
    assert.ok(Array.isArray(r.observed.agent_git_config_withheld),
      `the run that launched the agent recorded no withheld git config list: ${JSON.stringify(r.observed.agent_git_config_withheld)}`);
  });
});

describe("R3 a ledger changed after the fact does not recompute", () => {
  it("one edited payload: the fields differ and the hash chain no longer recomputes", () => {
    const r = storedReceipt();
    const text = readFileSync(join(run.repo, ".stwin", "events.jsonl"), "utf8");
    const edited = text.replace("fix divide() so zero division raises ValueError", "something else entirely");
    assert.notEqual(edited, text, "HARNESS: the goal was not in the ledger to edit");
    const c = checkReceipt(r, parseLedger(edited));
    assert.equal(c.ok, false);
    assert.equal(c.chain_recomputes, false);
    assert.ok(c.differences.includes("mission.goal"), JSON.stringify(c.differences));
    assert.ok(c.differences.includes("ledger.chain_recomputes"), JSON.stringify(c.differences));
  });

  it("an edited receipt does not recompute either", () => {
    const r = storedReceipt();
    const c = checkReceipt({ ...r, human_interventions: { ...r.human_interventions, count: 3 } }, readLedger(join(run.repo, ".stwin")));
    assert.equal(c.ok, false);
    assert.deepEqual(c.differences, ["human_interventions.count"]);
  });
});

describe("R4 never tamper-proof, never independent", () => {
  it("the ledger says independent; the receipt does not repeat it", () => {
    const ledger = readFileSync(join(run.repo, ".stwin", "events.jsonl"), "utf8");
    assert.match(ledger, /independent/i, "HARNESS: the ledger no longer names its verifier independent, so this test proves nothing");
    const json = readFileSync(join(run.repo, ".stwin", "receipt.json"), "utf8");
    const md = readFileSync(join(run.repo, ".stwin", "receipt.md"), "utf8");
    for (const [name, text] of [["receipt.json", json], ["receipt.md", md]]) {
      assert.doesNotMatch(text, /tamper/i, `${name} must never claim to be tamper-proof`);
      assert.doesNotMatch(text, /independen/i, `${name} must never call its verifier independent`);
    }
    assert.match(md, /not a signature/, "and it says what it is not");
  });
});

describe("R5 the label", () => {
  it("a bar that is only morning's typed grep-q reads a bare PASS", () => {
    const r = buildReceipt({ events: chain([
      created({ outcomes: [{ id: "done-when", run: TYPED_RUN, typed: { verifier: "grep-q", path: "README.md", pattern: "ok" } }], invariants: [{ id: "protected-paths", assert: "no_changes_under", paths: ["node_modules/"] }] }),
      verdict("PASS"), ...completedTail,
    ]) });
    assert.equal(r.verdict.label, "PASS");
    assert.equal(r.verdict.participant_executed, false);
    assert.equal(r.bar.typed_verifier, "grep-q");
    assert.match(r.verdict.label_reasons[0], /typed verifier/);
  });

  it("the same typed bar beside the repository's own test command is participant-executed", () => {
    const r = buildReceipt({ events: chain([
      created({ outcomes: [{ id: "done-when", run: TYPED_RUN, typed: { verifier: "grep-q", path: "README.md", pattern: "ok" } }, { id: "repo-tests", run: "npm test" }] }),
      verdict("PASS"), ...completedTail,
    ]) });
    assert.equal(r.verdict.label, "PASS (participant-executed)");
    assert.ok(r.verdict.label_reasons.some((x) => x.includes("repo-tests")));
  });

  it("a repo-tests bar carries its pass_label through", () => {
    const r = buildReceipt({ events: chain([
      created({ outcomes: [{ id: "done-when", run: "npm test", typed: { verifier: "repo-tests" }, pass_label: "PASS (participant-executed)" }] }),
      verdict("PASS"), ...completedTail,
    ]) });
    assert.equal(r.verdict.label, "PASS (participant-executed)");
    assert.equal(r.bar.typed_verifier, "repo-tests");
  });

  it("a typed bar whose verifier ran an install step in the checkout is participant-executed", () => {
    const r = buildReceipt({ events: chain([
      created({ outcomes: [{ id: "done-when", run: TYPED_RUN, typed: { verifier: "grep-q", path: "README.md", pattern: "ok" } }] }),
      verdict("PASS", { setup: { run: "npm ci", ok: true } }), ...completedTail,
    ]) });
    assert.equal(r.verdict.label, "PASS (participant-executed)");
  });

  it("a typed name on a command that is not morning's verifier program is not believed", () => {
    const r = buildReceipt({ events: chain([
      created({ outcomes: [{ id: "done-when", run: "./grade.sh", typed: { verifier: "grep-q" } }] }),
      verdict("PASS"), ...completedTail,
    ]) });
    assert.equal(r.verdict.label, "PASS (participant-executed)");
  });
});

describe("R6 human interventions count a person answering", () => {
  it("two human answers, one default, one Twin: 2", () => {
    const r = buildReceipt({ events: chain([
      created({ outcomes: [{ id: "done-when", run: "npm test" }] }),
      { type: "DecisionResolved", payload: { id: "d1", choice: "approve", author: "human" } },
      { type: "DecisionResolved", payload: { id: "d2", choice: "approve", author: "default" } },
      { type: "DecisionResolved", payload: { id: "d3", choice: "deny", author: "twin" } },
      { type: "DecisionResolved", payload: { id: "d4", choice: "deny", author: "human" } },
      verdict("PASS"), ...completedTail,
    ]) });
    assert.equal(r.human_interventions.count, 2);
    assert.equal(r.human_interventions.settled_by_default, 1);
    assert.equal(r.human_interventions.settled_by_twin, 1);
  });
});

describe("R7 no verdict, no receipt; a FAIL is a FAIL", () => {
  it("a mission no verifier graded gets no receipt, and nothing is written", () => {
    assert.equal(buildReceipt({ events: chain([created({ outcomes: [{ id: "t", run: "npm test" }] })]) }), null);
    const repo = scratch("morning-receipt-ungraded-");
    mkdirSync(join(repo, ".stwin"));
    writeFileSync(join(repo, ".stwin", "events.jsonl"), chain([created({ outcomes: [{ id: "t", run: "npm test" }] })]).map((e) => JSON.stringify(e)).join("\n") + "\n");
    const w = writeReceipt(repo, { headCommit: null });
    assert.equal(w.ok, false);
    assert.equal(w.skipped, true);
    assert.equal(existsSync(join(repo, ".stwin", "receipt.json")), false);
    assert.equal(existsSync(join(repo, ".stwin", "receipt.md")), false);
  });

  it("a FAIL verdict reads FAIL and the mission failed", () => {
    const r = buildReceipt({ events: chain([created({ outcomes: [{ id: "done-when", run: "npm test" }] }), verdict("FAIL")]) });
    assert.equal(r.verdict.label, "FAIL");
    assert.equal(r.verdict.participant_executed, null);
    assert.equal(r.verdict.mission_status, "failed");
  });

  it("a PASS the runtime did not complete says so beside the label", () => {
    const r = buildReceipt({ events: chain([created({ outcomes: [{ id: "done-when", run: "npm test" }] }), verdict("PASS")]) });
    assert.equal(r.verdict.word, "PASS");
    assert.equal(r.verdict.mission_status, "inconclusive");
    assert.match(receiptMarkdown(r), /\*\*mission:\*\* inconclusive/);
  });
});

describe("R8 `morning receipt <mission>`", () => {
  const cli = (args, repo = run.repo) => spawnSync(process.execPath, [MORNING_BIN, "receipt", ...args, "--repo", repo], {
    encoding: "utf8",
    env: { ...process.env, HOME, MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1" },
  });

  it("prints the receipt's markdown, by local id or a unique prefix", () => {
    const r = storedReceipt();
    for (const id of [r.mission.local_id, r.mission.local_id.slice(0, 7)]) {
      const out = cli([id]);
      assert.equal(out.status, 0, out.stderr);
      assert.equal(out.stdout.trim(), receiptMarkdown(r).trim());
    }
  });

  it("--json prints the receipt itself", () => {
    const out = cli([storedReceipt().mission.local_id, "--json"]);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(JSON.parse(out.stdout), storedReceipt());
  });

  it("--check recomputes it from the ledger", () => {
    const out = cli([storedReceipt().mission.local_id, "--check"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /recomputes from its ledger/);
  });

  it("an unknown mission is refused by name", () => {
    const out = cli(["mi_NOSUCHMISSION"]);
    assert.notEqual(out.status, 0);
    assert.match(out.stderr + out.stdout, /no receipt for mi_NOSUCHMISSION/);
  });

  it("a forged receipt.json is not printed as a verdict — plain print checks it against the ledger as --check does", () => {
    const copy = scratch("morning-receipt-forged-");
    cpSync(run.repo, copy, { recursive: true });
    const p = join(copy, ".stwin", "receipt.json");
    const r = JSON.parse(readFileSync(p, "utf8"));
    const id = r.mission.local_id;
    // A bare PASS where the ledger says participant-executed, and a goal that never was.
    writeFileSync(p, JSON.stringify({ ...r, verdict: { ...r.verdict, label: "PASS", participant_executed: false }, mission: { ...r.mission, goal: "ship everything" } }, null, 2));
    for (const args of [[id], [id, "--json"]]) {
      const out = cli(args, copy);
      assert.notEqual(out.status, 0, `a forged receipt printed with ${JSON.stringify(args)}: ${out.stdout}`);
      assert.equal(out.stdout, "", "nothing of the forged receipt reaches stdout");
      assert.match(out.stderr, /UNVERIFIED/);
      assert.match(out.stderr, /verdict\.label/);
    }
    // A receipt with no ledger beside it cannot be recomputed: UNVERIFIED too.
    rmSync(join(copy, ".stwin", "events.jsonl"));
    writeFileSync(p, JSON.stringify(r, null, 2));
    const out = cli([id], copy);
    assert.notEqual(out.status, 0, "a receipt with no ledger was printed");
    assert.match(out.stderr, /UNVERIFIED[\s\S]*no ledger beside this receipt/);
  });

  it("the observed fields do not recompute by construction: a forged head commit or written time is UNVERIFIED, a forged Mission Control id is labelled unconfirmed", () => {
    const r = storedReceipt();
    const id = r.mission.local_id;
    // The true receipt: --check names what it held the head commit to.
    let out = cli([id, "--check"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /head commit [0-9a-f]{12} is in this repository and descends from the base commit the ledger records/);
    assert.match(out.stderr, /not checked, the receipt file's own statement: .*stwin version/);
    assert.match(receiptMarkdown(r), /Not in the ledger, so a recompute cannot check them/);

    const forge = (edit) => {
      const copy = scratch("morning-receipt-observed-");
      cpSync(run.repo, copy, { recursive: true });
      const p = join(copy, ".stwin", "receipt.json");
      const forged = edit(JSON.parse(readFileSync(p, "utf8")), copy);
      writeFileSync(p, JSON.stringify(forged, null, 2));
      return { copy, forged };
    };
    const withHead = (x, head) => ({ ...x, commits: { ...x.commits, head }, observed: { ...x.observed, head_commit: head } });
    const cases = [
      ["a head commit this repository never had", (x) => withHead(x, "f".repeat(40)), /observed\.head_commit \(no such commit in this repository\)/],
      ["a real commit that does not descend from the base", (x, copy) => {
        const tree = git(copy, "rev-parse", `${run.base}^{tree}`);
        return withHead(x, git(copy, "commit-tree", tree, "-m", "orphan"));
      }, /observed\.head_commit \(does not descend from the base commit/],
      ["a written time before the verdict", (x) => ({ ...x, timestamps: { ...x.timestamps, receipt_written: "2000-01-01T00:00:00.000Z" }, observed: { ...x.observed, written_at: "2000-01-01T00:00:00.000Z" } }), /observed\.written_at \(before the verdict/],
    ];
    for (const [what, edit, why] of cases) {
      const { copy } = forge(edit);
      // HARNESS: the forged receipt still recomputes from its ledger — checkReceipt alone passes it.
      assert.equal(checkReceipt(JSON.parse(readFileSync(join(copy, ".stwin", "receipt.json"), "utf8")), readLedger(join(copy, ".stwin"))).ok, true, what);
      for (const args of [[id], [id, "--json"], [id, "--check"]]) {
        out = cli(args, copy);
        assert.notEqual(out.status, 0, `${what} printed with ${JSON.stringify(args)}: ${out.stdout}`);
        assert.equal(out.stdout, "", `${what}: nothing of it reaches stdout`);
        assert.match(out.stderr, /UNVERIFIED/);
        assert.match(out.stderr, why);
      }
    }

    // A Mission Control id has no witness on this machine: found by it, printed, and said to be unconfirmed.
    const { copy } = forge((x) => ({ ...x, mission: { ...x.mission, cloud_id: "forged-cloud-0001" }, observed: { ...x.observed, cloud_mission_id: "forged-cloud-0001" } }));
    out = cli(["forged-cloud-0001"], copy);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stderr, /found by its Mission Control id forged-cloud-0001, which this receipt file states and the ledger does not record — nothing on this machine confirms it/);
    assert.match(out.stderr, /not checked, the receipt file's own statement: Mission Control id forged-cloud-0001/);
  });

  it("a graded mission with no receipt FILE is recomputed from its ledger by local id; an edited one is refused", () => {
    const copy = scratch("morning-receipt-ledger-only-");
    cpSync(run.repo, copy, { recursive: true });
    const id = storedReceipt().mission.local_id;
    rmSync(join(copy, ".stwin", "receipt.json"));
    rmSync(join(copy, ".stwin", "receipt.md"));
    let out = cli([id.slice(0, 8)], copy);
    assert.equal(out.status, 0, out.stderr + out.stdout);
    assert.match(out.stderr, /no receipt file was written/);
    const expected = buildReceipt(readLedger(join(copy, ".stwin")), {});
    assert.equal(out.stdout.trim(), receiptMarkdown(expected).trim());
    assert.equal(expected.verdict.label, storedReceipt().verdict.label, "the recomputed label is the written receipt's label");
    assert.equal(expected.observed.cloud_mission_id, null);
    assert.equal(expected.commits.head, null, "today's HEAD is not read in as the graded commit");
    out = cli([id, "--check"], copy);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /recomputes from its ledger/);
    const ledger = join(copy, ".stwin", "events.jsonl");
    writeFileSync(ledger, readFileSync(ledger, "utf8").replace("fix divide() so zero division", "fix nothing so zero division"));
    out = cli([id], copy);
    assert.notEqual(out.status, 0, "a ledger whose chain does not recompute was printed as a receipt");
    assert.match(out.stderr, /UNVERIFIED[\s\S]*hash chain does not recompute/);
  });

  it("an archived ledger's receipt is found, and --check fails once its ledger is edited", () => {
    // A copy of the run, archived where archiveTerminalLedger puts it.
    const copy = scratch("morning-receipt-archived-");
    cpSync(run.repo, copy, { recursive: true });
    const id = storedReceipt().mission.local_id;
    const archive = join(copy, ".git", "morning", "archives", `completed-${id}-20261007T120000Z`);
    mkdirSync(dirname(archive), { recursive: true });
    renameSync(join(copy, ".stwin"), archive);
    let out = cli([id, "--check"], copy);
    assert.equal(out.status, 0, out.stderr + out.stdout);
    const ledger = join(archive, "events.jsonl");
    writeFileSync(ledger, readFileSync(ledger, "utf8").replace("fix divide() so zero division", "fix nothing so zero division"));
    out = cli([id, "--check"], copy);
    assert.notEqual(out.status, 0, "an edited ledger must not pass the check");
    assert.match(out.stderr, /does NOT recompute/);
    assert.match(out.stderr, /hash chain does not recompute/);
  });
});
