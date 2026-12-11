# adversarial fixture — `npm-test`

`scripts.test` is declared — this is not the "Missing script" case, which
this machine's npm (10.9.4, checked, not assumed) already refuses with a
non-zero exit — but its value is the empty string. npm resolves an empty
script to an empty shell command, which the shell itself no-ops and reports
success for: no output, exit 0.

That is the finding this fixture proves, mechanically: a `package.json` that
declares a `test` script running nothing at all reports the same verdict —
PASS — as one whose tests actually ran and held. This is `stwin/CLAUDE.md`
rule 11's `[].every` shape applied to a suite-runner used as a `done_when`
predicate — the same finding already named for `node-test` and `unittest`,
now shown to generalise a third way: the check has not returned FAIL, it has
stopped being a check.

See `a-verifier-key-needs-a-fixture-quartet.test.js`, describe block
`npm-test`, the `adversarial/` case.
