// Self-build backlog — chain overnight missions with explicit dependencies.
// Zero dependencies; JSON or minimal YAML subset (same shape as fleet streams).

import { readFileSync, writeFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ParticipantRegistry } from "./participant.js";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync } from "./atomic.js";



export const BACKLOG_FILE = "build-backlog.yaml";
export const STATE_FILE = "backlog-state.json";

export class BacklogError extends Error {
  constructor(msg) {
    super(msg);
    this.name = "BacklogError";
  }
}

export function backlogPath(repo) {
  return join(repo, ".stwin", BACKLOG_FILE);
}

export function statePath(repo) {
  return join(repo, ".stwin", STATE_FILE);
}

export function parseBacklogContent(raw) {
  const trimmed = raw.trim();
  if (!trimmed) throw new BacklogError("backlog file is empty");
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch (err) {
      throw new BacklogError(`invalid JSON: ${err.message}`);
    }
  }
  return parseMinimalYaml(trimmed);
}

export function loadBacklog(repo) {
  const path = backlogPath(repo);
  if (!existsSync(path)) {
    throw new BacklogError(`no backlog — create ${path} or copy from .stwin/build-backlog.example.yaml`);
  }
  // The wiring, not the mechanism: `validateBacklog` can CHECK that an item names
  // a participant that exists, but only if it is handed the set that "exists"
  // means. This is the single call site every backlog subcommand reaches
  // (`cmdBacklog` → `loadBacklog`) BEFORE a mission is started, so refusing here
  // stops a bogus `participant:` before `stwin backlog run` does `--as <it>`,
  // creates the mission, and only THEN dies at `--failover` — a failure that
  // leaves a half-started mission the operator must `rm -rf .stwin` to retry.
  return validateBacklog(parseBacklogContent(readFileSync(path, "utf8")), {
    knownParticipants: knownParticipantIds(repo),
  });
}

/**
 * The participant ids this repository actually offers — defaults merged with
 * `participants.json`, the same registry the runner launches from.
 *
 * A `participants.json` that cannot be built is the runner's problem too, so it
 * is surfaced here as a BacklogError (which `cmdBacklog` renders cleanly) rather
 * than validating the backlog against a registry we could not construct — a
 * guard that cannot read its evidence refuses, it does not wave through.
 */
function knownParticipantIds(repo) {
  try { return ParticipantRegistry.load(repo).ids(); }
  catch (err) { throw new BacklogError(`cannot check backlog participants — ${err.message}`); }
}

export function loadState(repo) {
  const path = statePath(repo);
  if (!existsSync(path)) return { items: {} };
  try {
    const doc = JSON.parse(readFileSync(path, "utf8"));
    return { items: doc.items && typeof doc.items === "object" ? doc.items : {} };
  } catch (err) {
    throw new BacklogError(`invalid ${STATE_FILE}: ${err.message}`);
  }
}

export function saveState(repo, state) {
  writeFileAtomicSync(statePath(repo), JSON.stringify({ items: state.items || {} }, null, 2) + "\n");
}

export function validateBacklog(doc, { knownParticipants } = {}) {
  if (!doc || typeof doc !== "object") throw new BacklogError("backlog must be an object");
  const items = doc.items;
  if (!Array.isArray(items) || !items.length) {
    throw new BacklogError("backlog must define a non-empty items array");
  }

  const byId = new Map();
  const normalized = items.map((item, i) => {
    const id = item.id;
    if (!id || typeof id !== "string") throw new BacklogError(`items[${i}] missing id`);
    if (byId.has(id)) throw new BacklogError(`duplicate item id: ${id}`);
    if (!item.goal) throw new BacklogError(`item ${id} missing goal`);
    if (!item.done_when) throw new BacklogError(`item ${id} missing done_when`);
    const depends = Array.isArray(item.depends) ? item.depends.map(String) : [];
    const norm = {
      id,
      goal: String(item.goal),
      done_when: String(item.done_when),
      depends,
      budget_wall: item.budget_wall ? String(item.budget_wall) : "8h",
      budget_usd: item.budget_usd != null ? String(item.budget_usd) : "80",
      participant: item.participant ? String(item.participant) : null,
    };
    byId.set(id, norm);
    return norm;
  });

  for (const item of normalized) {
    for (const dep of item.depends) {
      if (!byId.has(dep)) throw new BacklogError(`item ${item.id} depends on unknown id: ${dep}`);
    }
  }

  // An item may NAME the participant that should run it, and that name becomes
  // `stwin start --as <it>` / `stwin run --failover <it>`. `--failover` refuses
  // an unknown participant — but only after `--as` has already created the
  // mission, so a typo poisons the backlog run instead of being caught up front.
  // When the caller hands us the set that exists (see `loadBacklog`), a named
  // participant that is not in it is refused here, before anything is started.
  //
  // Gated on `knownParticipants` being provided on purpose: `validateBacklog` is
  // a pure function with no repository to consult, so a caller with no registry
  // (the unit tests) gets the structural checks and skips this one. `loadBacklog`
  // is what wires the registry in, and the guard against that wiring being
  // severed is behavioural — a test that drives `loadBacklog` and reads its
  // refusal, not this branch read in isolation.
  if (knownParticipants) {
    const known = new Set(knownParticipants);
    for (const item of normalized) {
      if (item.participant && !known.has(item.participant)) {
        throw new BacklogError(
          `item ${item.id} names participant "${item.participant}", which does not exist — ` +
          `known: ${[...known].join(", ")}`,
        );
      }
    }
  }

  return {
    repo: doc.repo ? String(doc.repo) : null,
    parent_goal: doc.parent_goal ? String(doc.parent_goal) : null,
    items: normalized,
  };
}

/** Item status: pending | running | PASS | FAIL | SKIP */
export function itemStatus(state, id) {
  return state.items[id] || "pending";
}

export function dependenciesMet(item, state) {
  return item.depends.every((dep) => itemStatus(state, dep) === "PASS");
}

export function nextEligibleItem(backlog, state) {
  for (const item of backlog.items) {
    const st = itemStatus(state, item.id);
    if (st === "PASS" || st === "SKIP") continue;
    if (st === "running" || st === "FAIL") continue;
    if (dependenciesMet(item, state)) return item;
  }
  return null;
}

export function backlogSummary(backlog, state) {
  const rows = backlog.items.map((item) => ({
    id: item.id,
    status: itemStatus(state, item.id),
    blocked: !dependenciesMet(item, state) && itemStatus(state, item.id) === "pending",
    goal: item.goal,
  }));
  const done = rows.filter((r) => r.status === "PASS").length;
  return { rows, done, total: rows.length, complete: done === rows.length };
}

export function markItem(repo, state, id, status) {
  state.items[id] = status;
  saveState(repo, state);
  return state;
}

/** A YAML block scalar header: `>`, `|`, and the `-`/`+` chomping indicators. */
const BLOCK_HEADER = /^([|>])([-+]?)(\d*)$/;

/**
 * Collect the body of a block scalar that begins after `start`.
 *
 * MEASURED 2026-08-10, and it is the reason this function exists. The backlog
 * parser is a minimal YAML subset that did not know block scalars, so
 *
 *     - id: probe-budget-matches-the-command
 *       goal: >
 *         The `done_when` probe refuses work it should have accepted…
 *
 * parsed as `goal: ">"`. The entire goal — the only place the mission is told
 * WHAT to do — was dropped, silently, with no error and no warning. Both
 * self-build missions run to date started with a one-character goal and the
 * runtime reported nothing wrong.
 *
 * It was worse than losing the text. Continuation lines were re-examined as
 * key/value pairs by the loop below, so a prose line that happened to begin
 * `word:` became a FIELD on the item. Prose could silently invent contract
 * fields, which is the R11 shape at its sharpest: the check did not fail, it
 * stopped being a check and started being an input.
 *
 * The shipped `.stwin/build-backlog.example.yaml` uses only quoted one-line
 * goals, so nothing in the repository ever exercised this — a mechanism built
 * and not connected, in the file whose own comments are about that defect class.
 *
 * @returns {{value: string, next: number}} the folded text and the index of the
 *   LAST line this scalar consumed — the caller's `for` loop increments past it.
 *   Returning the first *unconsumed* index instead would skip that line, and a
 *   skipped line here is a dropped field, which is the bug this whole function
 *   exists to close. The non-block path returns the same shape (`next: i`) so
 *   one rule covers both and neither can loop forever.
 */
function collectBlockScalar(lines, start, parentIndent, style, chomp) {
  const body = [];
  let i = start;
  for (; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) { body.push(""); continue; }
    const indent = line.length - line.trimStart().length;
    if (indent <= parentIndent) break;
    body.push(line);
  }
  // Trailing blank lines belong to whatever comes next, not to this scalar.
  while (body.length && !body[body.length - 1].trim()) body.pop();

  const pad = Math.min(...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  const dedented = body.map((l) => (l.trim() ? l.slice(pad) : ""));

  let value;
  if (style === "|") {
    value = dedented.join("\n");
  } else {
    // Folded: a line break becomes a space, a blank line becomes a real break.
    // A MORE-indented line is a literal block inside a folded one and keeps its
    // newlines — that is what makes a folded goal able to hold a code snippet.
    value = dedented.reduce((acc, l, n) => {
      if (n === 0) return l;
      if (!l.trim()) return `${acc}\n`;
      if (/^\s/.test(l) || acc.endsWith("\n")) return `${acc}\n${l}`;
      return `${acc} ${l}`;
    }, "");
  }
  if (chomp !== "+") value = value.replace(/\n+$/, "");
  return { value, next: i - 1 };
}

function parseMinimalYaml(text) {
  const lines = text.split("\n");
  const root = {};
  let listKey = null;
  let currentItem = null;

  /**
   * Resolve a scalar, consuming a block body when the value is a block header.
   *
   * Refusing is the other half of the fix and the more important one. This
   * parser will never cover all of YAML, so the failure that matters is not
   * "unsupported" — it is "unsupported and silent". A header whose body is
   * empty, or any value this subset cannot represent, now stops the backlog
   * with the key named, before a contract is frozen around it. Rule 7: refuse
   * loudly rather than fake quietly.
   */
  const scalarAt = (rawVal, key, i, parentIndent) => {
    const header = rawVal.match(BLOCK_HEADER);
    if (!header) return { value: unquote(rawVal), next: i };
    if (header[3]) {
      throw new BacklogError(
        `${key}: explicit indentation indicators ("${rawVal}") are not supported — use a plain ">" or "|"`);
    }
    const { value, next } = collectBlockScalar(lines, i + 1, parentIndent, header[1], header[2]);
    if (!value.trim()) {
      throw new BacklogError(
        `${key}: "${rawVal}" starts a block but nothing is indented under it — ` +
        `the value would be empty, and a contract must not be frozen around an empty ${key}`);
    }
    return { value, next };
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const itemStart = line.match(/^(\s*)-\s+(\w+):\s*(.*)$/);
    if (itemStart && listKey === "items") {
      currentItem = {};
      const r = scalarAt(itemStart[3].trim(), itemStart[2], i, itemStart[1].length);
      currentItem[itemStart[2]] = r.value;
      i = r.next;
      root.items.push(currentItem);
      continue;
    }

    const kv = line.match(/^(\s*)(\w+):\s*(.*)$/);
    if (!kv) continue;

    const indent = kv[1].length;
    const key = kv[2];
    const val = kv[3].trim();

    if (indent === 0) {
      listKey = null;
      if (val === "" && key === "items") {
        root.items = [];
        listKey = "items";
      } else if (val === "") {
        root[key] = {};
      } else {
        const r = scalarAt(val, key, i, indent);
        root[key] = r.value;
        i = r.next;
      }
      continue;
    }

    if (listKey === "items" && currentItem && indent >= 4) {
      if (key === "depends") {
        currentItem.depends = parseInlineList(val);
      } else {
        const r = scalarAt(val, key, i, indent);
        currentItem[key] = r.value;
        i = r.next;
      }
    }
  }

  return root;
}

function parseInlineList(val) {
  const m = val.match(/^\[(.*)\]$/);
  if (!m) return val ? [unquote(val)] : [];
  if (!m[1].trim()) return [];
  return m[1].split(",").map((s) => unquote(s.trim())).filter(Boolean);
}

function unquote(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}
