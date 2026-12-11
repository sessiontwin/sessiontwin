# adversarial fixture — `node-test`

Deliberately no `.test.js` file in this directory.

`node --test`, run with no file arguments (exactly the text the vocabulary
hands to `spawnSync`), discovers test files by walking the current directory.
An empty result is not an error to it: it prints `# tests 0` and **exits 0**.

That is the finding this fixture proves, mechanically: a repository that ships
no tests at all reports the same verdict — PASS — as a repository whose tests
actually ran and held. This is `stwin/CLAUDE.md` rule 11's `[].every` shape
(`launches >= NaN` is `false`, `[].every(...)` is `true`) applied to a
suite-runner used as a `done_when` predicate: the check has not returned FAIL,
it has stopped being a check.

See `a-verifier-key-needs-a-fixture-quartet.test.js`, describe block
`node-test`, the `adversarial/` case.
