/**
 * One remote, one identity — whatever shape `origin` was written in.
 *
 * The Mac polls for missions under the name `parseRemoteUrl` gives its remote,
 * and the plane matches that name against the mission's repo exactly
 * (`repoMatchesMission` / `normalizeRepoId`,
 * sessiontwin/supabase/functions/_shared/claim.ts). The plane keeps the WHOLE
 * path of a repo id — `grp/sub/app` stays `grp/sub/app` — so the Mac must too.
 *
 * Two scars this file pins:
 *  - the scp-form regex also matched URL-form remotes that carry a user and a
 *    port, so GitHub's documented SSH-over-443 remote polled as "443/acme/app"
 *    and never claimed a mission for its own repository;
 *  - the two forms disagreed on a GitLab subgroup: full path for ssh, last two
 *    segments for https. The agreement must be on the FULL path. Truncating
 *    both to `sub/app` (a rejected fix) stops an ssh-remote subgroup Mac from
 *    claiming its `grp/sub/app` missions, and merges `grp1/sub/app` with
 *    `grp2/sub/app` into one identity — a Mac could claim another repo's work.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRemoteUrl } from "../lib/repo.js";
import { importSibling, siblingSkip } from "./helpers/sibling.mjs";

/* The JS twin of the plane's claim.ts rules ("Same rules as ... normalizeRepoId"). */
const PLANE_CLAIM = ["base44", "shared", "machine-claim.js"];

const SAME_REPO = [
  "https://github.com/acme/app.git",
  "https://github.com/acme/app",
  "git@github.com:acme/app.git",
  "ssh://git@github.com/acme/app.git",
  "ssh://git@ssh.github.com:443/acme/app.git",
  "https://user@github.com:443/acme/app",
  "ssh://git@gitlab.example.com:2222/acme/app.git",
];

for (const url of SAME_REPO) {
  test(`${url} names acme/app`, () => {
    assert.equal(parseRemoteUrl(url), "acme/app");
  });
}

const SUBGROUP = [
  "git@gitlab.com:grp/sub/app.git",
  "https://gitlab.com/grp/sub/app.git",
  "ssh://git@gitlab.com/grp/sub/app.git",
  "ssh://git@gitlab.com:2222/grp/sub/app.git",
];

for (const url of SUBGROUP) {
  test(`${url} names the full path grp/sub/app, as the plane keeps it`, () => {
    assert.equal(parseRemoteUrl(url), "grp/sub/app");
  });
}

test("two subgroups holding a repo of the same name stay two identities", () => {
  assert.notEqual(
    parseRemoteUrl("git@gitlab.com:grp1/sub/app.git"),
    parseRemoteUrl("git@gitlab.com:grp2/sub/app.git"),
  );
  assert.notEqual(
    parseRemoteUrl("https://gitlab.com/grp1/sub/app.git"),
    parseRemoteUrl("https://gitlab.com/grp2/sub/app.git"),
  );
});

test("a remote with no owner is still no identity", () => {
  assert.equal(parseRemoteUrl("git@github.com:app.git"), null);
  assert.equal(parseRemoteUrl("https://github.com/app"), null);
  assert.equal(parseRemoteUrl(""), null);
});

test("the plane's own matcher claims a subgroup mission from the ssh and the https remote alike",
  { skip: siblingSkip(...PLANE_CLAIM) }, async () => {
    const { repoMatchesMission } = await importSibling(...PLANE_CLAIM);
    for (const url of SUBGROUP) {
      assert.equal(repoMatchesMission("grp/sub/app", parseRemoteUrl(url)), true, url);
      assert.equal(repoMatchesMission("grp2/sub/app", parseRemoteUrl(url)), false, url);
    }
    assert.equal(
      repoMatchesMission("acme/app", parseRemoteUrl("ssh://git@ssh.github.com:443/acme/app.git")),
      true,
    );
  });
