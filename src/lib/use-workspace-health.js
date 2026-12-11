import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "./api.js";
import { formatConnectionLabel } from "./connection-label.js";

/**
 * THREE STATES, NOT TWO — THE-COMPANY.md §38 (No Fiction).
 *
 * `fetchAllHealth` used to be `catch { return [w.id, null] }`, and every reader
 * then wrote `healthById[id] || null`. That collapsed two facts a founder needs
 * to tell apart into one value:
 *
 *   · the read HAS NOT HAPPENED yet  → absent
 *   · the read HAPPENED AND FAILED   → Unknown
 *
 * Downstream, `if (!health) return <p>Loading…</p>` printed a FAILED read as a
 * progress state, forever, on the one screen a founder opens when their company
 * looks broken. A failure is not a spinner and it is not a zero.
 *
 * `healthById` keeps its old shape on purpose — payload or null — because
 * `Dashboard.jsx` and `Settings.jsx` read it and are not this change's
 * territory. The third state lives beside it in `healthReadStateById`, whose
 * ABSENT key is itself the "not read yet" state, so no caller can accidentally
 * read a failure as a fresh mount.
 */
export const HEALTH_ABSENT = "absent";
export const HEALTH_OK = "ok";
export const HEALTH_FAILED = "failed";

/** @returns {"absent"|"ok"|"failed"} */
export function healthReadState(readStateById, workspaceId) {
  if (!workspaceId) return HEALTH_ABSENT;
  const state = readStateById?.[workspaceId];
  return state === HEALTH_OK || state === HEALTH_FAILED ? state : HEALTH_ABSENT;
}

/**
 * What came back, graded. `invoke` throws on a transport error, but this plane
 * also RESOLVES its failures: supabase-js hands back `{ data: null, error }`,
 * `fnBody` takes `.data`, and the caller receives `null` having awaited
 * successfully. A resolved `{ error }` envelope is the same event. All three
 * are FAILED — none of them is a workspace whose health is "nothing".
 */
export function readHealthOutcome(value) {
  if (!value || typeof value !== "object") return { health: null, ok: false };
  if (value.error) return { health: null, ok: false };
  return { health: value, ok: true };
}

async function readOneHealth(client, workspaceId) {
  try {
    return readHealthOutcome(await invoke(client, "workspace", {
      action: "connection_health",
      workspace_id: workspaceId,
    }));
  } catch {
    /* Deliberately silent about WHICH error: the caller renders Unknown, not a
     * stack. What it may never do is return a value that reads as measured. */
    return { health: null, ok: false };
  }
}

/**
 * Exported so a test can drive the real read path — the bare catch that started
 * this lived here, and a guard that greps for it instead of running it proves
 * nothing. Used by the mount effect and by `reloadAllHealth` below.
 */
export async function fetchAllHealth(client, workspaces) {
  // `workspaces || []` only rejects null/undefined; a truthy non-array
  // (a malformed caller, or a 200 shaped wrong one level up) would otherwise
  // reach `.map`, which does not exist on a plain object. Same defect class
  // as `hiredEmployees` (src/lib/honest-display.js), same fix.
  const list = Array.isArray(workspaces) ? workspaces : [];
  const entries = await Promise.all(
    list.map(async (w) => [w.id, await readOneHealth(client, w.id)]),
  );
  const healthById = {};
  const readStateById = {};
  for (const [id, outcome] of entries) {
    healthById[id] = outcome.health;
    readStateById[id] = outcome.ok ? HEALTH_OK : HEALTH_FAILED;
  }
  return { healthById, readStateById };
}

export function useWorkspaceHealth(client, workspaces) {
  const [healthById, setHealthById] = useState({});
  const [readStateById, setReadStateById] = useState({});
  const wsKey = useMemo(
    () => workspaces.map((w) => w.id).join(","),
    [workspaces],
  );

  const loadAll = useCallback(async () => {
    if (!client || !workspaces.length) return;
    const result = await fetchAllHealth(client, workspaces);
    setHealthById(result.healthById);
    setReadStateById(result.readStateById);
  }, [client, workspaces]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!client || !workspaces.length) return;
      const result = await fetchAllHealth(client, workspaces);
      if (cancelled) return;
      setHealthById(result.healthById);
      setReadStateById(result.readStateById);
    })();
    return () => { cancelled = true; };
  }, [client, wsKey]);

  const refreshHealth = useCallback(async (wsId) => {
    if (!client || !wsId) return null;
    const record = (outcome) => {
      setHealthById((prev) => ({ ...prev, [wsId]: outcome.health }));
      setReadStateById((prev) => ({
        ...prev,
        [wsId]: outcome.ok ? HEALTH_OK : HEALTH_FAILED,
      }));
    };
    let value;
    try {
      value = await invoke(client, "workspace", {
        action: "connection_health",
        workspace_id: wsId,
      });
    } catch (ex) {
      /* Record FAILED first, THEN rethrow. Settings.jsx wraps its calls in a
       * try/catch that surfaces the message in a form; taking that away would
       * be a second change to a page this work does not own. What the throw may
       * not do any longer is leave the stored state looking like a fresh mount
       * while the retry button that caused it sits there claiming to be busy. */
      record({ health: null, ok: false });
      throw ex;
    }
    const outcome = readHealthOutcome(value);
    record(outcome);
    return outcome.health;
  }, [client]);

  const connectionLabelFor = useCallback(
    (ws) => formatConnectionLabel(healthById[ws.id]),
    [healthById],
  );

  return {
    healthById,
    healthReadStateById: readStateById,
    connectionLabelFor,
    refreshHealth,
    reloadAllHealth: loadAll,
  };
}
