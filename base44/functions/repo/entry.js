/**
 * The repository half of a mission: read the file, write the branch, open the
 * pull request, and report what CI says about it.
 *
 * It is a separate function from `advance` for the same reason `verify` is: the
 * worker agent has no tool for either, so the only path from "the agent wrote
 * something" to "a branch exists" runs through a process it cannot call. An
 * agent that could push its own branch could also push to `main`.
 *
 * Every action is idempotent. A tick that dies between committing and opening
 * the pull request gets retried, and the retry must continue rather than
 * collide with its own earlier progress.
 *
 * Confused-deputy guard: platform GITHUB_TOKEN only touches GITHUB_ALLOWED_REPOS.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { readFile, headSha, ensureBranch, deleteBranch, writeFile, ensurePullRequest, checksFor, failureDetail } from "./shared/github.js";
import { internalAuthorized } from "./shared/internal.js";
import { isRepoAllowed, repoDeniedMessage } from "./shared/github-allow.js";

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);

    const req_body = await req.json();

    // The platform GitHub token lives in this function's environment, so a
    // direct call would let any signed-in user push branches and open pull
    // requests under our identity, on any repo the token can see. There is no
    // legitimate direct caller: `advance` and `verify` reach it with the shared
    // internal secret, and an operator can reach it as admin. Everyone else is
    // turned away before a single GitHub call is made.
    if (!internalAuthorized(req, req_body) && user?.role !== "admin") {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    const { action, repo, path, content, branch, base = "main", sha, title, body } = req_body;
    if (!action) return Response.json({ error: "action is required" }, { status: 400 });

    // Confused-deputy: even with the internal secret, the platform PAT may only
    // touch allowlisted repos (or ALLOW_ANY_GITHUB_REPO=1 for harness/ops).
    if (repo && !isRepoAllowed(repo)) {
      return Response.json({ error: repoDeniedMessage() }, { status: 403 });
    }

    if (action === "probe") {
      // Metadata permissions on GET /repos lie sometimes — fine-grained tokens
      // can show push:true yet refuse POST /git/refs. This is the same call
      // `propose` makes, on a throwaway branch that is deleted immediately.
      if (!repo) return Response.json({ error: "repo is required" }, { status: 400 });
      const probeBranch = `sessiontwin/probe-${Date.now()}`;
      try {
        const from = await headSha(repo, base);
        const br = await ensureBranch(repo, probeBranch, from);
        if (br.created) await deleteBranch(repo, probeBranch);
        return Response.json({ ok: true, can_create_ref: true, branch: probeBranch, created: br.created });
      } catch (e) {
        return Response.json({
          ok: false,
          can_create_ref: false,
          error: e.message,
          hint: "Fine-grained PAT needs Contents: Read and write on this repo, or use a classic PAT with repo scope.",
        });
      }
    }

    if (action === "whoami") {
      // What can this token actually do, according to GitHub rather than
      // according to what somebody selected in a form. A fine-grained token
      // reports its effective repository permissions on the repo itself.
      const r = await fetch(`https://api.github.com/repos/${repo}`, {
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          authorization: `Bearer ${Deno.env.get("GITHUB_TOKEN")}`,
          "user-agent": "sessiontwin",
        },
      });
      const j = await r.json().catch(() => ({}));
      const t = Deno.env.get("GITHUB_TOKEN") ?? "";
      // Type marker only — never token bytes. `slice(0, 11)` looked safe for a
      // `github_pat_` token (exactly the marker) but handed out 7 secret
      // characters of a classic `ghp_…` one. Callers only need "which kind of
      // token is this, and is it set", which the marker and length already say.
      const token_prefix = t ? (t.match(/^(?:gh[pousr]|github_pat)_/)?.[0] ?? "(unrecognized)") : "";
      return Response.json({
        ok: r.ok,
        status: r.status,
        repo_visible: j.full_name ?? j.message,
        permissions: j.permissions ?? null,
        token_prefix,
        token_length: t.length,
      });
    }

    if (action === "read") {
      const f = await readFile(repo, path, branch);
      return Response.json({ ok: true, ...f, lines: f.content.split("\n").length });
    }

    if (action === "propose") {
      // One call, because the three steps only make sense together: a branch
      // with no commit and a commit with no pull request are both states a
      // human would have to clean up by hand.
      const from = await headSha(repo, base);
      await ensureBranch(repo, branch, from);
      const commit = await writeFile(repo, path, content, branch, title ?? "sessiontwin: proposed change");

      if (commit.unchanged) {
        const branchSha = commit.sha ?? await headSha(repo, branch);
        // A prior tick may have pushed the fix but died before recording the
        // branch on the mission. The file on the branch already matches what
        // the worker returned — that is not "no work", it is work waiting for
        // CI. Only refuse when the branch still points at the same tree as main.
        if (branchSha !== from) {
          const pr = await ensurePullRequest(repo, { head: branch, base, title, body });
          return Response.json({
            ok: true,
            head_sha: branchSha,
            pr_number: pr.number,
            pr_url: pr.url,
            created: pr.created,
            reused: true,
          });
        }
        return Response.json({
          ok: false,
          unchanged: true,
          error: "the worker returned the file it was given, byte for byte, so there is nothing to test",
        }, { status: 409 });
      }

      const pr = await ensurePullRequest(repo, { head: branch, base, title, body });
      return Response.json({ ok: true, head_sha: commit.sha, pr_number: pr.number, pr_url: pr.url, created: pr.created });
    }

    if (action === "checks") {
      const c = await checksFor(repo, sha);
      // The failing log is fetched only when there is one, because it is the
      // expensive call and the worker only needs it when it is going back.
      const detail = c.state === "failed" ? await failureDetail(repo, sha) : null;
      return Response.json({ ok: true, ...c, detail });
    }

    return Response.json({ error: `unknown action ${action}` }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message, name: error.name }, { status: 500 });
  }
});
