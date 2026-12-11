/**
 * WHAT /onboarding/setup READS WHEN IT OPENS — company, then health, then repos.
 *
 * The page's load effect read the company, then called
 * `invoke(..., "connection_health")` bare, inside the same try as
 * `list_repos`. `invoke` rethrows a non-OK answer, so one 503 from the health
 * read said "Your company could not be read just now" over a company that had
 * just been read, skipped `list_repos` so their repositories never loaded, and
 * only a manual Retry cleared it.
 *
 * Here each read answers for itself:
 *   - the company read (`readSetupCompany`, src/lib/onboarding-setup-read.js,
 *     which the page calls and hands in) is the only one whose failure is
 *     `loadErr`;
 *   - the first health read goes through `rereadHealth`, like every re-read
 *     after it: a failure is `healthErr`, which the page shows as Unknown and
 *     the poll keeps re-reading;
 *   - `list_repos` is read whatever health answered; a failure there leaves
 *     the rows unread (null), never empty.
 */

/**
 * ONE HEALTH RE-READ, AND IT NEVER THROWS.
 *
 * `invoke` rethrows a non-OK answer. The poll called the re-read bare from a
 * setInterval every five seconds, so one 503 was an unhandled rejection; and
 * the actions awaited it inside their own try, so a token minted, a repository
 * registered or a PAT connected was reported as a failure when only the
 * re-read after it failed. Here a failed read is handed to `onError` — the page
 * shows it as Unknown — and the answer is whether it read. A 200 carrying
 * `error` is a failed read too, never a health payload.
 */
export async function rereadHealth(invokeFn, client, workspaceId, { onHealth, onError }) {
  try {
    const h = await invokeFn(client, "workspace", {
      action: "connection_health",
      workspace_id: workspaceId,
    });
    if (h?.error) throw new Error(h.error);
    onHealth(h);
    return true;
  } catch (ex) {
    onError(ex?.message || "no answer");
    return false;
  }
}

/**
 * Run the page's opening reads from `read` — what `readSetupCompany` answered —
 * handing each answer to the page's setters. Never throws for a plane failure:
 * each read's failure lands in its own state. `isCancelled` is asked before
 * anything is set and after every await; once it says yes, nothing more is set.
 *
 * @returns {Promise<"no_company"|"failed"|"read"|"cancelled">}
 */
export async function loadSetupCompany(invokeFn, client, read, {
  isCancelled = () => false,
  onNoCompany,
  setWsId,
  setIsOwner,
  onOwnerAnswered = () => {},
  setLoadErr,
  setWsName,
  setHealth,
  setHealthErr,
  setRepoRows,
  setRepoUnderstanding,
}) {
  if (isCancelled()) return "cancelled";
  if (read.status === "no_company") {
    onNoCompany();
    return "no_company";
  }
  if (read.workspaceId) setWsId(read.workspaceId);
  setIsOwner(read.isOwner);
  /* The company read has answered — true, false, or null for a read that
   * failed or named no owner. Said before the health and repository reads,
   * which the page does not need to wait on to know whose company this is.
   * Until this is called, an unknown owner is a read in flight, and the page
   * must not say it "has not been able to read" one (truth check
   * 2026-10-12 #3). */
  onOwnerAnswered();
  if (read.status === "failed") {
    setLoadErr(read.error);
    return "failed";
  }
  const wsId = read.workspaceId;
  setWsName(read.name);

  await rereadHealth(invokeFn, client, wsId, {
    onHealth: (h) => {
      if (isCancelled()) return;
      setHealth(h);
      setHealthErr("");
    },
    onError: (msg) => {
      if (!isCancelled()) setHealthErr(msg);
    },
  });
  if (isCancelled()) return "cancelled";

  const repos = await invokeFn(client, "workspace", {
    action: "list_repos",
    workspace_id: wsId,
  }).catch(() => null);
  if (isCancelled()) return "cancelled";
  const rows = Array.isArray(repos?.repositories) ? repos.repositories : null;
  setRepoRows(rows);
  const first = rows?.[0];
  if (first?.understanding) setRepoUnderstanding(first);
  return "read";
}
