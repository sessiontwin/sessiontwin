/**
 * People · Chat — Wave 4: sort, unread, analytics, ⌘K surface.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  sortChatRoster,
  filterChatRoster,
  threadIsUnread,
  recordChatAnalytics,
  getChatAnalytics,
  formatChatAnalytics,
  emptyChatAnalytics,
  markChatSeen,
  getChatSeenMap,
} from "../src/lib/employee-chat-quality.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const memory = new Map();
beforeEach(() => {
  memory.clear();
  globalThis.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => { memory.set(k, String(v)); },
    removeItem: (k) => { memory.delete(k); },
  };
});

describe("Employee Chat Wave 4 quality helpers", () => {
  it("sorts needs_you before unread before working", () => {
    const team = [
      { id: "a", name: "Ada", run_state: "idle" },
      { id: "b", name: "Blake", run_state: "working" },
      { id: "c", name: "Cara", needs_founder: true, run_state: "idle" },
    ];
    const sorted = sortChatRoster(team, { unreadKeys: new Set(["a"]) });
    assert.equal(sorted[0].id, "c");
    assert.equal(sorted[1].id, "a");
    assert.equal(sorted[2].id, "b");
  });

  it("filters roster by query", () => {
    const team = [
      { id: "1", name: "Sarah", role: "Engineer", mission: "Auth" },
      { id: "2", name: "Maya", role: "Design", mission: "Brand" },
    ];
    assert.equal(filterChatRoster(team, "auth").length, 1);
    assert.equal(filterChatRoster(team, "auth")[0].id, "1");
  });

  it("detects unread from employee message timestamps", () => {
    assert.equal(threadIsUnread([], null), false);
    assert.equal(threadIsUnread([{ role: "employee", text: "hi" }], null), false);
    assert.equal(threadIsUnread([
      { role: "employee", text: "hi", created_at: "2026-08-12T12:00:00.000Z" },
    ], null), true);
    assert.equal(threadIsUnread([
      { role: "employee", text: "hi", created_at: "2026-08-12T12:00:00.000Z" },
    ], "2026-08-12T13:00:00.000Z"), false);
  });

  it("records local analytics and formats refuse rate", () => {
    assert.deepEqual(getChatAnalytics("ws-1"), emptyChatAnalytics());
    recordChatAnalytics("ws-1", { status: "applied", instruct: true });
    recordChatAnalytics("ws-1", { status: "refused" });
    const stats = getChatAnalytics("ws-1");
    assert.equal(stats.sends, 2);
    assert.equal(stats.applied, 1);
    assert.equal(stats.refused, 1);
    assert.equal(stats.instruct, 1);
    assert.match(formatChatAnalytics(stats), /50% applied/);
    assert.match(formatChatAnalytics(stats), /50% refused/);
  });

  it("persists last-seen map per workspace", () => {
    markChatSeen("ws-1", "sarah", "2026-08-12T10:00:00.000Z");
    assert.equal(getChatSeenMap("ws-1").sarah, "2026-08-12T10:00:00.000Z");
    assert.deepEqual(getChatSeenMap("ws-2"), {});
  });
});

describe("Employee Chat Wave 4 product surface", () => {
  it("OS wires ⌘K person picker", () => {
    const os = read("src/pages/OS.runtime.jsx");
    assert.match(os, /EmployeeChatPersonPicker/);
    assert.match(os, /metaKey \|\| e\.ctrlKey/);
    assert.match(os, /setChatPickerOpen\(true\)/);
    assert.match(os, /onFindPerson/);
  });

  it("EmployeeChatView exposes roster a11y + analytics + find", () => {
    const src = read("src/components/os/views/EmployeeChatView.jsx");
    assert.match(src, /role="listbox"/);
    assert.match(src, /aria-selected/);
    assert.match(src, /employee-chat-skip/);
    assert.match(src, /recordChatAnalytics/);
    assert.match(src, /sortChatRoster/);
    assert.match(src, /onFindPerson/);
  });

  it("picker is a modal dialog with keyboard navigation hooks", () => {
    const src = read("src/components/os/EmployeeChatPersonPicker.jsx");
    assert.match(src, /role="dialog"/);
    assert.match(src, /aria-modal/);
    assert.match(src, /ArrowDown/);
    assert.match(src, /Escape/);
  });
});
