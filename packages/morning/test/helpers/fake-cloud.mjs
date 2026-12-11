/**
 * Fake SessionTwin `report` API for §14 crash/orphan recovery tests.
 *
 * Mirrors sessiontwin/base44/functions/report/entry.js + shared/machine-claim.js
 * for the machine_queue lease rules that matter to recovery:
 *
 *   - claim with a matching token renews the lease (heartbeat / reclaim)
 *   - claim on a lease held by someone else → 409 "already claimed by another machine"
 *   - claim on a terminal mission        → 409 "mission is not claimable" + status
 *   - release with a non-matching token  → 403 "claim_token does not hold this lease"
 *   - steps/close without the lease token→ 403 "claim_token required — leased to another machine"
 *   - steps/close with an expired lease  → 409 "claim lease expired — reclaim before writing"
 *   - close is terminal, clears the lease, and is idempotent for the holder
 *
 * It is LWW with no CAS — same platform ceiling as Base44 — so tests can show
 * exactly which interleavings only a CAS could close.
 *
 * Every request is logged so a test can prove where a SIGKILLed worker died.
 */
import { createServer } from "node:http";

export const TTL_MS = 15 * 60 * 1000;
const TERMINAL = new Set(["completed", "failed", "refused"]);

/**
 * `evidence` — OPT-IN FAITHFUL MODE (2026-08-22, added for the plan-loop proof).
 *
 * Default (null) is byte-for-byte the legacy fake every §14 test pins: close
 * mints `verdicts:[{passed:true}]`, `/verify` is a `passed:false` stub, and
 * steps are stored as the client sent them. That fake OVERSTATES the live
 * plane — see the W4 boundary block, which asserts the divergence from the
 * live source.
 *
 * When `evidence` is supplied (see test/helpers/plan-plane.mjs) this fake stops
 * lying about the two links the legacy shape inverts:
 *   · `steps` assigns `seq`, coerces `kind` through the REAL
 *     `_shared/step-kind.ts` vocabulary, and applies the live anti-forgery
 *     rewrite (a non-verify step claiming stwin_type VerificationVerdict
 *     becomes WorkerClaimedVerdict) — exactly report/index.ts action=steps.
 *   · `close` mints NO verdict. It files the cited head as a `ledger_head`
 *     step, which is all report/index.ts does, and answers
 *     `verified:false, verdict:null`.
 *   · `/verify` runs the caller's writer, which is the REAL
 *     `_shared/verdict-write.ts` decision over the STORED steps.
 *
 * `evidence` = { coerceStepKind(kind), writeVerdict(body, missions) → {code,json} }.
 * Nothing in this file imports the live plane: a bare `morning` checkout has no
 * sessiontwin/ beside it, so the imports live in the caller and this helper
 * stays dependency-free.
 */
export async function startFakeCloud({ ttlMs = TTL_MS, token = "stwin_crash_test", evidence = null } = {}) {
  const missions = new Map();
  const log = [];
  /** action → (body, mission) => response override | null (chaos injection) */
  const chaos = new Map();
  let seq = 0;

  const now = () => Date.now();
  const leaseActive = (m, at = now()) => {
    if (!m?.lease_holder || !m?.leased_at) return false;
    const held = at - new Date(m.leased_at).getTime();
    return Number.isFinite(held) && held >= 0 && held < ttlMs;
  };
  const terminal = (m) => TERMINAL.has(m?.status);
  const claimable = (m, at = now()) =>
    m.source === "cli" && (m.kind === "machine_queue" || m.kind === "scan_queue")
    && m.status === "running"
    && !terminal(m) && !leaseActive(m, at);

  function addMission({
    id = `m-${++seq}`,
    goal = "crash matrix mission",
    executor = "cli://script",
    // G-4: a queued mission's `done_when` is now resolved against this machine's
    // own verifier vocabulary before anything executes it, so the harness has to
    // send something a real worker would accept. `"true"` was never a definition
    // of done anyway — `stwin start` refuses a contract that cannot fail — it
    // was only ever a placeholder that happened to survive an empty repo.
    doneWhen = "unittest",
    repo = null,
    status = "running",
    agentId = null,
    objectiveId = null,
    dedupeKey = null,
    title = null,
    kind = "machine_queue",
    // The employee the claim hands over (`_shared/employee-claim.ts`). Absent
    // unless a test sets it, so every existing claim response is unchanged.
    employee = undefined,
  } = {}) {
    const m = {
      id,
      goal,
      title: title || String(goal).slice(0, 120),
      executor,
      done_when: doneWhen,
      repo,
      status,
      kind,
      source: "cli",
      agent_id: agentId,
      objective_id: objectiveId,
      dedupe_key: dedupeKey,
      employee,
      created_seq: seq,
      step_seq: 0,
      lease_holder: null,
      leased_at: null,
      steps: [],
      verdicts: [],
      closed_at: null,
    };
    missions.set(id, m);
    return m;
  }

  function handle(body) {
    const action = String(body.action || "");
    const m = body.mission_id ? missions.get(String(body.mission_id)) : null;
    const hook = chaos.get(action);
    if (hook) {
      const forced = hook(body, m);
      if (forced) return forced;
    }
    const clientToken = body.claim_token ? String(body.claim_token) : "";

    if (action === "status") return { code: 200, json: { ok: true, plan: "pro" } };

    if (action === "pending") {
      const at = now();
      const queue = [...missions.values()].filter((x) => claimable(x, at));
      return {
        code: 200,
        json: {
          ok: true,
          count: queue.length,
          claim_ttl_ms: ttlMs,
          missions: queue.map((x) => ({
            mission_id: x.id,
            goal: x.goal,
            repo: x.repo,
            executor: x.executor,
            agent_id: x.agent_id,
            kind: x.kind,
            ...(x.kind === "scan_queue" ? { scan: true } : {}),
          })),
        },
      };
    }

    if (action === "claim") {
      const target = m || [...missions.values()].find((x) => claimable(x));
      if (!target) return { code: 404, json: { error: "CLI mission not found" } };
      // Reclaim / heartbeat first — the holder need not re-send machine_id.
      if (clientToken && clientToken === target.lease_holder) {
        target.leased_at = new Date().toISOString();
        return {
          code: 200,
          json: {
            ok: true,
            already_claimed: true,
            mission_id: target.id,
            claim_token: clientToken,
            goal: target.goal,
            executor: target.executor,
            done_when: target.done_when,
            agent_id: target.agent_id,
            ...(target.kind === "scan_queue" ? { scan: true } : {}),
          },
        };
      }
      if (terminal(target)) {
        return { code: 409, json: { error: "mission is not claimable", status: target.status } };
      }
      if (leaseActive(target)) {
        return { code: 409, json: { error: "mission already claimed by another machine", claimed: true } };
      }
      const minted = `morning:${String(body.machine_id || "machine").slice(0, 24)}:${++seq}`;
      target.lease_holder = minted;
      target.leased_at = new Date().toISOString();
      return {
        code: 200,
        json: {
          ok: true,
          mission_id: target.id,
          claim_token: minted,
          goal: target.goal,
          executor: target.executor,
          done_when: target.done_when,
          agent_id: target.agent_id,
          ...(target.kind === "scan_queue" ? { scan: true } : {}),
          /* The plane's own report of its claim-time grant writes (report/index.ts
           * claim: `recorded: grantRecorded`). Sent only when a test sets it on
           * the mission, so every existing claim response is unchanged. */
          ...(target.recorded !== undefined ? { recorded: target.recorded } : {}),
          ...(target.employee !== undefined ? { employee: target.employee } : {}),
        },
      };
    }

    if (action === "release") {
      if (!m) return { code: 404, json: { error: "CLI mission not found" } };
      if (!clientToken) return { code: 400, json: { error: "mission_id and claim_token are required" } };
      if (m.lease_holder !== clientToken) {
        return { code: 403, json: { error: "claim_token does not hold this lease" } };
      }
      m.lease_holder = null;
      m.leased_at = null;
      return { code: 200, json: { ok: true, released: true, mission_id: m.id } };
    }

    if (action === "scan_result") {
      if (!m) return { code: 404, json: { error: "CLI mission not found" } };
      if (m.kind !== "scan_queue") {
        return { code: 409, json: { error: "mission is not a repo scan", reason: "scan_result_wrong_kind" } };
      }
      if (!clientToken || clientToken !== m.lease_holder) {
        return { code: 403, json: { error: "claim_token required for scan_result" } };
      }
      if (!body.map || typeof body.map !== "object") {
        return { code: 400, json: { error: "map must be a JSON object", reason: "map_not_object" } };
      }
      m.company_map = body.map;
      return { code: 200, json: { ok: true, map_id: `map-${m.id}` } };
    }

    if (action === "steps" || action === "close") {
      if (!m) return { code: 404, json: { error: "CLI mission not found" } };
      // requireClaimTokenForQueue
      if (!clientToken || clientToken !== m.lease_holder) {
        return {
          code: 403,
          json: { error: "claim_token required — this mission is leased to another machine" },
        };
      }
      if (!leaseActive(m) && !terminal(m)) {
        return { code: 409, json: { error: "claim lease expired — reclaim before writing" } };
      }
      if (action === "steps") {
        const items = Array.isArray(body.steps) ? body.steps : [];
        if (!evidence) {
          for (const s of items) m.steps.push(s);
          return { code: 200, json: { ok: true, count: items.length } };
        }
        /* Faithful: report/index.ts action=steps. The server assigns seq, the
         * server picks kind from the closed vocabulary, and a worker cannot
         * self-assign the evidence class by stuffing VerificationVerdict into
         * a note — verdict-write.ts reads `kind === "verify"`. */
        const written = [];
        for (const item of items.slice(0, 50)) {
          m.step_seq += 1;
          const kind = evidence.coerceStepKind(item.kind);
          const rawPayload = item.payload && typeof item.payload === "object"
            && !Array.isArray(item.payload)
            ? { ...item.payload }
            : {};
          if (kind !== "verify" && String(rawPayload.stwin_type || "") === "VerificationVerdict") {
            rawPayload.stwin_type = "WorkerClaimedVerdict";
          }
          const row = {
            id: `st-${m.id}-${m.step_seq}`,
            mission_id: m.id,
            seq: m.step_seq,
            kind,
            title: String(item.title || kind).slice(0, 300),
            detail: item.detail ? String(item.detail).slice(0, 20000) : "",
            payload: { ...rawPayload, source: "cli", local_event: item.local_event || null },
          };
          m.steps.push(row);
          written.push({ id: row.id, seq: row.seq, kind: row.kind });
        }
        return { code: 200, json: { ok: true, written } };
      }
      if (terminal(m)) {
        return {
          code: 200,
          json: { ok: true, mission_id: m.id, status: m.status, already_closed: true },
        };
      }
      m.status = body.status === "failed" || body.passed === false ? "failed" : "completed";
      m.closed_at = new Date().toISOString();
      m.lease_holder = null; // terminal close drops the lease (matches production)
      m.leased_at = null;
      if (!evidence) {
        m.verdicts.push({ passed: body.passed !== false, summary: body.summary || "" });
        return { code: 200, json: { ok: true, mission_id: m.id, status: m.status, verdict_id: `v-${++seq}` } };
      }
      /* Faithful: report/index.ts close. It mints NO Verdict — it CITES the
       * head as a mission_steps row of kind ledger_head ("Worker citation —
       * not a Verdict") and answers verified:false / verdict:null. A PASS
       * needs the separate /verify isolate. */
      if (body.local_head != null) {
        m.step_seq += 1;
        m.steps.push({
          id: `st-${m.id}-${m.step_seq}`,
          mission_id: m.id,
          seq: m.step_seq,
          kind: "ledger_head",
          title: "Bound ledger head cited on close",
          detail: "Worker citation — not a Verdict",
          payload: { local_head: body.local_head, source: "worker_close" },
        });
      }
      return {
        code: 200,
        json: {
          ok: true,
          mission_id: m.id,
          status: m.status,
          verified: false,
          verdict: null,
          note: "PASS requires a Verdict row from the independent verifier",
        },
      };
    }

    if (action === "start") {
      const created = addMission({ goal: body.goal, executor: body.executor, repo: body.repo });
      return { code: 200, json: { ok: true, mission_id: created.id } };
    }
    return { code: 400, json: { error: "unknown action" } };
  }

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", async () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* bad body */ }
      const auth = String(req.headers.authorization || "");
      const path = String(req.url || "");
      let out;
      if (!auth.startsWith(`Bearer ${token}`)) {
        out = { code: 403, json: { error: "cli token required" } };
      } else if (path.endsWith("/verify")) {
        const target = body.mission_id ? missions.get(String(body.mission_id)) : null;
        if (!target) {
          out = { code: 404, json: { error: "mission not found" } };
        } else if (!TERMINAL.has(target.status)) {
          out = { code: 409, json: { error: "mission is still the worker's — verify after a governed close", reason: "still_running" } };
        } else if (evidence?.writeVerdict) {
          // Faithful: the caller's writer IS verify/index.ts's decision —
          // _shared/verdict-write.ts read over the STORED steps, not a stub.
          out = await evidence.writeVerdict(body, target);
        } else {
          // Do not push onto m.verdicts — that array is the fake close ledger
          // overnight tests count. Independent verify is a different isolate.
          out = { code: 200, json: { ok: true, verdict_id: `iv-${target.id}`, passed: false, unbound: true, verifier: "fn://verify" } };
        }
      } else {
        out = handle(body);
      }
      log.push({
        at: Date.now(),
        action: body.action || null,
        mission_id: body.mission_id || null,
        claim_token: body.claim_token || null,
        code: out.drop ? null : out.code,
        ...(out.drop ? { dropped: true } : {}),
        steps: Array.isArray(body.steps) ? body.steps.length : undefined,
      });
      // `{ drop: true }` from an onAction hook: a TRANSPORT failure, not an
      // answer. The socket is destroyed with nothing written, so the client's
      // fetch rejects ("fetch failed", other side closed) exactly as it does
      // on an ECONNRESET — the case a status code can never stand in for.
      if (out.drop) {
        req.socket.destroy();
        return;
      }
      // Every answer closes its socket, the same fix as the fleet-close and
      // silent-cloud harnesses. undici pools keep-alive sockets. A caller that
      // stalls longer than this server's idle window (5s + 1s buffer) in
      // synchronous work (git, `stwin init`/`start` under load) had its next
      // request written onto a socket the idle timer then reaped: ECONNRESET,
      // no handler run. runMission read that as a transient renew failure,
      // so a claimed run that should have ended `lease-lost` launched a real
      // participant and ended `FAILED` (22 of 32 at 16-way load, measured
      // 2026-09-28). Pinned by
      // the-fake-cloud-never-hands-back-a-socket-it-will-reap.test.js.
      res.setHeader("Connection", "close");
      res.writeHead(out.code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.json));
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  return {
    port,
    token,
    apiBase: `http://127.0.0.1:${port}/api/functions`,
    missions,
    log,
    addMission,
    mission: (id) => missions.get(id),
    leaseActive: (id) => leaseActive(missions.get(id)),
    /** Age a lease so it looks expired without waiting out the TTL. */
    ageLease(id, byMs = ttlMs + 5_000) {
      const m = missions.get(id);
      m.leased_at = new Date(Date.now() - byMs).toISOString();
      return m;
    },
    /** Hand the lease to a different machine (cloud reassignment after TTL). */
    reassign(id, holder = "morning:other-machine:9") {
      const m = missions.get(id);
      m.lease_holder = holder;
      m.leased_at = new Date().toISOString();
      return m;
    },
    /** Inject a per-action response override; return null to fall through,
     *  or `{ drop: true }` to destroy the socket unanswered (transport failure). */
    onAction(action, fn) { chaos.set(action, fn); },
    clearChaos() { chaos.clear(); },
    calls(action) { return log.filter((l) => l.action === action); },
    close: () => new Promise((r) => server.close(r)),
  };
}
