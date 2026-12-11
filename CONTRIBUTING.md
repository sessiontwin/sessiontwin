# Contributing to Session Twin

Thank you for helping. This file covers the contributor licence agreement, the
toolchain, how to run the tests, and the rules every change follows.

## Contributor licence agreement (CLA)

Before your first pull request can be merged, you must agree to the Session
Twin Contributor Licence Agreement. **[CLA text: placeholder — to be published
before the repository accepts outside contributions.]**

The agreement is signed once, in the pull request, through
[CLA Assistant](https://github.com/cla-assistant/cla-assistant): when you open
your first pull request, a bot comments with a link, and you sign by replying
or by following it. A pull request from an author who has not signed stays
unmerged until they do.

Why a CLA: this repository is under two licences (AGPL-3.0-only for the office,
the plane, the MCP server and the worker; Apache-2.0 for `packages/stwin` and
`plugins/workforce`; see [`NOTICE`](NOTICE)), and the agreement lets the
project keep both licences coherent as code moves between them.

## Toolchain

| Need | Notes |
|---|---|
| Node **22** | `.nvmrc` says `22`; `engines.node` is `>=22`. `mcp/` also runs on Node 20. |
| git | any recent version |
| Docker | only for `npm run selfhost` (the local office) |
| deno **2**, PostgreSQL **16** (non-root) | only for the plane's migration and end-to-end gates |
| python3 | only for `plugins/workforce` hook tests |

## Install and test

```bash
npm ci                                   # root package
npm test --prefix packages/stwin         # the runtime and the sessiontwin-verify plugin
npm ci --prefix packages/morning && npm test --prefix packages/morning   # the worker
npm ci --prefix mcp && npm test --prefix mcp                              # the MCP server
```

Each package also documents its own gates in its README. CI runs the package
suites from `.github/workflows/`.

### How the packages relate

- `packages/stwin` is the runtime. `packages/morning` vendors it as
  `packages/morning/vendor/stwin-0.1.0.tgz`. After you change
  `packages/stwin/src`, run `npm run vendor:stwin --prefix packages/morning`;
  a test in morning fails while the vendored copy is stale.
- The plugin marketplace is `.claude-plugin/marketplace.json` at the root of
  this repository. It points at `packages/stwin/plugin` and `plugins/workforce`.

## Rules for every change

- **Proof is a test, not a statement.** For a fix, add a test that fails
  without your change and passes with it, and paste both outputs in the pull
  request. Then run the suites you touched and paste their summaries.
- **Never loosen a test, and never edit what grades you** (a test, a grader or
  a CI workflow) to make your change pass. If a check refuses work you believe
  is correct, say so in the pull request and leave the check alone.
- **Every workflow change gets a source-shape test.**
- Keep secrets out of the tree. `.gitleaks.toml` is the scanner configuration;
  run `gitleaks detect` before you push.

## AI-assisted contributions

Contributions written with an AI coding tool are welcome, on the same terms as
any other.

- **Say which tool you used** in the pull request description, and which parts
  it wrote.
- **The person who opens the pull request is accountable for it**, whoever or
  whatever typed it.
- "The AI checked it" is not evidence, and neither is "all tests pass" without
  the output.

## Reporting security issues

Do not open a public issue for a vulnerability. See [`SECURITY.md`](SECURITY.md).

## Conduct

This project follows the code of conduct in
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
