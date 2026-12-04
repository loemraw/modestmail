import { test } from "node:test";
import assert from "node:assert/strict";
import { createCorePlugin } from "../../web/core/defaults.js";

// Runs the core plugin against a mail object that only records what it registers.
function registrations({ signOut }) {
  const commands = new Map();
  const shortcuts = new Map();
  const views = new Map();
  const mail = {
    h: () => ({}),
    mailbox: (role) => (role === "inbox" ? { id: "inbox-id", role: "inbox" } : undefined),
    registerCommand: (id, command) => commands.set(id, command),
    registerShortcut: (keys, commandId) => shortcuts.set(keys, commandId),
    registerView: (id, view) => views.set(id, view),
    setRenderer: () => {},
  };
  const core = {
    showCommands: () => {},
    hasThreads: () => true,
    hasMore: () => false,
    loadMore: async () => {},
    selectNext: async () => {},
    selectPrevious: async () => {},
    signOut,
  };
  createCorePlugin(core)(mail);
  return { commands, shortcuts, views };
}

test("the core registers the inbox view, its commands and its five shortcuts", () => {
  const { commands, shortcuts, views } = registrations({ signOut: async () => {} });
  assert.deepEqual(views.get("inbox"), { title: "Inbox", filter: { inMailbox: "inbox-id" } });
  assert.deepEqual(
    [...commands.keys()].sort(),
    ["close", "load-more", "mark-unread", "next", "open", "palette", "previous", "refresh", "reload", "sign-out", "trash"],
  );
  assert.deepEqual(Object.fromEntries(shortcuts), {
    "Mod+k": "palette",
    ArrowDown: "next",
    ArrowUp: "previous",
    Enter: "open",
    Escape: "close",
  });
});

test("with auth none there is no sign-out command", () => {
  const { commands } = registrations({ signOut: null });
  assert.equal(commands.has("sign-out"), false);
  assert.equal(commands.has("refresh"), true);
});
