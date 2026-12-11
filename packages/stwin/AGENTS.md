# Working in this repository

Read this before writing code here. It is not style advice. Every rule below
exists because something in this repository, or someone reviewing it, already
made that exact mistake.

---

## The one defect class

**This codebase builds mechanisms reliably and wires them unreliably.**

The parts are good. Of 45 guards broken one at a time to see whether anything
noticed, 44 went red — the tests are real. The hash chain is sound. The lifecycle
is densely guarded. And yet:

- `no_changes_under` was `return PASS`, unconditionally, for months
- `baseRev` could be severed at all three `verify()` call sites with the suite green
- `assertIntact()` could be deleted with the suite green
- ~~the fencing token is presented by **no production call site** — only its own test~~
  *(closed 2026-08-01, working tree: `launch()` exports `STWIN_FENCING_TOKEN` and
  `openLog()` — the funnel every writing command passes through — presents it;
  guarded by `test/attack/a-superseded-writer-is-refused.test.js`)*
- `verifyChain()` has three callers: one in recovery, two in display
- **50% of instrumented code paths execute zero times** in `demo`, `night` and `twin` combined; 63% never run in `npm run night`, the run the product exists for

Nothing above is a bug in a function. Every one is a function that is correct and
not connected to anything. When you fix something here, the fix is the wiring —
and the guard belongs at the layer the defect lives at, not the layer that was
convenient to test.

## The rules, and what each one cost

**1 — Commit before you mutate.**
`git checkout -- src bin` restores from the last commit. Three uncommitted fixes
were destroyed that way in one afternoon. Mutation testing means a clean tree.

**2 — A mutation verdict is only valid in isolation.**
One mutation, full suite, restore, repeat. A "caught" from a run with several
mutations, or with agents working against the tree, is not a verdict.

**3 — An unexplained anomaly invalidates the run.**
A test failed with no causal path to the mutation. That anomaly was the finding:
the test could not distinguish a CLI that never started from one that misbehaved.
If something red makes no sense, stop and explain it before trusting anything else
from that run.

**4 — Name the observable that distinguishes pass from fail.**
A sentinel test asserted `exitCode === null` — which is what a *healthy* process
reports **and** what a SIGKILLed one reports until node reaps it. It passed while
the thing it guarded was broken. Another asserted only that an error string was
*absent*, so it passed hardest when the script never ran.

> If you cannot say which value differs between the healthy and broken runs, you
> have not written a test yet.

**5 — Never assert only on side effects.**
`secret-custody.test.js` checked how many key files existed and never checked the
CLI ran. "The CLI never started" and "the CLI put the key in the wrong place"
leave the same empty directory — so it blamed the product for a broken harness,
and made a fix look guarded when its guard was absent. A test that spawns a
process must assert the process ran, and must say *harness failure* when it
didn't. Use `must()` in `test/helpers/spawn.js`.

**6 — Verify at the layer the defect lives at.**
A lifecycle fix was proved by a unit test over `check()`. The same defect
survived in the CLI, which never passed the real phase to `check()` at all. The
unit guard could not see it. Two layers, two guards.

**7 — Refuse loudly rather than fake quietly.**
`stwin log` printed `CHAIN BROKEN` and exited 0. A verdict nothing acts on is
decoration.

**8 — The harness may never reach outside its own process tree.**
`pkill -9 -f "participant.js work"` killed participants in three unrelated clones
and in the author's working copy, and turned the chaos suite red for reasons no
one owned. Kill your own child by pid. Delete only what you created.

**9 — Prose is code.**
The README's claims are guarded by tests, and those guards have been defeated
three separate ways — a line wrap, whitespace, and one extra asterisk. A guard
over prose must be tested against a re-formatted restatement of the forbidden
claim, or it is pinning formatting rather than meaning.

**10 — Say what you did not do.**
Findings that do not reproduce, fixes without guards, instructions you dropped.
The count of open defects went *up* every time it was measured honestly — 29
became 37 from decomposing two entries. A review that only reports closures is
not reporting.

**11 — A check that ceases to exist is worse than a check that fails.**
Three confirmed mechanisms, one outcome — the guard is silently not there:

    launches >= NaN                is false          20-r
    budgetCheck(s)  — called without the effect it needs   AUDIT F11
    catch {}        — leaving an optimistic default        AUDIT F15 / AU10

For every check, ask: *what input makes this stop being a check rather than
fail?* Missing argument, NaN, empty string, swallowed exception, unreachable
branch. That question is part of every defect you touch.

**12 — One write lane per branch, proven before writing.**
Two sessions ran `review/2026-07-27-gate-zero` at once and independently
duplicated five work items. Before writing, measure:

    NOW=$(date +%s); find .git src bin test -type f | while read -r f; do \
      echo "$(( NOW - $(stat -f %m "$f") )) $f"; done | sort -n | head -10

Newest file under 600s ⇒ another lane is live ⇒ isolated clone on your own
branch, or do not start. **`find -newermt` with a relative argument is forbidden
as a liveness check on BSD/macOS hosts** — BSD `find` silently matches nothing and
exits 0, which is indistinguishable from a quiet machine.

**The mtime check alone is not the liveness check.** Measured 2026-08-03: it
reported the newest file in `.git src bin test` at **890s — quiet** while a
`stwin run` mission and a live `claude -p` agent were writing a file **0s** ago.
They were writing into an isolated clone, which is what this very rule tells you
to use. So the instrument cannot see the lane pattern the project prescribes:
rule 13's shape, inside rule 12's tool. Run both, and the process check first:

    ps ax -o pid,etime,command | grep -E "stwin.js run|claude -p" | grep -v grep

Anything listed ⇒ a lane is live, whatever the mtimes say.

The hazard is not colliding commits. It is mutation testing:
`git checkout -- src bin` cannot distinguish another lane's uncommitted fix from
a mutation you made, and that has already destroyed three fixes in one afternoon.
When the two lanes were finally merged, the *only* conflict in the whole merge was
`HANDOFF.md`. The code was fine; the record was contradicted.

**13 — A gate that can silently pass is worse than no gate, because it licenses
the action.** Three instances, all the same shape:

    find -newermt '-10 min'   BSD: matches nothing, exit 0     reads as "quiet"
    ${PIPESTATUS[0]}          zsh: empty                       reads as "passed"
    launches >= NaN           false                            the cap is gone

Every gate — in the product **and in the harness** — must be proven to fail when
it should. A gate you have not watched refuse is not a gate. Rule 1b applied to
your own instruments.

---

## The uncomfortable part

The agent reviewing this repository made the same class of mistake as the
repository, three times in one session: it shipped guards that did not guard,
reported a fix as complete when half of it was open, and dropped an explicit
instruction without noticing.

That is not a coincidence and it is not a footnote. **It is the product's thesis,
demonstrated on the reviewer.** The reason unattended AI work needs a runtime is
not that models are careless — it is that *nobody*, human or model, reliably
notices the difference between "I built the mechanism" and "the mechanism is
connected". Intention does not close that gap. Only a mechanism outside the
worker does.

Which means the strongest thing this project can do is **run its own review under
`stwin`.** A mission whose contract is the suite, whose effects are the commits,
whose verifier is not the process that wrote the code. Every mistake listed above
is one this runtime is designed to catch, and every one of them was made with the
runtime sitting right there, unused.

**It happened on 2026-08-10, and this paragraph used to say it had not.**

Mission `backlog-participant-guard`. 47 effects proposed, 47 policy-evaluated, 39
authorised, 0 denied; one participant launch — `claude-opus-4-8`, 60 turns, ~28.5
minutes, $7.15, transcript and sessionId on the ledger. It diagnosed the defect
more precisely than the contract it was given ("the fix belongs at `loadBacklog`,
the choke point every backlog subcommand passes through before any mission
starts"), wrote the guard, and committed `8eec82f`. That test file is at HEAD and
passes.

The verdict was **INCONCLUSIVE**, and the mission was recorded ABANDONED:
`done-when: PASS`, `tests: "timed out: npm test"`. Read the two halves separately.
The work was right. The budget was wrong — `src/verify.js` carried an inlined
`timeoutMs: 120000` against a suite that takes 184s, so this runtime could not
verify this repository, and no repository with a real suite could ever have been
verified either. The runtime said "I could not tell" rather than PASS or FAIL,
which is the one thing it must never get wrong, and it got it right.

So: self-governance here is now proven **by observation**, once, with a named
limitation — not by construction. That is a different and much smaller claim than
"it works", and the difference is the whole point of the vocabulary. Everything it
found, it found because the loop ran; three more defects surfaced within the hour
of reading its ledger, including a backlog parser that silently reduced a 1193-
character goal to the single character `>`, so both missions run to date were
started with no goal at all.

Model-indifference is still proven by construction only — the same sentence the
README has to say about the vendor swap.

---

## Before you claim something works

- the suite is green, and you ran it
- the fix reverted, and a **named** test went red — pasted, not paraphrased
- that mutation ran alone, on a clean tree
- you can state the distinguishing observable
- the night run and the demo pass **from a path containing a space** (they are the
  product's own falsification commands, and they were broken by an unquoted
  variable for the entire life of the project until someone moved the folder)
- anything you did not finish is written down where the next person will find it
- **you were the only write lane** — rule 12, measured, not assumed

## Instruments that lie on some hosts

Both were caught reporting success with no verdict behind them. Neither errors.

**`${PIPESTATUS[0]}` is empty under zsh.** A verification script using it captured
*no exit codes at all* for `night`, `twin` and `demo` while printing output that
read as success. Capture with `cmd > out.txt 2>&1; echo $?` per command — never
through a pipe.

**`find -newermt '-10 minutes'` matches nothing on BSD/macOS.** It exits 0. A
liveness check written that way reports a busy machine as quiet. Use the `stat`
form in rule 12.

**A suite run that overlaps another run has a meaningless duration and, per rule 8
and `E2`, a meaningless verdict.** One 486/486 run this cycle overlapped a
redundant run and its 155s was discarded; the number was retaken on a quiet
machine.

**A suite run started with little free disk exits 7 and names no failing test.**
A checkout on a synced cloud-storage folder (for example iCloud Drive) can sit
on a nearly full volume, and the sync daemon holds a multi-gigabyte cache it grows
and evicts on its own — so free space can oscillate by several gigabytes while
nothing you did changed. Measured 2026-08-05: `npm test` at 498 MB free exited 7 with
`# fail 0` and no named test, and the identical tree ran 967/967 green minutes
later at 4.6 GB. `product-check` then reported `the suite is not green (exit 1)`
and passed on the retry, which reads exactly like a flaky product.

    df -h / | tail -1        # before the run, and again after

Record the free space beside any verdict taken here, and re-take anything
measured under ~2 GB. An exit code with no failing test is a machine condition
until proven otherwise.
