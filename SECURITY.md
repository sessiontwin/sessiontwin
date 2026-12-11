# Security

This covers the control plane: the Supabase edge functions, the database that
holds every workspace's data, the web app, and the MCP server. When the plane
is reachable from a network, its trust boundary is a tenancy guarantee for
people who are not each other.

What this product does not do yet is listed in the README under "Limitations & roadmap". A trust product that hides its attack surface is asking you for the
one thing it exists to remove: someone's word.

## Reporting

**security@sessiontwin.ai**

Or use GitHub's private vulnerability reporting on this repository (the
**Security** tab, *Report a vulnerability*), when it is enabled there. Both
reach the same maintainers; do not open a public issue for a vulnerability.

Send a reproduction. You do not need a polished writeup. If it touches tenancy
(one workspace reading or writing another's data), authentication, scope
enforcement, or the verification path, say so in the subject line — those jump
the queue.

## What you can expect

- **Acknowledgment within 72 hours.**
- **Coordinated disclosure, 90 days.** We ask for 90 days before public
  disclosure; we will usually be far faster, and if we need longer we will say
  why, in writing, before day 60. If we go silent, publish.
- **Fix SLAs by severity**, judged by what the defect lets someone do, not by
  CVSS arithmetic:
  - *Tenancy or authentication escape* (one workspace reaching another's rows, a
    bearer accepted without verification, a scope granted that was never
    minted, a service token acting as a human): fix or mitigation within
    **7 days**.
  - *Integrity degradation* (a verdict written without the work behind it, a
    ledger head accepted that disagrees with what was stored, evidence a third
    party can no longer recompute): **30 days**.
  - *Everything else*: **90 days**, honestly triaged.
- **Affected workspaces are notified within 72 hours** of a confirmed tenancy or
  authentication defect, with the honest scope of what it permitted — before a
  fix exists if necessary. People running a company on this get told when it is
  not safe; that does not wait for a patch.

## What happens to a confirmed finding

1. The fix ships with a test that fails if the defeat silently returns.
2. Where the defect was reachable from the internet, the commit says so plainly
   and the deploy is treated as the fix — **a commit is not a fix on the
   internet**. Until the edge function or the MCP server is deployed, the
   vulnerability is still live and is still reported as live.
3. The README's "What is not true yet" section is updated if the boundary moved.

This is not aspirational. `c355074` is exactly that shape: `resolveBearer` in the
MCP server short-circuited on a six-character string prefix, so any bearer
beginning `stwin_` was accepted with no signature, no lookup and no upstream
check. It was found, fixed, and tested — and it stayed exploitable until the
deploy, which is why point 2 is written down.

## The surface, named

- **Tenancy is enforced by the edge functions, not by the database.** Every
  edge function reads and writes with the service-role key, which bypasses row
  level security. The row level security policies in `supabase/migrations/`
  refuse a browser that talks to the database directly; they refuse nothing a
  function asks for. Inside a function the company is resolved from the
  credential (`supabase/functions/_shared/auth.ts`), the `workspace` function
  refuses a signed-in request that names another company's `workspace_id`, and
  each query carries its own `workspace_id` filter —
  `supabase/test/tenant-boundary-matrix.md` lists every query and the pinned
  exemptions, and `test/harness/supabase-plane/every-action-across-two-tenants-probe.mjs`
  calls every `workspace` action as one company against another's ids, on an
  in-memory stand-in for the database. So a finding that a function forgot a
  filter is a row crossing a workspace boundary, and it is wanted.
- **Two credential shapes exist and are not interchangeable**: a human's session,
  and machine tokens (`stwin_…` for a linked CLI, `stsa_…` for a service
  account). A path where one is accepted where the other is required is an
  authentication escape, including the direction that looks harmless.
- **The MCP server** is a separate deployment with its own door. It holds
  connected-account access on the operator's behalf, so an authentication defect
  there is not "read-only metadata" — it is acting as that person.
- **Evidence claims.** The product asserts that a third party can recompute
  certain evidence. A path that makes that untrue — or a surface that offers the
  claim where the plane cannot honour it — is a finding, because the claim is the
  product.

## Scope notes

- In scope: `sessiontwin.ai`, the edge functions, the database's tenancy rules,
  and the MCP server.
- This one repository also holds the worker (`packages/morning`), the runtime
  (`packages/stwin`) and the Workforce plugin (`plugins/workforce`); this page
  is where a report about any of them goes. Each keeps its own `SECURITY.md`
  beside its code, because its own suite and its published package read it;
  where one of those names a different window or channel for that package,
  that package's page says so and this address still reaches the same people.
- Out of scope: Supabase, Fly, Stripe and GitHub as platforms — report those to
  the respective providers. In scope again the moment our configuration of one
  of them is what exposes something.
- Please act in good faith: do not access or modify another workspace's data
  beyond the minimum needed to demonstrate the finding, do not degrade the
  service, and do not run automated attacks. We will not pursue good-faith
  researchers who follow this policy.
- Reports that restate a documented limitation are appreciated but are not
  vulnerabilities. Reports that cross a boundary the documents claim holds are —
  including any path that silently degrades a protection, since a degradation the
  operator cannot see is worse than one they can.
