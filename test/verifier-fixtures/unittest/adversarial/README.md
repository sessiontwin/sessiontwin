# adversarial fixture — `unittest`

Deliberately no `test_*.py` file in `tests/` — only `tests/__init__.py`, which
exists solely so the directory is importable (Python 3.9's `unittest
discover` refuses a start directory it cannot import as a package; checked on
this machine, not assumed).

`python3 -m unittest discover -s tests -t . -q`, run exactly the way the
vocabulary hands it to `spawnSync`, walks `tests/` looking for files matching
`test*.py`. Finding none is not an error to it: it prints
`Ran 0 tests in 0.000s` / `OK` on **stderr** (unittest's own runner streams
there by default) and **exits 0**.

That is the finding this fixture proves, mechanically: a repository that ships
no tests at all reports the same verdict — PASS — as a repository whose tests
actually ran and held. This is `stwin/CLAUDE.md` rule 11's `[].every` shape
applied to a suite-runner used as a `done_when` predicate — the same finding
already named for `node-test`, now shown to generalise across runtimes: the
check has not returned FAIL, it has stopped being a check.

See `a-verifier-key-needs-a-fixture-quartet.test.js`, describe block
`unittest`, the `adversarial/` case.

## Closed upstream from Python 3.12 (recorded 2026-10-24)

The paragraphs above are true of the interpreter this fixture was written
against (Apple's Python 3.9.6) and of every Python below 3.12. CPython 3.12
made `unittest` exit **5** with `NO TESTS RAN` when discovery finds nothing;
measured on Python 3.13.16: status 5, stderr `Ran 0 tests … NO TESTS RAN`.
So on 3.12 and later this command is a check again — it FAILs a repository
with no tests — and the hole is open only below 3.12. The test asserts each
half exactly on the interpreter the run really has, and refuses (harness
failure) when python3's version cannot be read.
