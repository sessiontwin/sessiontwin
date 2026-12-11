/**
 * A stand-in for `@base44/sdk`, so the real functions can be run before there is
 * a backend to run them against.
 *
 * The point is not to make the functions "work" — it is to make them fail here
 * rather than on the night they are deployed. So this deliberately reproduces
 * the parts of the platform that are easy to get wrong and silent when you do:
 *
 *   - `functions.invoke()` returns `{ data }`, not the body. Reading the wrong
 *     level yields `undefined` rather than an error, which is how a mission that
 *     passed its contract would simply never complete.
 *   - Row-level rules are read from the real `base44/entities/*.json` and
 *     enforced on the user-scoped client. A rule that locks the owner out of
 *     their own mission is a config file that looks perfectly reasonable.
 *   - `asServiceRole` bypasses those rules entirely, as documented — so a
 *     function that only ever works because it took the service-role path is
 *     visible here rather than after a permission change.
 *   - Entity schemas are NOT enforced, exactly as Base44 documents. Writing an
 *     undeclared field succeeds and reads back as undefined forever.
 *
 * What it does not reproduce: latency, concurrency, pagination limits, and the
 * real agent. Those are stated in the harness's own output rather than implied.
 */

const store = new Map();          // entity name -> Map(id -> record)
const listeners = new Map();      // entity name -> Set(fn)
let seq = 0;
const nextId = (name) => `${name.toLowerCase()}-${++seq}`;

/** Loaded from the real schema files by the runner. */
export const rules = new Map();   // entity name -> rls object

export function reset() {
  store.clear();
  listeners.clear();
  seq = 0;
}

export function dump(name) {
  return [...(store.get(name)?.values() ?? [])];
}

/** Seed a workspace for harness runs (chat now requires workspace_id). */
export function seedWorkspace(user, { plan = "free" } = {}) {
  const t = table("Workspace");
  const id = nextId("Workspace");
  const rec = {
    id,
    name: "Test workspace",
    slug: "test",
    owner_email: user.email,
    member_emails: [user.email],
    plan,
    runs_this_month: 0,
    created_date: new Date().toISOString(),
    updated_date: new Date().toISOString(),
  };
  t.set(id, rec);
  return id;
}

/**
 * Register a repository for a workspace.
 *
 * `enqueueMachineMission` fails closed on a machine mission that names no
 * repository — a repo-less mission is claimable by any linked checkout — and
 * `buildMissionRoute` then refuses any repository the workspace has not
 * registered. So a test that expects an enqueue to SUCCEED has to seed the
 * registration the product now requires, exactly as a real workspace does when
 * the founder connects a repo. Seeding one is not a relaxation: the guard that
 * a repo is required has its own test, and an unregistered name still 403s.
 */
export function seedRepository(workspaceId, fullName = "acme/billing") {
  const t = table("Repository");
  const id = nextId("Repository");
  const rec = {
    id,
    workspace_id: workspaceId,
    full_name: fullName,
    status: "active",
    created_date: new Date().toISOString(),
    updated_date: new Date().toISOString(),
  };
  t.set(id, rec);
  return fullName;
}

function table(name) {
  if (!store.has(name)) store.set(name, new Map());
  return store.get(name);
}

function emit(name) {
  for (const fn of listeners.get(name) ?? []) fn();
}

/* ── row-level rules ─────────────────────────────────────────────────────── */

function emailEq(a, b) {
  return String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
}

const EMAIL_ACL_KEYS = new Set([
  "owner_email",
  "workspace_member_emails",
  "member_emails",
  "hired_by",
]);

function matches(cond, record, user) {
  if (cond === true) return true;
  if (cond === false) return false;
  if (!cond || typeof cond !== "object") return false;

  if (cond.$or) return cond.$or.some((c) => matches(c, record, user));
  if (cond.$and) return cond.$and.every((c) => matches(c, record, user));

  if (cond.user_condition) {
    return Object.entries(cond.user_condition).every(([k, v]) => (user?.[k] ?? null) === v);
  }

  return Object.entries(cond).every(([field, tpl]) => {
    const key = field.startsWith("data.") ? field.slice(5) : field;
    const value = record?.[key];
    const emailField = EMAIL_ACL_KEYS.has(key);

    // Operator object, e.g. { $in: ["{{user.email}}"] }. This is how team read
    // is expressed against an array column, so the harness has to honour it or
    // the workspace-member rule would silently never match — the same class of
    // bug this fake exists to catch on the platform.
    //
    // Email ACL fields compare case-insensitively: production stores lowercased
    // membership while Google auth may return mixed-case {{user.email}}.
    if (tpl && typeof tpl === "object" && !Array.isArray(tpl)) {
      if ("$in" in tpl) {
        const wants = (tpl.$in ?? []).map((v) => resolveTemplate(v, user));
        const have = Array.isArray(value) ? value : [value];
        return wants.some((w) => have.some((h) => (
          emailField ? emailEq(h, w) : String(h ?? "") === String(w)
        )));
      }
      if ("$nin" in tpl) {
        const wants = (tpl.$nin ?? []).map((v) => resolveTemplate(v, user));
        const have = Array.isArray(value) ? value : [value];
        return !wants.some((w) => have.some((h) => (
          emailField ? emailEq(h, w) : String(h ?? "") === String(w)
        )));
      }
      if ("$ne" in tpl) {
        const resolved = resolveTemplate(tpl.$ne, user);
        return emailField
          ? !emailEq(value, resolved)
          : String(value ?? "") !== resolved;
      }
      return false;
    }

    const resolved = resolveTemplate(tpl, user);
    return emailField
      ? emailEq(value, resolved)
      : String(value ?? "") === resolved;
  });
}

function resolveTemplate(tpl, user) {
  return String(tpl)
    .replace("{{user.email}}", user?.email ?? "")
    .replace("{{user.id}}", user?.id ?? "")
    .replace("{{user.role}}", user?.role ?? "");
}

class Denied extends Error {
  constructor(op, entity) {
    super(`row-level security denied ${op} on ${entity}`);
    this.name = "Denied";
    this.status = 403;
  }
}

function guard(entity, op, record, user, serviceRole) {
  if (serviceRole) return true;                       // documented: bypasses entirely
  const rls = rules.get(entity);
  if (!rls) return true;                              // no rules declared = open
  if (!matches(rls[op] ?? true, record, user)) throw new Denied(op, entity);
  return true;
}

/* ── entities ────────────────────────────────────────────────────────────── */

function entityHandler(name, user, serviceRole) {
  const t = table(name);

  const readable = (r) => {
    if (serviceRole) return true;
    const rls = rules.get(name);
    return !rls || matches(rls.read ?? true, r, user);
  };

  const sorted = (rows, sort) => {
    if (!sort) return rows;
    const desc = sort.startsWith("-");
    const key = sort.replace(/^[-+]/, "");
    return [...rows].sort((a, b) => {
      const x = a?.[key], y = b?.[key];
      const cmp = x === y ? 0 : x > y ? 1 : -1;
      return desc ? -cmp : cmp;
    });
  };

  return {
    async get(id) {
      const r = t.get(id);
      if (!r) throw Object.assign(new Error(`${name} ${id} not found`), { status: 404 });
      if (!readable(r)) throw new Denied("read", name);
      return { ...r };
    },
    async list(sort = "-created_date", limit = 50) {
      return sorted([...t.values()].filter(readable), sort).slice(0, limit).map((r) => ({ ...r }));
    },
    async filter(q = {}, sort = "-created_date", limit = 50) {
      const rows = [...t.values()].filter((r) => {
        // undefined terms are dropped by a JSON query rather than matching
        // nothing — the trap that made tamper's default target arbitrary.
        return Object.entries(q).every(([k, v]) => {
          if (v === undefined) return true;
          const have = r[k];
          // Operator objects used by ACL heal-until-stable ($ne / $lt).
          if (v && typeof v === "object" && !Array.isArray(v)) {
            if ("$ne" in v) {
              const want = v.$ne;
              if (want === null || want === undefined) {
                return have !== null && have !== undefined;
              }
              // Missing field is treated as stale (≠ epoch) for heal sweeps.
              if (have === undefined || have === null) return true;
              return String(have) !== String(want);
            }
            if ("$lt" in v) {
              if (have === undefined || have === null) return false;
              return have < v.$lt;
            }
            if ("$gt" in v) {
              if (have === undefined || have === null) return false;
              return have > v.$gt;
            }
            return false;
          }
          return have === v;
        });
      }).filter(readable);
      return sorted(rows, sort).slice(0, limit).map((r) => ({ ...r }));
    },
    async create(data) {
      guard(name, "create", data, user, serviceRole);
      const id = nextId(name);
      const rec = {
        id,
        created_date: new Date().toISOString(),
        updated_date: new Date().toISOString(),
        created_by: user?.email ?? null,
        ...data,                                   // schemas are not enforced
      };
      t.set(id, rec);
      emit(name);
      return { ...rec };
    },
    async update(id, patch) {
      const cur = t.get(id);
      if (!cur) throw Object.assign(new Error(`${name} ${id} not found`), { status: 404 });
      guard(name, "update", cur, user, serviceRole);
      const rec = { ...cur, ...patch, updated_date: new Date().toISOString() };
      t.set(id, rec);
      emit(name);
      return { ...rec };
    },
    async delete(id) {
      const cur = t.get(id);
      if (!cur) return { ok: true };
      guard(name, "delete", cur, user, serviceRole);
      t.delete(id);
      emit(name);
      return { ok: true };
    },
    subscribe(cb) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(cb);
      return () => listeners.get(name).delete(cb);
    },
  };
}

const entitiesProxy = (user, serviceRole) =>
  new Proxy({}, { get: (_t, name) => entityHandler(String(name), user, serviceRole) });

/* ── agents ──────────────────────────────────────────────────────────────── */

/**
 * The worker and the architect are scripted here rather than called for real.
 * The script is chosen by the runner, and the important property is that the
 * first attempt is *wrong* — a harness whose agent always succeeds proves only
 * the happy path, which is the one case where none of this machinery matters.
 */
export let agentScript = () => "";
export function setAgentScript(fn) { agentScript = fn; }

const conversations = new Map();

function agentsApi() {
  return {
    async createConversation({ agent_name, metadata }) {
      const id = `conv-${++seq}`;
      const c = { id, agent_name, metadata: metadata ?? {}, messages: [] };
      conversations.set(id, c);
      return { ...c };
    },
    async getConversation(id) {
      const c = conversations.get(id);
      return c ? { ...c, messages: [...c.messages] } : undefined;
    },
    async listConversations() {
      return [...conversations.values()].map((c) => ({ ...c }));
    },
    async addMessage(conversation, message) {
      const c = conversations.get(conversation.id);
      if (!c) throw new Error(`no conversation ${conversation.id}`);
      c.messages.push({ id: `m-${++seq}`, ...message });
      const reply = await agentScript(c.agent_name, message.content, c);
      const assistant = { id: `m-${++seq}`, role: "assistant", content: reply };
      c.messages.push(assistant);
      // Returns the message that was ADDED, not the reply — the ambiguity the
      // real docs leave open, pinned to the worse of the two readings on
      // purpose. Any caller that trusts this return value breaks here.
      return { ...c.messages[c.messages.length - 2] };
    },
  };
}

/* ── functions ───────────────────────────────────────────────────────────── */

const handlers = new Map();
export function registerFunction(name, handler) { handlers.set(name, handler); }

function functionsApi(user) {
  return {
    async invoke(name, data) {
      const h = handlers.get(name);
      if (!h) throw new Error(`no function ${name}`);
      const res = await h(new Request(`http://fn/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user": JSON.stringify(user ?? null) },
        body: JSON.stringify(data ?? {}),
      }));
      // The envelope. This is the whole reason the fake exists.
      return { data: await res.json(), status: res.status };
    },
  };
}

/* ── client ──────────────────────────────────────────────────────────────── */

export let currentUser = { email: "sam@example.com", id: "u1", role: "user", full_name: "Sam" };
export function setUser(u) { currentUser = u; }

function client(user) {
  return {
    auth: { me: async () => user },
    entities: entitiesProxy(user, false),
    agents: agentsApi(),
    functions: functionsApi(user),
    asServiceRole: {
      entities: entitiesProxy(user, true),
      agents: agentsApi(),
      functions: functionsApi(user),
    },
  };
}

export function createClientFromRequest(req) {
  const raw = req?.headers?.get?.("x-user");
  const user = raw ? JSON.parse(raw) : currentUser;
  return client(user);
}

export function createClient() { return client(currentUser); }
