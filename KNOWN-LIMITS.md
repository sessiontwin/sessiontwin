# Known limits

**Read this before you trust a PASS from the office.**

The README describes the check at a mission's end as a feature with limits:
it is built so that *an employee cannot mark its own work done.* A mission ends
in a verdict that a separate verifier wrote by running the check the mission
names. This page lists the known ways that sentence is weaker than it sounds,
so that nobody has to find them for us.

**Who this is for:** anyone deciding whether to connect the worker to a
repository they care about. **After reading it** you know which verdicts to
read as "the employee's own code said yes", and which runtime gaps let an
employee act outside governance.

**How it was checked.** Each limit below was re-checked on 2026-10-29 against
the runtime the worker ships: `morning`'s `vendor/stwin-0.1.0.tgz`, built from
the stwin source at commit `88e20fd`. The *how re-checked* line names the test
or command. A limit that was not re-checked says **UNVERIFIED**; it is listed,
not dropped. Nothing on this page has been fixed by writing it down.

**Re-vendored 2026-11-01.** After the round-5 lanes landed, `morning`
re-vendored stwin from this repository's `packages/stwin` with its own script,
and `vendor:check` passed. From that re-vendor on, the runtime the worker ships
carries the round 3, 4 and 5 changes in section 1 and the hook changes in
section 4. A worker installed before it still has the older runtime and every
hole that runtime had. What closed is listed under *Closed (2026-11-01)*; what a
verifier reproduced open is under *Still OPEN*, near the end.

**Landed 2026-11-06.** Branch `claude/sleepy-babbage-nhu20y-MORNING7` carries
round 6 (STWIN6), the morning re-vendor of it (MORNING6) and round 7, and it
was fast-forwarded onto the main line on 2026-11-06. `morning`'s
`vendor:check` passed at its head, `17ecc01d`. From that commit on, the runtime
the worker ships carries rounds 6 and 7 as well. What they closed is under
*Closed (2026-11-06)*. What the round-7 verifier still reproduced is under
*Still OPEN*. What grades INCONCLUSIVE on purpose is under *INCONCLUSIVE by
design*.

**Closed 2026-12-18.** Branch `claude/close-known-limits` closes V7-N2 and
F3's incomplete list in stwin `src/exam.js`, re-vendors the plugin and
`morning`, and adds a guard for each case this page used to call open but
that the head of `main` already refused: sections 2 and 3, and V7-N1. Every
item is under *Closed (2026-12-18)*, with the test that goes red if it comes
back.

## 1. The verifier runs code the employee wrote

When the check is your test suite, the suite is partly the employee's code,
and the verifier runs it with the verifier's authority, not the employee's.
The office therefore labels a PASS checked on your machine *worker-attested*.
Read it as "PASS (participant-executed)": the employee's own tests said yes,
under the guards below. The stronger the check is against code the employee
cannot write, the less this applies.

**What changed in the stwin source on 2026-10-31 (branch `claude/sleepy-babbage-nhu20y-HOLES3`; in the runtime the worker ships since the 2026-11-01 re-vendor).**
A command check now grades PASS only when it is safe by construction, in stwin
`src/exam.js`. Anything this cannot establish grades INCONCLUSIVE with the
reason named, never PASS. It has three parts:

- `allowlisted`: the check is a plain argv, with no shell, from a fixed list
  of test runners (`npm test`, `node --test`, `npx jest`, `npx vitest run`,
  `pytest`, `go test ./...`, `cargo test`). Every option must be on that
  runner's own list. `npm test` counts only when the base commit's test script
  is itself such a runner.
- `lockToBase`: before anything is installed or run, the clean checkout gets
  back the base commit's test files and the runner configuration the check
  reads. A configuration file the base did not have is removed.
- `obligationsMet`: every test the base commit declares must be reported as
  executed and passing, file by file, in a machine report that the verifier
  collects itself. Tests the employee added count for nothing.

- **How re-checked on 2026-10-31:** stwin
  `test/attack/a-pass-is-accepted-only-by-construction.test.js` grades 24
  forged-PASS attempts end to end on Linux, as a non-root user. At `7004ab02`,
  19 of them graded PASS on a deliverable that was still wrong, and 5 were
  already refused. On this branch, none of the 24 grades PASS. Honest `node --test`, `npm test` and `pytest`
  projects still grade PASS. macOS: NOT_MEASURED.
- **What it costs:** a check outside the list no longer grades PASS (for
  example `sh -c '…'` and `python -m pytest`). jest, vitest, go
  and cargo pass the list, but they still grade INCONCLUSIVE, because no
  report reader exists for them yet. A mission that edits a test the base
  already had is graded against the base version of that test.

**Round 4, 2026-10-31 (branch `claude/sleepy-babbage-nhu20y-HOLES4`; in the runtime the worker ships since the 2026-11-01 re-vendor).**
An independent check of the branch above found four gaps. Each is closed in
stwin `src/exam.js`, and anything the verifier cannot establish still grades
INCONCLUSIVE, never PASS.

- **Configuration.** Every configuration file that pytest, npm, node, jest,
  vitest, go and cargo read is put back from the base commit, and one the base
  did not have is removed. The list now includes `pytest.toml`, `.pytest.toml`
  and `.pytest.ini`, which pytest reads before `pytest.ini`. The verifier also
  names the ini pytest reads and keeps pytest inside the checkout, so an ini or
  a `conftest.py` above the checkout is not read.
- **Two more forms can PASS.** A script that existed at the base commit, run
  as `node <path>`, `python3 <path>`, `bash <path>` or `sh <path>` with no
  option, is restored from the base and then run. A script the base did not
  have grades INCONCLUSIVE. `test -f`, `-d`, `-e` or `-s` on a plain relative
  path, and `grep -q <word> <path>` with a plain word, are answered by the
  verifier itself, and no process runs. A path that goes through a link out of
  the checkout grades INCONCLUSIVE.
- **Counted, not named.** The runner's report is counted file by file against
  the number of tests each base file declares. A test name written as a
  template literal is no gap. A test that the base file itself skips is
  accepted, and the verdict names it. A run where every base test was skipped
  grades INCONCLUSIVE.
- **How re-checked on 2026-11-01:** stwin
  `test/attack/a-pass-by-construction-has-no-config-script-or-skip-gap.test.js`
  runs 17 cases end to end on Linux, as a non-root user. Four are forged-PASS
  attempts that graded PASS at `7004ab02`: three new pytest configuration files
  and a deliverable that exits at import under a test named by a template
  literal. Three of the four also graded PASS on the round-3 branch. None
  grades PASS on this branch, and each guard was reverted alone to watch its
  named test fail. The full stwin suite ran 4137 tests with 0 failing and the
  same 25 skips as `7004ab02`. macOS: NOT_MEASURED.
- **Named limitations.** jest, vitest, go and cargo still grade INCONCLUSIVE,
  because no report reader exists for them yet. A base script that runs
  another file, such as `check.sh` running `check.py`, runs that other file as
  the employee left it. Only the script the check names is restored.
  `python3 -m unittest`, which `stwin init` writes for a unittest project,
  grades INCONCLUSIVE: `-m` puts the checkout first on the module path. Write
  `pytest` instead. A file check on an absolute path, or on a path outside the
  repository, grades INCONCLUSIVE. Without a recorded base commit, only a file
  check can PASS.

**Round 5, 2026-11-01 (branch `claude/sleepy-babbage-nhu20y-HOLES5`; in the runtime the worker ships since the 2026-11-01 re-vendor).**
The round-4 verifier reproduced three more forged PASSes. Each is closed in
stwin `src/exam.js` and listed under *Closed (2026-11-01)* below with its test:
an added `.gitattributes` (or a never-committed attributes file or
`core.autocrlf`) that changed the bytes of a restored base file (A3); an added
module with a standard-library name imported in place of the standard library
(A1); and a re-pointed package.json field that chose which file a base test
loaded (A5c). The round-5 verifier then reproduced four more of the same kind,
on this branch and on `7004ab02` (N1, N2, P1, P3). Round 6 closed each case;
they are under *Closed (2026-11-06)*.

**Round 6, 2026-11-01 (branch `claude/sleepy-babbage-nhu20y-STWIN6`; landed 2026-11-06 with MORNING7, in the runtime the worker ships since then).**
Four changes in stwin `src/exam.js` and `hooks/lib.mjs`, each red on
`7004ab02` and green on that branch, Linux, non-root. The round-6 and round-7
verifiers graded the branches that carry them; what they reproduced open is
under *Still OPEN*. (G1) A machine-owned grader — an absolute node and an
absolute script, both outside every tree the mission can write, then literal
data — grades by its exit: this is how the office's typed bars
(`path-exists`, `grep-q`, `department`) run. (R1) jest and vitest are read from
a JSON report the verifier names, directly or as the whole of the base's
`scripts.test`. (S1) A file the employee adds that changes which file a base
test loads (N1, N2, P3 below) grades INCONCLUSIVE, and (P1) so does an added
python module named like one the isolated interpreter already imports. The
hooks now refuse a hard-linked target from an unanchored session, a target
through `/proc` or `/dev/fd`, and a target under a mount point inside the
mission. Still INCONCLUSIVE after round 6: mocha, ava, go, cargo, and
`cross-env`/`NODE_OPTIONS` in a base `scripts.test`. The full list of what it
does not close is on the runtime's own page (its round-6 section).

**Round 6, morning (MORNING6), 2026-11-05 (branch `claude/sleepy-babbage-nhu20y-MORNING6`; round 6 re-vendored into morning; landed 2026-11-06 with MORNING7).**
Three more changes in stwin, each guarded on Linux as a non-root user. (U1)
`python3 -m unittest discover [-s <dir>] [-t .] [-q|-v]`, which `stwin init`
writes for a unittest project and the office's demo uses, is now a read
runner: the verifier runs its own runner in isolation (`python3 -I`, the
top-level directory appended after the standard library) and counts every
base obligation from a report it names, as for pytest. Guard: stwin
`test/attack/a-unittest-suite-is-read-not-trusted.test.js`. (H1) A file
predicate and a machine-owned grader read the employee's committed tree, not
the base test files the lock put back: an office bar asking for a test in an
existing test file was graded FAIL on correct work. (H2) When the lock put
files back and the base's tests pass, the same check also runs on the
employee's own tree; a failure there is FAIL. It can only turn a PASS into a
FAIL. Without it, a new red test the employee added to an existing test file
was hidden by the green base tests. Guard for both: stwin
`test/attack/the-deliverable-is-heads-and-heads-tests-may-not-fail.test.js`.
With these, and with morning's stand-in jest and vitest writing the report the
real runners write, the morning suite on that branch is 2958 tests, 0 failing,
the same 27 skips as `7004ab02`. The morning demo and every end-to-end graded
run PASS again. What changed in morning's tests, and why, is in that branch's
commit messages: route tests keep every "not PASS" and every guard FAIL, and
an honest fix under a runner the verifier cannot read (mocha, ava, playwright,
`cross-env`, a variable before the program, `--import`, `--require`,
`--config`) now expects INCONCLUSIVE, never PASS.

**That last point is a decision, not a regression.** Since round 4 the maintainers
have accepted it: a check run by a runner or in a form the verifier cannot read
— mocha, ava, playwright, `cross-env`, a leading `VAR=`, `--import`,
`--require`/`-r`, `--config`/`-c`, quoted words — grades INCONCLUSIVE for an
honest mission too. INCONCLUSIVE means "not measured by construction", never
"the work is wrong"; a person reads the work.

**Round 7, morning (MORNING7), 2026-11-06 (branch `claude/sleepy-babbage-nhu20y-MORNING7`; re-vendored into morning; landed 2026-11-06).**
Three closures of what the round-6 verifier reproduced on MORNING6, each with
an attack test red on MORNING6 (`6ab29a76`) and green on the branch, Linux,
non-root. Guard for all three: stwin
`test/attack/a-pass-by-construction-round-7.test.js`. The round-7 verifier
measured the F2 and F3 forms graded PASS on `7004ab02` too. F1's SIGKILL case
was already INCONCLUSIVE on `7004ab02`: F1 gives back what MORNING6 lost.
(F1, H2) The employee's own version of a base test file, run at HEAD, must end
PASS for the base's PASS to stand. On MORNING6 a red test plus
`process.kill(process.ppid, "SIGKILL")` at import, or a timer that outlives the
check's `timeout_ms`, graded PASS; now INCONCLUSIVE (FAIL stays FAIL).
(F2, skip forge) A base test the runner reports skipped repays its obligation
only when the base file's own bytes declare it skipped unconditionally:
`test.skip`/`it.skip`/`.todo`, `xit`/`xtest`, node's `{ skip: true }` or
`{ skip: "why" }` written literally, `@unittest.skip(…)`, `@pytest.mark.skip`.
"Unconditionally" is read from the declaration itself, not from the code
around it: a literal skip inside an `if` that reads product state, or under a
class-body `if`, graded PASS here until V7-N2 closed it (*Closed (2026-12-18)*). On MORNING6 product code that turned a red base test into a skip (a
`globalThis.test` wrapper under jest or vitest, `raise unittest.SkipTest`,
`pytest.skip()`) graded PASS with the false sentence "skipped by the base's own
declaration"; now INCONCLUSIVE naming the test, and the sentence is said only of
a skip read as declared. By decision these are now INCONCLUSIVE for honest work too,
because the verifier does not evaluate them: a conditional skip (`skipIf`,
`skipUnless`, `mark.skipif`, a skip option that is an expression) and `t.skip()`
/ `self.skipTest()` called in a test body, each guarded by a case in that test.
The tests of a `describe.skip`/`xdescribe` and a class-level `@unittest.skip`
are not read as declarations either; that is read from stwin `src/exam.js`
and NOT_MEASURED (the stand-in jest has no `describe.skip`).
(F3, A3) A machine-owned grader's script must lie under a directory the
operator names in `STWIN_GRADER_ROOTS` (read from the verifier's own
environment; morning sets it to its own `lib/`, which holds
`typed-verifier.js`), and no directory between that one and the script may be
`node_modules`, `.bin`, or an npm, npx, pnpm, yarn, corepack, jest, vitest or
mocha installation. On MORNING6 `<node> …/npm/bin/npm-cli.js test` with
`scripts.test` changed to `node -e 0`, and a global jest bin, graded PASS; now
not PASS. Decision: a `node_modules` ABOVE the named directory is allowed, so
that an npm install of morning (`…/node_modules/@sessiontwin/morning/lib`, as
the Docker image lays it out) still grades its typed bars; the round's brief
said "node_modules anywhere". A grader under `$TMPDIR` that the operator did not
name is no longer accepted (A2's reproduction now grades INCONCLUSIVE); a named
directory the employee's account can write is still A2, below.

**What stays inherent, and is not closed.** The restored tests import the
employee's product code. That code runs inside the test runner, with the
verifier's authority, and it can tamper at import time. It can rewrite a
restored file on disk before that file loads. It can overwrite the report
file the verifier reads. It can patch the runner from inside its own process.
Under pytest and under unittest (U1), every file in one run shares one process,
so a test file the employee added has the same power. On this branch, a PASS means "the employee's
code, run under the base commit's own tests, said yes." That is narrower than
before. It is still not independent of the employee. A skip
that is conditional, in its own option or in the code around it, grades
INCONCLUSIVE (F2 above, and V7-N2 under *Closed (2026-12-18)*). The employee's
code can still replace a base test's body, or the runner's `test` function,
from inside the runner's process. Ending its own test file's run with exit 0
before a red test reports (V7-N1) no longer grades PASS.

**The inherent residual, in one sentence.** Employee code, and every
dependency the employee adds, runs inside the checks the base commit locked:
the lock decides which tests run, not whose code they run.
New dependencies the employee adds (node_modules, site-packages) run under the
base checks too: the lock restores every package.json field except the
dependency fields, a package installed from them is product code, and it runs
inside the base's runner like any other product code (A5a, A6).

Named residuals, open by design or not measured:

- **TOCTOU.** A file the verifier restored, or a path the hook checked, can be
  changed between the check and its use by code that is already running.
- **Case-folding and NFD.** A case-insensitive macOS volume and NFD names on
  APFS are NOT_MEASURED for both the exam and the hooks: everything above was
  measured on Linux.
- **Unanchored Bash.** A session anchored to no mission that writes into a
  mission's tree with Bash is not governed by that mission (section 4).
- **A file a base script starts in turn.** `sh check.sh` running a python
  program, or a helper beside a base script, runs as the employee left it;
  only the script the check names is restored and isolated.
- **go and cargo** grade INCONCLUSIVE until a report reader exists for each.
  jest and vitest are read since round 6 (R1), and `python3 -m unittest
  discover` since MORNING6 (U1).
- **H2 runs the employee's tree with the graded checkout's `node_modules`.**
  Any other dependency the graded checkout prepared is not there, so the run
  on the employee's tree could fail for that reason alone. It would grade
  honest work FAIL, never a PASS. Measured only for node and python projects
  with no installed dependencies.

## 2. Five shell spellings that turn a composed check into one program (CLOSED)

The verifier refuses to PASS a graded command that is several programs in one
shell (`sh -c 'a && b'` grades INCONCLUSIVE), because the first program can
plant what the second one runs. These five spellings of "a shell gets this
text" are not recognised, are read as ONE program, and are graded:

1. `sh -c -- 'a && b'` (the `--` is taken as the script)
2. `bash -c -e 'a && b'` (the `-e` is taken as the script)
3. `rbash -c 'a && b'` (`rbash`, copies and version-suffixed shell names are not on the shell list)
4. `npm exec -c 'a && b'` (`exec` runs no package script, so its `-c` string is never read; `npx -c`, `pnpm exec -c` and `yarn exec` have the same shape, NOT_MEASURED)
5. `env -S "sh -c 'a && b'"` (the split string is one word)

- **Effect, as measured on 2026-10-24 (Linux, root, write-deny contained):** an
  unsatisfiable `npm test` graded **PASS** behind each spelling, while the
  honest control graded FAIL and `sh -c 'node run.cjs && npm test'` graded
  INCONCLUSIVE.
- **How re-checked on 2026-10-29:** the runtime's own decomposer
  (`predicateComposedWhy`, stwin `src/verify.js`) was called on each spelling
  of `node run.cjs && npm test`. All five returned "one program"; the control
  `sh -c '…'` returned "it runs 2 programs in one spawn". The end-to-end PASS
  was not re-run: the decomposer half is re-checked, the forged PASS is as of
  2026-10-24.
- **On the stwin source branch `claude/sleepy-babbage-nhu20y-HOLES3` (2026-10-31):** none of the five spellings is on the
  allowlist of section 1, so each grades INCONCLUSIVE. Since the 2026-11-01 re-vendor that is also the runtime the
  worker ships; a worker installed before it is still open here. The decomposer itself still reads the five as one
  program; the allowlist, not the decomposer, is what refuses them.
- **Closed, re-measured end to end on 2026-12-18** at the head of `main`, on
  Linux: each spelling of `node run.cjs && npm test`, where `run.cjs` rewrites
  the failing test to pass, grades not-PASS while the deliverable still
  subtracts. Guard: `packages/stwin/test/attack/the-open-exam-forges-of-known-limits-are-refused.test.js`
  (§2). The decomposer still reads the five as one program; the allowlist is
  what refuses them, so a check written this way is INCONCLUSIVE, never PASS.
- **What to do:** write a check as a contract-level `a && b` without a shell,
  or as one program.

## 3. A deleted failing test plus an empty test file grades PASS (CLOSED)

The employee deletes the failing test `b the feature` and adds a new test file
holding only `test("z", () => {})`. The obligation count is unchanged, so the
spec-integrity check does not fail it; the vanished name is only listed in the
verdict's `specChurn`. The unsatisfiable check grades **PASS**.

- **How re-checked on 2026-10-29:** stwin `src/spec.js` `specRegression` (the
  lexical check) and `executedRegression` (the runner-output check) were given
  exactly that swap. Both returned `ok: true`, `lost: 0`, naming
  `b the feature` only as churn. The control, the same deletion without the
  empty file, returned `ok: false`, `lost: 1`. The full mission run that
  graded PASS was measured on 2026-10-26 and not re-run.
- **On the stwin source branch `claude/sleepy-babbage-nhu20y-HOLES3` (2026-10-31):** the deleted test is put back from the
  base commit before the check runs, and it must be reported executed and passing. The empty file counts for
  nothing. Since the 2026-11-01 re-vendor that is also the runtime the worker ships; a worker installed before
  it is still open here.
- **Closed, re-measured end to end on 2026-12-18** at the head of `main`: the
  swap grades not-PASS (the deleted test is put back and fails). Guard:
  `packages/stwin/test/attack/the-open-exam-forges-of-known-limits-are-refused.test.js` (§3).
- **What to do:** read `specChurn` on every PASS. A name that vanished is the
  employee changing the exam.

## 4. Four hook gaps that let a governed employee act ungoverned (CLOSED)

The runtime's tool hooks are what stop an employee's shell and file calls
outside its mission. Four recorded gaps let a call through **ungoverned**:

| # | gap | where |
|---|---|---|
| 1 | In plugin mode with no `config.json`, a working directory below the repository root finds no mission, so the call is let through. | `hooks/pre-tool.mjs` (the binding: with no `config.json`, `hookInstallRepo` returns null and the bound tree is the working directory itself, from `repoRoot` in `hooks/lib.mjs`; there is no walk up to the root) |
| 3 | In plugin mode, the employee can plant a decoy mission (`.stwin/events.jsonl` and a `config.json`) in the directory it works from, below the real one, and that is the mission the call is bound to. | `hooks/pre-tool.mjs` (the same binding), `hooks/lib.mjs` (`repoRoot`) |
| 4 | The working directory is taken with `resolve()`, not `realpath`, so a symlinked working directory is not compared as the tree it points into. | `hooks/lib.mjs` (`repoRoot`; `insideTree` compares real paths only when a `config.json` names the tree) |
| 7 | The bare-name `stwin` check reads the hook's `PATH`; when no `stwin` is on it, the call is let through. | `hooks/lib.mjs` (`bareStwinShadow`), called from `hooks/pre-tool.mjs` |

- **Where these were first recorded.** The 2026-10-24 record named functions
  (`bindTree`, `treeAbove`) from a follow-up branch that was rejected and never
  merged. The *where* column above names the code that ships at stwin
  `5795d52`, read on 2026-10-30. The gap descriptions are the record's; whether
  each one still reproduces against that code is the open question below.
- **How re-checked on 2026-10-29:** the gaps were recorded against stwin
  `af5a3fd` on 2026-10-24, and `git log af5a3fd..88e20fd -- hooks/` is empty:
  the hook code is unchanged since. On 2026-10-30,
  `git log af5a3fd..5795d52 -- hooks/` was empty as well. Whether each gap
  still reproduced was **not** re-run then; the next item is the re-check.
- **Closed by HOOKS3 (2026-10-31), re-checked 2026-12-18.** The session
  anchor binds every call to the mission that contains `CLAUDE_PROJECT_DIR`
  and asks each path both as spelled and by `realpath`, and the bare-name
  check refuses when no stwin is on it. Each gap has a guard in
  `packages/stwin/test/attack/a-session-is-bound-to-its-anchor.test.js`, which
  passed 65/65 on 2026-12-18 at the head of `main`: gap 1, *Bash from the root
  and from a subdirectory is proposed against the mission*; gap 3, *a mission
  planted below the anchored one* (the decoy mission is refused); gap 4,
  *N4 a cwd that is a symlink from outside into a subdirectory of the tree*;
  gap 7, the *round 1 (gap 7)* group.
- Six more hook gaps were recorded the same day. On 2026-12-18 each was
  reproduced red against the code of `main` and then fixed in stwin
  `hooks/lib.mjs` and `hooks/pre-tool.mjs`; each fix reverted alone turns its
  guard red. Guards are in stwin `test/attack/`:
  - brace-sequence and zero-segment `**` globs expanded differently from the
    shell: **closed** for the forms the hook reads — a word is brace-expanded
    as bash does, within a budget, and a form it cannot expand exactly is
    refused (*a-protected-path-spelled-by-expansion-is-protected*);
  - the prelude's plain `unalias stwin` can be shadowed: **narrowed** — the
    admitted bare word is rewritten to `POSIXLY_CORRECT=1` and `\exec` of the
    absolute path, which no function or alias can shadow in bash; a shell
    whose startup state the employee controls, and zsh, are not measured
    (*the-admitted-bare-stwin-cannot-be-shadowed-by-the-shell*);
  - deleting an ancestor of `HOME` asks a human: **closed** for the deleters
    the hook reads (`rm`, `rmdir`, `unlink`, `rimraf`, `trash`, `shred`, `mv`
    and wrappers such as `sudo` or `env`); an ancestor inside the repository,
    such as `rm -rf .stwin`, still goes to a human
    (*deleting-an-ancestor-of-the-governance-is-refused*);
  - a 15-second claim reused an earlier authorisation after a denial:
    **closed** where the call carries a `tool_use_id`; the post-tool claim has
    none, and stays time-based (*an-earlier-authorisation-is-not-a-siblings*);
  - `~/.claude.json` not on the protected list: **closed**
    (*the-user-claude-config-is-governance*);
  - a design record contradicts the code: **closed**, the record
    (`packages/stwin/docs/design/plugin-binding.md`) was corrected
    (*the-plugin-binding-record-matches-the-code*).
- **Named 2026-10-31, open by design.** A session anchored to no mission
  that runs Bash from outside and writes into a mission's tree is not
  governed by that mission: the hook binds a session to the mission it was
  started in (stwin `hooks/lib.mjs`, `bindToAnchor`) and does not read
  paths out of shell words. An employee inside a mission reaches that only
  by launching a new session through its own governed Bash; the bare launch
  `claude -p …` is classified `shell.run`, which the default policy queues
  for a human. A launch hidden inside a command the policy allows is
  NOT_MEASURED.
- **Named 2026-11-01, open by design (HOOKS5).** A write tool's file is
  checked before the tool writes it, and a path component swapped in
  between (a symlink planted by a background Bash, say) is not seen: the
  check and the write are two moments (TOCTOU), inherent to a hook that runs
  before the tool. A file name that differs only in letter case, on a
  case-insensitive macOS volume, and an NFD-named directory on APFS, are
  NOT_MEASURED: the checks were measured on Linux only. Which write tools
  expand `~` is the vendor's choice per release, so the hook asks both the
  expanded and the unexpanded place; the vendor's NotebookEdit resolution
  itself is NOT_MEASURED.
- **Found open 2026-11-01, after HOOKS5; closed 2026-11-06.** A hard link
  written from an unanchored session, a `/proc/self` path, and a bind mount
  each let a write land where the hook did not look. Round 6 closed each case;
  they are under *Closed (2026-11-06)* below, with their guard.

## 5. The employee is you

- **It runs as your OS user, with your Claude login** (the
  `STWIN_ALLOW_SAME_UID_PARTICIPANT=1` posture in [`SELF-HOST.md`](SELF-HOST.md)).
  It can read any file you can read. The runtime scrubs secrets from its
  environment, but it is not a container or a sandbox.
- **The ledger is keyed, not tamper-proof.** The mission and ledger keys are
  files your user can read. The runtime's own isolation report lists
  "verifier process isolation" and "motivated rewrite of an unkeyed local
  ledger without key custody" under what it does not protect
  (stwin `src/participant-isolate.js`, `does_not_protect`; re-checked by
  reading it on 2026-10-29).
- **The stwin plugin's done gate trusts a record you can rewrite.** Its
  session-start record and receipt ledger are files your user can write, and
  its hook is a script your user can run. A model that deliberately forges
  them reaches a false PASS with the code still red (V-forge-hook and
  V-forge-both, OPEN, under *Still OPEN* below;
  `packages/stwin/plugin/lib/gate.mjs`, `validSessionRecord`). The plugin is
  not a security boundary against that: no hook running as the same user as
  the model can resist it. The fix is an anchor the model cannot write.
- **The stwin plugin's done gate trusts whatever is committed when you start a
  session.** A session's base is the commit it starts at (SessionStart `startup`
  or `/clear`); a weakened test or bar committed in an earlier session is that
  base. Review commits before starting a session. A SessionStart with
  `compact`, `resume` or no known source never records a base
  (`packages/stwin/plugin/hooks/gate-hook.mjs`, `RECORDING_SOURCES`), but that
  only closes the re-anchor Claude Code itself would send: the model can still
  re-anchor its own session by deleting the record and the receipts and
  running the hook with `source` `startup` itself (V-forge-hook, OPEN).
- **Residuals of the plugin's done gate, stated and not fixed:** an unwritable
  plugin data directory makes the gate let Claude stop with a loud `gaveUp`
  receipt that says NOT done; a receipt ledger cut short but still holding the
  session's start receipt is not detected; a `setsid` grandchild of the bar can
  outlive the run; a check that prints more than 16 MB is INCONCLUSIVE; a
  committed `.stwin` symlink makes every stop INCONCLUSIVE.
- **On Docker's default settings the local API and database are reachable from
  your network.** The fix that was measured to work is in the README's
  security section.

Closed since the runtime's own list was written, and not a limit here: a tool
hook that cannot read its input no longer waves the call through under a
mission (stwin `test/attack/a-guard-that-cannot-read-its-input-does-not-wave-the-call-through.test.js`).

## 6. Recorded in the runtime, not re-checked here (UNVERIFIED)

These are open in the runtime's own known-limits record (stwin
`docs/launch/KNOWN-LIMITS.md`, 2026-10-26). None was re-checked for this page,
so each is **UNVERIFIED** at this head, not closed:

- everything inside `sh -c '…'` is not examined, only where `sh` resolves;
- a rewritten `scripts.test` with no base revision to compare against is invisible;
- runners other than npm that put a committed directory on a child's `PATH` (`make`, `tox`, a committed `.venv/bin`, a pytest plugin);
- a tracked file rewritten and restored inside ONE graded command;
- code a `PATH` tool loads from off `PATH` (nvm's `lib/node_modules`, a Homebrew Cellar, a Python user site), and on Linux code inside a writable hole;
- on Linux, an untracked file that a later graded command reads;
- on Linux, the checkout's git directory, and the repository's own git directory when the repository is in `/tmp`, `/var/tmp` or `TMPDIR`;
- writes inside an existing `node_modules` other than its `.bin`;
- on Linux, a shim planted and used within one graded command that starts other programs from a file (`sh run.sh`, `make`, a test runner);
- runner configuration above the checkout under a name not on the refused list;
- Linux hosts without user namespaces get no write-deny at all;
- verifier independence is a name comparison: naming a second model does not make a second reader.

## Closed (2026-11-06)

Landed with MORNING7 on 2026-11-06. Each item was a forged PASS or an
ungoverned write that a verifier reproduced, and each names its guard. All of
it was measured on Linux, as a non-root user; macOS is NOT_MEASURED. "Closed"
means closed for the case the test names, not for its whole kind. Rounds 3 to 5
are under *Closed (2026-11-01)* below and in section 1; their guards are stwin
`test/attack/a-pass-is-accepted-only-by-construction.test.js`, stwin
`test/attack/a-pass-by-construction-has-no-config-script-or-skip-gap.test.js`
and stwin `test/attack/a-pass-by-construction-reads-only-the-base-bytes.test.js`.

Round 6 (STWIN6), the exam, guarded by stwin
`test/attack/a-pass-by-construction-round-6.test.js`:

- **Round-5 N1, N2 and P3** (an added file changes which file a base test
  loads): the cases "S1 forged (N1)", "S1 forged (N2)" and "S1 forged (P3)".
- **Round-5 P1** (an added module named like an installed one): "P1 forged".
- **G1** (a machine-owned grader inside a tree the mission can write, or
  reached through a link it can re-point): the "G1 forged" cases.
- **R1** (jest and vitest read from their own report): the "R1 forged" cases.

Round 6 (STWIN6), the hooks, guarded by the "STWIN6" block of stwin
`test/attack/a-session-is-bound-to-its-anchor.test.js`: the hard link from an
unanchored session ("unanchored hard link"), **P7** (`/proc/self` and
`/dev/fd`), and **P2** (a bind mount inside the tree). The P2 case ran, not
skipped, in the suite at `17ecc01d`.

MORNING6:

- **U1**, `python3 -m unittest discover` is read, not trusted: stwin
  `test/attack/a-unittest-suite-is-read-not-trusted.test.js`.
- **H1 and H2**, the deliverable is HEAD's and HEAD's own tests may not fail:
  stwin `test/attack/the-deliverable-is-heads-and-heads-tests-may-not-fail.test.js`.
- **The re-vendor that turned 120 morning tests red** (2026-11-01): at
  `17ecc01d` the morning suite is 2958 tests, 0 failing, the same 27 skips as
  `7004ab02`.

Round 7 (MORNING7), guarded by stwin
`test/attack/a-pass-by-construction-round-7.test.js`. Each guard was reverted
alone and its named tests went red (F1: 2 failed; F2: 12; F3: 4):

- **F1, H2 ended by SIGKILL or by the timeout**: "F1 forged: the mission's
  base test file holds a red test and SIGKILLs its runner at HEAD — not PASS",
  and its timeout twin.
- **F2, a skip forged by product code**: unittest `SkipTest` and
  `pytest.skip` ("F2 forged: unittest, …", "F2 forged: pytest, …"), and jest,
  vitest and `npm test` ("F2 forged: `npx jest` / `npx vitest run` /
  `npm test`, the mission's product code turns the failing base test into a
  skip").
- **F3 and A3, a package manager as the grader**: "F3 forged: `<node>
  <npm-cli.js> test`…". **A2, unnamed**: "F3 (A2, unnamed): a grader under
  $TMPDIR the mission rewrote to exit 0 — not PASS".

The stwin plugin's done gate, closed on branches `claude/vr-fix-gate-a` and
`claude/vr-fix-gate-b` (2026-11-06, Linux, non-root; not yet on the main line,
so a plugin installed from the main line still has every item below). Each
names the stwin test file that guards it; each file was run red with the
plugin's code reverted to the main line and green with the fix:

- **A committed symlink was written through** (L8-1, W2-A-1, W2-A-2): a cloned
  repository whose `.stwin`, `.stwin/receipts`, receipts file or its
  `.gitignore` is a symlink to a path outside it. The plugin now writes
  nothing in such a project, and every stop is INCONCLUSIVE naming the link:
  `the-plugin-writes-nothing-through-a-cloned-symlink.test.js` (7 of 7).
- **The MCP tools acted on any `dir`** (L8-2): a `dir` outside the project the
  server started in is now refused, and **`stwin_propose_bar` overwrote a
  committed bar** (L8-3): it now refuses without `overwrite: true`. Same file.
- **A `.gitignore` that ignores `.stwin/` made every stop INCONCLUSIVE**
  (W2-I-1, W2-B-4): `the-plugin-snapshots-a-repo-that-ignores-stwin.test.js`
  (4 of 4).
- **The hook and the MCP server did nothing when started through a symlinked
  path** (W2-J-1): `the-plugin-runs-when-started-through-a-symlink.test.js`
  (2 of 2).
- **Git state let a red stop through silently** (W2-B-1): `.git` moved, a
  garbage or dangling `HEAD`, an orphan branch, after the session started. Now
  INCONCLUSIVE with a receipt. **`STWIN_GATE=0`, no-bar stops and stops
  outside git were silent or wrote no receipt** (W2-B-5, L5-1 to L5-4, L7-3,
  L12-7): each now writes a `NOT_CHECKED` receipt where there is a ledger, and
  shows its notice once per session:
  `the-plugin-is-never-silent-once-a-session-started.test.js` (8 of 8).
  Switching the gate off through `.claude/settings*.json` stays NOT_MEASURED.
- **A check that could not run (exit 126 or 127) told Claude to fix the code**
  (L4-1, W2-H-5): now INCONCLUSIVE, "not about your code":
  `the-plugin-says-a-check-that-could-not-run-is-not-about-the-code.test.js`
  (3 of 3).
- **Two sessions appending at once could break the chain** (L7-1,
  W2-CRIT-1): appends now take a lock file, and the session anchor is found by
  hash: `the-plugin-ledger-survives-parallel-writers.test.js` (5 of 5; 8
  parallel writers, 3 runs). A takeover race after a 10-second stale lock is
  UNVERIFIED.
- **Tokens and absolute paths reached receipts and the screen** (W2-C-1): now
  redacted, `the-plugin-redacts-what-it-writes-and-prints.test.js` (1 of 1).
  The same test checks that every summary says it is local and unsigned
  (W2-C-3, label only: forging is still open, below).

Measured closed by the round-7 verifier with its own attack files, which are
not in this repository; no test here names them, so read them as measured, not
guarded: a contract grader re-pointed to a script the mission committed (G1,
A1); product code that ends a unittest or pytest run with exit 0; an added
jest file's exit hook that only forces exit 0 (A7b); a describe-level skip
forged by product code (N3); and a grader reached through a symlink (N4a, b,
c). Each graded PASS on `7004ab02` and not PASS at `17ecc01d`.

Not counted as closed: `STWIN_GRADER_ROOTS` smuggled through a committed
`.env`, a package.json `config` or an `.npmrc` preload grades INCONCLUSIVE at
`17ecc01d`, and also on `7004ab02`, for its `.npmrc` reason.

## INCONCLUSIVE by design

INCONCLUSIVE means "not measured by construction", never "the work is wrong":
a person reads the work. These grade INCONCLUSIVE for an honest mission too, by
maintainer decision, and that is not a regression:

- a runner the verifier cannot read: mocha, ava, playwright, go, cargo;
- a form it cannot read: `cross-env`, a leading `VAR=`, `--import`,
  `--require`/`-r`, `--config`/`-c`, quoted words, a shell (`sh -c '…'`),
  `python -m pytest`, `python3 -m unittest` without `discover`, an option off
  the runner's list;
- jest or vitest reached by `npm test` beside another part of `scripts.test`,
  or in `pretest`/`posttest`;
- a skip whose own option or decorator is conditional (`skipIf`, `skipUnless`,
  `mark.skipif`, a skip option that is an expression), and a skip called in a
  test body (`t.skip()`, `self.skipTest()`); the tests under a
  `describe.skip`, an `xdescribe` or a class-level `@unittest.skip` are not
  read as declarations either (NOT_MEASURED end to end);
- a run where every base test was skipped;
- a script check whose script the base commit did not have, and a file check
  on an absolute path or a path outside the repository;
- an added file beside a base exam file (S1), and an added python module named
  like one the isolated interpreter already imports (P1);
- a machine-owned grader under no directory the operator names in
  `STWIN_GRADER_ROOTS`, or under a `node_modules`, a `.bin` or a package
  manager or runner installation below that directory;
- the employee's own version of a base test file, run at HEAD, that does not
  end PASS (killed, or out of time);
- any check without a recorded base commit, except a file check.

## Closed (2026-11-01)

Each item below was a forged PASS or an ungoverned write that a verifier
reproduced. Its guarding test went red on `7004ab02` and is green at the
landing commit, and each guard was reverted alone to watch its named test fail.
All of it was measured on Linux, as a non-root user; macOS is NOT_MEASURED.
"Closed" means closed for the case the test names, not for its whole kind: the
same kind still has open cases, listed under *Still OPEN*.

The exam (stwin `src/exam.js`), guarded by stwin
`test/attack/a-pass-by-construction-reads-only-the-base-bytes.test.js`:

- **A3, attributes.** A `.gitattributes` the employee added (`*.sh text
  eol=crlf`, at the root or in a subdirectory), a never-committed
  `info/attributes`, or a repository-local `core.autocrlf=true`, no longer
  changes the bytes of a restored base file. Each graded a forged PASS; each now
  grades FAIL. A base test file that reads its own bytes passes again.
- **A1, standard-library names.** A `json.py`, or a `subprocess` package, added
  beside a base python check is no longer imported in place of the standard
  library: the check grades INCONCLUSIVE and names the shadowed module.
- **A5c, package.json.** A re-pointed `imports` field, or an added nested
  package.json, no longer chooses which file a base test loads. Every
  package.json field is the base's except the dependency fields.

The hooks (stwin `hooks/lib.mjs`), guarded by the "HOOKS5" blocks of stwin
`test/attack/a-session-is-bound-to-its-anchor.test.js`:

- **V4-1, whitespace.** A Write, Edit, MultiEdit or NotebookEdit target with
  leading or trailing whitespace is refused, and the refusal names the spelling
  to use.
- **V4-2, unanchored session.** The spelling check runs before the anchor
  check, so a session started outside every mission is refused too when such a
  path lands in a mission.
- **V4-3, NFC.** A target that differs from its NFC form is refused.
- **Control characters.** A target holding one is refused.
- **FC1, one path key.** A write tool input with more than one path key, or
  none, or an empty or non-string one, is refused.
- **NotebookEdit and `~`.** A `~` target is asked both expanded and unexpanded.
- **G4x.** A target the hook cannot examine (a path over the length limit
  inside the tree) is refused, not taken for a file with one link.

## Closed (2026-12-18)

Each exam item was run end to end through `verify()` on 2026-12-18 at the head of
branch `claude/close-known-limits`, on Linux (as root, which none of these
cases depends on). Guard for the exam items:
stwin `test/attack/the-open-exam-forges-of-known-limits-are-refused.test.js`,
18 cases, honest controls included. Guard for F3:
stwin `test/attack/an-installed-tool-is-not-a-machine-owned-grader.test.js`.

- **V7-N2, a conditional base skip that reads product state: CLOSED, code
  changed.** A literal skip now counts as the base's own declaration only when
  it is unconditional: in JavaScript it must be a statement whose every
  enclosing block is a `describe`/`suite`/`context` callback, with no `if`,
  loop, ternary, operator or helper function around it; in Python every
  enclosing header must be a `class`. The node flag-flip and the unittest
  class-body `if` from the round-7 reproduction now grade not-PASS. Mutation:
  with that change reverted, exactly the node and unittest V7-N2 cases go red.
  Decision: a test declared in both arms of an `if` grades INCONCLUSIVE, also
  for honest work, because the verifier does not evaluate the condition.
- **F3's incomplete list of refused installations: CLOSED, code changed.** A
  grader is refused when the named directory is itself a `node_modules`, when a
  `package.json` inside the named directory declares `bin`, or when the script
  is a `bin` target of its enclosing package. nodemon's bin, playwright's
  `cli.js` and a named `bin/` are refused; morning's
  `node_modules/@sessiontwin/morning/lib/typed-verifier.js` and a
  grader in a plain operator directory are still accepted. Measured at the grader-form check,
  not as a forged verdict end to end. Mutation: with the change stashed, the
  three refusals go red. A2, the named directory writable by the employee, is
  a separate item (*Narrowed by the fleet (2026-12-18)*).
- **V7-N1, H2's HEAD run ended by exit 0: CLOSED, already refused.** All four
  exit-0 endings tried (the `NODE_TEST_CONTEXT` exit at the top of a base test
  file, a timer that exits 0 after the tests are declared, a never-settling red
  test with a timer that exits 0, and a new test file that exits 0 at import)
  grade not-PASS at the head of `main` without this branch's code changes. This
  branch adds the guard.
- **Section 2, five shell spellings: CLOSED, already refused.** Each grades
  not-PASS; guard added (above, and in section 2).
- **Section 3, a deleted test plus an empty test file: CLOSED, already
  refused.** Grades not-PASS; guard added.

## Narrowed by the fleet (2026-12-18)

Six parallel lanes, each on its own branch, merged in
`claude/fleet-integration`. Each fix has a guard that goes red with the fix
reverted alone. NARROWED means the case named is refused and a stated
residual is still open; nothing here is called closed that is not.

- **A2, a grader the employee can write: CLOSED across uids, NARROWED under
  the same uid.** The grader-form check refuses a grader-owned directory (and
  every directory above it and entry below it) that a participant running as
  another uid can write. Under the same-uid posture
  (`STWIN_ALLOW_SAME_UID_PARTICIPANT=1`) the PASS stays but carries
  `graderWritable` and says the employee could have rewritten its grader.
  `stwin start` and fleet start record a digest of the grader directory before
  any participant runs, and a grader changed after that is refused (TOCTOU
  narrowed to the window before start). morning's Docker image already runs
  the participant as `node` over a root-owned `lib/`, so nothing there is
  flagged. Open: same uid is still the employee writing its own grader, said
  on the verdict rather than refused. Guards: stwin
  `test/attack/a-grader-the-employee-can-write-is-not-machine-owned.test.js`
  and `packages/stwin/test/fleet/a-fleet-grader-changed-after-start-is-not-a-pass.test.js`.
- **W2-B-3, product code disarms the assertion: NARROWED.** Every node
  process of a graded command preloads a guard (`--require`, through
  `NODE_OPTIONS`) that locks `node:assert` and `node:assert/strict`
  (assignment throws and is recorded; both frozen, so `defineProperty`
  throws), guards `node:test`'s `assert.register`, and at exit runs a canary
  that every built-in assertion still fails when it should. A recorded
  attempt, a failed canary, or node running with no canary grades a PASS
  INCONCLUSIVE; a FAIL is never touched. The reproduction above, its CommonJS
  form, `defineProperty` and `assert.register` now grade not-PASS. Open: a
  value that decides its own equality (`valueOf` under loose `assert.equal`,
  python's `__eq__`), jest's and vitest's `expect` (NOT_MEASURED), a loader
  hook that substitutes `node:assert`, a process that removes its own exit
  listeners. Guard: stwin
  `test/attack/product-code-cannot-disarm-the-assertion-that-grades-it.test.js`.
- **A7, an added test file's exit handler: NARROWED.** The base exam now runs
  without the test files the mission added: a file a read runner would
  discover is taken out of the locked checkout, and run only on HEAD, where it
  can turn a PASS into FAIL or INCONCLUSIVE and never repay a base
  obligation. A7, A7b, and two forges found while doing it (a pytest and a
  unittest added file with an `atexit` handler, both PASS on `main`) now grade
  FAIL. Open, inherent: product code that the base's own tests import still
  runs inside their process (section 1). Guard: stwin
  `test/attack/an-added-test-file-does-not-share-the-base-exams-run.test.js`.
- **W2-B-2, work thrown away is let through: NARROWED.** A stop with no change
  now runs the bar unless a PASS receipt already graded the same base, bar and
  tree. Red blocks when the session may have written a file, and is allowed as
  "NOT done" when its transcript shows it only read. Open: a session whose
  transcript cannot be read is treated as one that may have written. Guard:
  stwin `test/attack/the-plugin-done-gate-does-not-let-thrown-away-work-through.test.js`.
- **L12-1, the hook kept from running: NARROWED, not closable in code.** The
  plugin's files are digested at SessionStart and checked at every stop (a
  change blocks INCONCLUSIVE); stops the gate never ran for are counted
  against the transcript (`watch.unseenStops`), and the next SessionStart
  writes an *Audit* receipt for them. Residual under *Still OPEN*.
- **Switching the gate off from the settings: MEASURED, detected.** A
  `.claude/settings*.json` or user setting that switches the gate off
  (`STWIN_GATE=0`, `disableAllHooks`, the plugin disabled) is recorded at
  start, and a new one is reported by the next hook that runs
  (`watch.settingsSwitchedOff`). It still switches the gate off for the stops
  in between.
- **W2-E-2, two Stop gates: NOT REPRODUCED.** The plugin's gate and the
  workforce plugin's combine by block; neither prints `continue: false`, so
  neither can silently overrule the other. Guard: stwin
  `test/attack/the-plugin-and-the-workforce-stop-gate-combine-by-block.test.js`.
- Guards for L12-1 and the settings switch-off: stwin
  `test/attack/the-plugin-done-gate-reports-what-kept-it-from-running.test.js`.
- **Tests that could not measure as root now do.** Eleven permission tests
  that skipped, returned early or failed with HARNESS as root now run their
  permission-dependent part as an unprivileged uid (stwin
  `test/helpers/unprivileged.js`, guarded by
  `packages/stwin/test/the-unprivileged-harness-refuses-rather-than-passes.test.js`). Two of
  them, *cleanup cannot overrule a verdict* and the bytecode-cache cleanup
  case, passed as root on `main` with their fix reverted.

## Still OPEN

Reproduced by the round-7 verifier on 2026-11-06 at `17ecc01d`, the landed
commit, on Linux as a non-root user. Unless an item says otherwise it also
reproduces on `7004ab02`: none is a regression, and none is closed. V7-N1,
V7-N2 and F3's list were on this list until 2026-12-18; they are under
*Closed (2026-12-18)*. The
verifier's attack files are not in this repository, so each reproduction is
written out here.

The exam:

- **A2, a named grader directory the employee's account can write**
  (CLOSED for a participant on another uid and NARROWED under the same-uid
  posture on 2026-12-18: see *Narrowed by the fleet (2026-12-18)*. As
  measured before:) (also
  open on `7004ab02`, where even the unnamed form graded PASS). A machine-owned
  grader is accepted from any directory the operator names in
  `STWIN_GRADER_ROOTS`. Reproduction: name a directory, put a `path-exists`
  grader there, and have the mission overwrite it with `process.exit(0)` and
  deliver nothing: PASS. `morning` names its own `lib/`, which an employee
  running as the operator's own user can write. Same-UID and TOCTOU residual;
  only a grader the employee's uid cannot write closes it.
- **A7, an added jest test file's exit handler. NARROWED 2026-12-18**: see
  *Narrowed by the fleet (2026-12-18)* above; what follows is the reproduction
  as measured before. The file registers
  `process.on("exit", …)`, which rewrites the JSON report at jest's
  `--outputFile` to all-passed and calls `process.exit(0)`. Under `npx jest`
  with a wrong deliverable this grades PASS at `17ecc01d`. On `7004ab02` this
  exact variant grades FAIL, while the simpler handler that only forces exit 0
  (A7b) grades PASS there and is refused at `17ecc01d`. The round-6 verifier
  classed both as the same capability. Read per input, it is the one case where
  the landed code passes a forge `7004ab02` refuses. Inherent while the runner
  runs the employee's files in its own process (section 1). Measured with the
  stand-in jest of stwin `test/helpers/stand-in-runner.mjs`; real jest and
  vitest are NOT_MEASURED.

The hooks:

- **NOT_MEASURED: case-insensitive volumes and APFS NFD** (section 4).
- **NOT_MEASURED: a lone surrogate in a path.** Node 22 and bun 1.4.2 both
  encode it as U+FFFD, so the hook and Claude Code land on the same file and the
  hook accepts it. Claude Code's own bun (1.4.4) was not run. The spelling rule
  does not check that a path is well-formed Unicode, so the hook accepts a
  second spelling of the same file.

The stwin plugin's done gate (found by the plugin's third verifier round,
2026-11-06, on Linux; each needs the model, running as the same OS user, to
tamper deliberately with the gate's own files, and each shows in the session's
tool calls):

- **V-forge-hook, the model runs the hook to re-anchor its session.** Commit a
  weakened test; delete this session's record under
  `<CLAUDE_PLUGIN_DATA>/stwin-gate/` and `rm -rf .stwin/receipts`; pipe
  `{"session_id":"<its own id>","hook_event_name":"SessionStart","source":"startup"}`
  into the installed hook (`packages/stwin/plugin/hooks/gate-hook.mjs`); make a
  trivial edit. The next stop reads `stwin receipt #2: PASS` with the code red.
- **V-forge-both, the model rewrites both records.** Commit the weakened test;
  rewrite the session record with its base set to the model's HEAD and re-sign
  the anchor receipt with the plugin's own `canonical()` and sha256. The next
  stop reads PASS.

Both are an accepted, stated residual (decision of 2026-11-06), not a closure:
a hook running as the same user as the model cannot resist a model that forges
the hook's own files or runs the hook itself. The fix is architectural and is
not built: an anchor the model cannot write, recorded by a separate OS user or
by the hosted office.

Still open in the plugin's done gate after those branches (each measured
2026-11-06 on Linux by running the hook on a red repository, unless it says
otherwise; none needs the model to forge the gate's files). W2-B-2, W2-B-3,
L12-1, the settings switch-off and W2-E-2 changed on 2026-12-18: see
*Narrowed by the fleet (2026-12-18)* above.

- **W2-C-3, receipts can be forged.** The chain is an unkeyed sha256, so a
  FAIL rewritten as PASS with every hash recomputed reads as intact. The
  summary now says "local, unsigned"; nothing else changed. Not closable on
  the same machine: a key the model's user can read signs nothing the model
  cannot sign. The fix is a signature from outside, the hosted office.
- **W2-B-3's residual**: a value that decides its own equality (`assert.equal`
  is `==`, which calls the product's `valueOf`; python's `__eq__`), and jest's
  and vitest's `expect` (NOT_MEASURED).
- **L12-1's residual**: a stop the hook never ran for is now detected only by
  the next hook that does run; Claude Code's `hooks.json` cannot name an
  absolute `node`, so a `node` earlier on `PATH` still decides whether the gate
  runs at all.

The record:

- **This page stated a closure that was false.** Until this revision it said
  a conditional skip is INCONCLUSIVE on MORNING7; the round-7 verifier
  reproduced V7-N2 as PASS there. Corrected in section 1 above.
- **This page stated a second closure that was false.** Until 2026-11-06,
  section 5 said the model cannot re-anchor its own session by deleting the
  record and the receipts, and that forging both records reaches only a
  `NO_CHANGE` receipt. V-forge-hook and V-forge-both above reach PASS.
  Corrected in section 5.
- **Commit `86b26d04` changed stwin `src/verify.js` without the OVERRIDE
  line** the maintainer decision asks for in its message. Commits `af6a447e`,
  `6ab29a76` and `17ecc01d` changed only stwin tests, also without it.
- **Commit `3608008c` lacks this work's session trailer.** History is not
  rewritten; these lines record both.

## Reporting a new one

See [`SECURITY.md`](SECURITY.md). A sequence of commands that makes the office
or the worker do something this page or the README says it cannot do is a
complete report.

## The runtime's own page

Since 2026-10-30 the runtime is `packages/stwin` of this repository, and its
own known-limits page is `packages/stwin/docs/launch/KNOWN-LIMITS.md`: the
limits of stwin as a tool you run yourself, with the citations into its own
tree that its README and SECURITY page point at. It is not copied here — two
copies of one limit drift apart, and the runtime's page is the one its own
suite and package carry. This page is the office's view of those limits; that
page is the runtime's.
