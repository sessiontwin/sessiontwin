# Release process (draft)

**Status, 2026-10-20: DRAFT. Nothing has ever been released.** The publish
workflow is `.github/workflows/publish.yml` (W2.14; written, never run). It
cannot succeed yet: `package.json` is still `"private": true`, which the workflow
refuses by name (W3.2 changes that, after maintainer decision D14; W2.2 already set
`"license": "Apache-2.0"` on D1's recommended default), and `.claude-plugin/plugin.json` does not exist on this branch
until W1.1a merges. Until then the gate below refuses this tree, which is the
correct answer. The name is `stwin` until D2; W2.11 renames it.

**While `"private": true` stands, the README leads with a clone** (`npm view
stwin` was E404 on 2026-10-29, and the name is unclaimed). The day the package
is published and `private` goes, `test/claims.test.js` and
`test/the-public-readme-runs.test.js` go red until the README's first command is
`npx stwin demo` again and its "not on npm yet" sentence is gone. Change the
README in the same commit that removes `private`.

**Who this is for.** The person who cuts a release (the founder, at W3.2), and
whoever maintains the publish workflow (W2.14). After reading it you can bump a
version, prove the three version numbers agree, and hand CI a tag that it will
publish with npm provenance. Pushing the tag is the maintainers' go (D14); no
agent pushes a tag or runs `npm publish`.

## The rules

One version number, written in three places, must agree:

| rule | what | why |
|---|---|---|
| R1 | `package.json` `version` is plain `X.Y.Z` | the tag is `vX.Y.Z`; pre-release versions are not part of this process yet |
| R2 | `.claude-plugin/plugin.json` `version` equals `package.json` `version` | the npm package and the plugin are the same code; two numbers for one tree is drift |
| R3 | every `.claude-plugin/marketplace.json` entry for this plugin that names a `version` names the same one | a stale marketplace entry is a third number for the same tree (checked only when the file exists) |
| R4 | the git tag is exactly `v<version>` | the tag is what CI publishes from |
| R5 | the version is greater than every other `vX.Y.Z` tag | **every release bumps the version**: plugin users are offered an update only when the version changes (the open-source plan's W1.16 entry, from the research dossier; not re-measured here) |
| R6 | if the tag already exists, it points at `HEAD` | a tag is never moved or reused; a fix is a new version |
| R7 | the working tree is clean | provenance attests a commit, so the packed files must be the committed files |

`tools/release/check-release.mjs` decides all seven. Exit 0 is `RELEASABLE`,
1 is `REFUSED` with each broken rule printed, and 3 is `UNKNOWN` (no tag could
be found, or git could not be read). `UNKNOWN` never releases.

    node tools/release/check-release.mjs --tag v0.2.0   # before tagging
    node tools/release/check-release.mjs                # on the tag, in CI
    node tools/release/check-release.mjs --self-test    # the planted defects

Without `--tag` it takes `GITHUB_REF_NAME` when `GITHUB_REF_TYPE=tag` (GitHub
Actions on a tag push), and otherwise the single `vX.Y.Z` tag at `HEAD`. Tags
that are not `vX.Y.Z` (this repository has `archive/...` tags) are ignored. It
reads files and runs read-only git commands; it never tags, commits, packs or
publishes.

## Cutting a release

1. **Choose the version.** Larger than the last `vX.Y.Z` tag
   (`git tag --list 'v*'`). There is no 1.0 promise yet.
2. **Bump all of them in one commit.** `package.json`,
   `.claude-plugin/plugin.json`, and the plugin's entry in
   `.claude-plugin/marketplace.json` if that entry carries a `version`. Use
   `npm version X.Y.Z --no-git-tag-version` for `package.json` or edit it by
   hand. Plain `npm version` also creates a git tag of its own, before the other
   two files are bumped, so do not use it without the flag.
3. **Run the gate with the tag you are about to create.**
   `node tools/release/check-release.mjs --tag vX.Y.Z` must print
   `RELEASABLE vX.Y.Z` and exit 0.
4. **Run the other gates.** This script checks version numbers and tags only.
   Before a release the same tree also needs: the leak scan (W1.8) at zero
   beyond its allowlist, `npm test` green (written `PASS (participant-executed)`,
   because the suite runs the code it grades), and the stranger walk (W1.14).
   Those are separate commands with their own verdicts; this one does not run
   them and its `RELEASABLE` says nothing about them.
5. **Tag and push the tag (founder).** `git tag vX.Y.Z && git push origin vX.Y.Z`.
   This is the maintainers' go (D14a for the first release).
6. **CI publishes (`.github/workflows/publish.yml`, W2.14).** On a `v*` tag
   push only, job `gate` refuses a `"private"` package.json, runs
   `check-release.mjs` with no arguments (it reads the tag from
   `GITHUB_REF_NAME`), and runs `npm test` as a non-root user. There is no
   `npm ci` step: the package has no dependencies and no lockfile, and `npm ci`
   refuses to run without one. Then job `publish` waits for a manual approval
   on the `npm-publish` environment, refuses if that environment has no
   Required reviewers rule (GitHub creates an unknown environment with no
   protection, so the approval would otherwise silently not exist), and runs
   `npm publish --provenance --access public` with `permissions: id-token:
   write` so npm can mint the provenance attestation. The founder sets up the
   environment, its reviewers, a `v*`-tags-only deployment rule and the
   `NPM_TOKEN` secret in the repository's Settings; none of that is in the
   repository. Publishing from a laptop is not part of this process, because a
   laptop publish carries no provenance.
7. **Check the result.** `npm view stwin@X.Y.Z` shows the version, and the
   package page on npmjs.com shows the provenance link back to the workflow run
   and the commit. Then install the plugin from the marketplace in a clean HOME
   (W3.3, founder-run) and confirm it was offered the new version.

## What is not known yet

Each of these is from npm's or Anthropic's documentation as summarised in the
research dossier. None has been run from this repository, so each is
`UNVERIFIED` here until W2.14 and W3.2 run it:

- that `npm publish --provenance` succeeds only from a supported CI provider
  with OIDC (GitHub Actions with `id-token: write`), and only from a public
  source repository, so it cannot be rehearsed from the private repository;
- that npm never accepts a version number twice, even after an unpublish, which
  is why R6 refuses a reused tag rather than letting `npm publish` find out;
- that Claude Code offers a plugin update only on a version change (R5).

Two things the gate does not catch, said plainly: it cannot see the npm
registry, so a version already published from somewhere other than a tag in
this repository passes R5 here and fails at `npm publish`; and it reads
`.claude-plugin/plugin.json` at the repository root by default. If W1.1b puts
the plugin in a subdirectory, pass `--plugin-manifest <path>` until this
default is changed to match.

## Evidence, 2026-10-19

The self-test builds throwaway git repositories, plants one defect in each,
and runs the script against them. Every refusal case must trip exactly the one
rule that was planted, and three control cases must come back `RELEASABLE`, so
a script that always refuses fails the self-test too.

    $ node tools/release/check-release.mjs --self-test
    ok     exit 0 (want 0, "RELEASABLE v0.2.0")  control: versions agree, bumped, clean
    ok     exit 0 (want 0, "RELEASABLE v0.2.0")  control: rerun on the tagged HEAD, tag found at HEAD
    ok     exit 0 (want 0, "RELEASABLE v0.2.0")  control: CI tag from GITHUB_REF_NAME
    ok     exit 1 (want 1, "REFUSED  R2")  plugin.json version mismatched
    ok     exit 1 (want 1, "REFUSED  R3")  marketplace entry version mismatched
    ok     exit 1 (want 1, "REFUSED  R4")  tag mismatched
    ok     exit 1 (want 1, "REFUSED  R4")  CI tag from GITHUB_REF_NAME mismatched
    ok     exit 1 (want 1, "REFUSED  R5")  version not bumped past previous tag
    ok     exit 1 (want 1, "REFUSED  R6")  tag already used on another commit
    ok     exit 1 (want 1, "REFUSED  R7")  working tree dirty
    ok     exit 1 (want 1, "REFUSED  R2")  plugin.json absent
    ok     exit 1 (want 1, "REFUSED  R1")  package.json version not X.Y.Z
    ok     exit 3 (want 3, "UNKNOWN  no release tag")  no tag given and none at HEAD
    self-test: 13 of 13 cases as planted

The self-test was itself seen to fail. With the R2 comparison disabled in a
scratch copy of the script, the self-test exited 1 on
`WRONG  exit 0 (want 1, "REFUSED  R2")  plugin.json version mismatched`. With
the exit code forced to 1, it exited 1 on all four cases that should not be
refused.

On a `git archive` copy of this branch's HEAD with a
`.claude-plugin/plugin.json` of `0.1.0` added, `--tag v0.1.0` printed
`RELEASABLE v0.1.0` and exited 0. With the plugin version planted as `0.1.1`
it printed
`REFUSED  R2 .claude-plugin/plugin.json version "0.1.1" != package.json version "0.1.0"`
and exited 1.
