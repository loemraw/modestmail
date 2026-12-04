import { test } from "node:test";
import assert from "node:assert/strict";
import { createHost } from "../../web/core/host.js";

const BASE = "https://mail.example.test/plugins";

function memoryStorage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

// A host over fakes. `plugins` maps a plugin's file name to its factory; a name mapped to
// null fails to import. The server answers Mailbox/get with `mailboxes`.
function setup({ plugins = {}, corePlugin = () => {}, ctx = { view: null, thread: null, open: false }, mailboxes = [] } = {}) {
  const record = { notes: [], errors: [], infos: [], panels: [], statusItems: [], shown: [], imports: [], themeReloads: 0, restores: 0, refreshes: 0 };
  const storage = memoryStorage();
  const config = {
    server: "https://mail.example.test",
    clientId: null,
    scope: null,
    themes: [],
    plugins: Object.keys(plugins).map((name) => ({ src: `${BASE}/${name}.js`, options: { from: name }, name })),
    startView: "inbox",
    auth: "oauth",
  };
  const host = createHost({
    config,
    jmap: {
      session: { state: "s1" },
      accountId: "a1",
      request: async (calls) => calls.map(([name, args, id]) => (name === "Mailbox/get" ? [name, { list: mailboxes }, id] : [name, args, id])),
      download: async () => "blob",
    },
    corePlugin,
    async importPlugin(url) {
      record.imports.push(url);
      const name = new URL(url).pathname.split("/").pop().replace(/\.js$/, "");
      if (plugins[name] === null) {
        throw new Error(`Cannot find module ${url}`);
      }
      return { default: plugins[name] };
    },
    async reloadThemes() {
      record.themeReloads += 1;
    },
    storage,
    h: (tag, props, ...children) => ({ tag, props, children }),
    apple: false,
    log: { error: (text) => record.errors.push(text), info: (text) => record.infos.push(text) },
    now: () => 1234,
  });
  host.attach({
    app: {
      getState: () => ({ view: ctx.view, selectedThreadId: null, openThreadId: null }),
      commandContext: () => ctx,
      showView: async (id) => record.shown.push(id),
      openThread: async () => {},
      closeThread: () => {},
      refresh: async () => {
        record.refreshes += 1;
      },
      restoreAfterReload: async () => {
        record.restores += 1;
      },
    },
    ui: {
      notify: (text, options) => record.notes.push({ text, ...options }),
      setPanels: (panels) => record.panels.push(panels),
      setStatusItems: (items) => record.statusItems.push(items),
      prompt: async () => null,
      choose: async () => null,
    },
  });
  return { host, record, storage };
}

test("each plugin gets its own mail object, named after it, after the core", async () => {
  const seen = [];
  const { host } = setup({
    corePlugin: (mail) => seen.push(mail),
    plugins: { folders: (mail, options) => seen.push(mail, options), search: (mail) => seen.push(mail) },
  });
  await host.loadPlugins();
  const [core, folders, options, search] = seen;
  assert.deepEqual([core.name, folders.name, search.name], ["core", "folders", "search"]);
  assert.notEqual(folders, search);
  assert.deepEqual(options, { from: "folders" });
  assert.equal(folders.accountId, "a1");
  assert.equal(folders.config.server, "https://mail.example.test");
  assert.throws(() => {
    folders.config.server = "changed";
  });
});

test("a later command with the same id replaces the earlier one, and says so", async () => {
  const ran = [];
  const { host, record } = setup({
    corePlugin: (mail) => mail.registerCommand("refresh", { title: "Refresh", run: () => ran.push("core") }),
    plugins: { mine: (mail) => mail.registerCommand("refresh", { title: "Refresh all", run: () => ran.push("mine") }) },
  });
  await host.loadPlugins();
  assert.equal(host.runCommand("refresh"), true);
  assert.deepEqual(ran, ["mine"]);
  assert.match(record.infos.join("\n"), /"refresh" from plugin "core" is replaced by plugin "mine"/);
  assert.deepEqual(
    host.availableCommands().map((command) => command.title),
    ["Refresh all"],
  );
});

test("a command whose when fails doesn't run or show", async () => {
  const ran = [];
  const { host } = setup({
    corePlugin(mail) {
      mail.registerCommand("open", { title: "Open thread", when: (ctx) => ctx.thread !== null, run: () => ran.push("open") });
      mail.registerCommand("palette", { title: "Show all commands", run: () => {} });
    },
  });
  await host.loadPlugins();
  assert.equal(host.runCommand("open"), false);
  assert.equal(host.runCommand("missing"), false);
  assert.deepEqual(ran, []);
  assert.deepEqual(
    host.availableCommands().map((command) => command.id),
    ["palette"],
  );
});

test("available commands are sorted by title and carry their shortcuts", async () => {
  const { host } = setup({
    corePlugin(mail) {
      mail.registerCommand("zeta", { title: "Zeta", run: () => {} });
      mail.registerCommand("alpha", { title: "Alpha", run: () => {} });
      mail.registerShortcut("Mod+k", "alpha");
      mail.registerShortcut("a", "alpha");
    },
  });
  await host.loadPlugins();
  assert.deepEqual(host.availableCommands(), [
    { id: "alpha", title: "Alpha", keys: ["Ctrl+k", "a"] },
    { id: "zeta", title: "Zeta", keys: [] },
  ]);
  assert.deepEqual(host.shortcutsFor("alpha"), ["Ctrl+k", "a"]);
});

test("a later shortcut with the same keys replaces the earlier one", async () => {
  const { host } = setup({
    corePlugin: (mail) => mail.registerShortcut("Shift+U", "close"),
    plugins: { mine: (mail) => mail.registerShortcut("shift+u", "mark-unread") },
  });
  await host.loadPlugins();
  assert.deepEqual([...host.shortcuts], [["Shift+u", { commandId: "mark-unread", plugin: "mine" }]]);
});

test("registering a view again replaces it, with a default sort and a Go to command", async () => {
  const { host, record } = setup({
    plugins: {
      search(mail) {
        mail.registerView("search", { title: "Search: one", filter: { text: "one" } });
        mail.registerView("search", { title: "Search: two", filter: { text: "two" } });
      },
    },
  });
  await host.loadPlugins();
  assert.deepEqual(host.view("search"), {
    id: "search",
    title: "Search: two",
    filter: { text: "two" },
    sort: [{ property: "receivedAt", isAscending: false }],
  });
  assert.deepEqual(host.availableCommands(), [{ id: "view:search", title: "Go to Search: two", keys: [] }]);
  host.runCommand("view:search");
  assert.deepEqual(record.shown, ["search"]);
  assert.equal(record.infos.length, 0);
});

test("on returns an off that removes the handler", async () => {
  const heard = [];
  let off;
  const { host } = setup({
    corePlugin(mail) {
      off = mail.on("view", (payload) => heard.push(payload.view));
    },
  });
  await host.loadPlugins();
  await host.emit("view", { view: "first" });
  off();
  await host.emit("view", { view: "second" });
  assert.deepEqual(heard, ["first"]);
});

test("handlers run in registration order, each awaited before the next", async () => {
  const order = [];
  const { host } = setup({
    corePlugin: (mail) =>
      mail.on("open", async () => {
        order.push("core starts");
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push("core ends");
      }),
    plugins: { first: (mail) => mail.on("open", () => order.push("first")), second: (mail) => mail.on("open", () => order.push("second")) },
  });
  await host.loadPlugins();
  await host.emit("open", {});
  assert.deepEqual(order, ["core starts", "core ends", "first", "second"]);
});

test("handlers share the payload, so a render handler can allow remote images", async () => {
  const { host } = setup({
    plugins: {
      images: (mail) =>
        mail.on("render", (event) => {
          event.allowRemoteImages = true;
        }),
    },
  });
  await host.loadPlugins();
  const event = { email: {}, document: {}, allowRemoteImages: false };
  await host.emit("render", event);
  assert.equal(event.allowRemoteImages, true);
});

test("a handler that throws is reported and the rest still run", async () => {
  const heard = [];
  const { host, record } = setup({
    plugins: {
      broken: (mail) =>
        mail.on("ready", () => {
          throw new Error("boom");
        }),
      working: (mail) => mail.on("ready", () => heard.push("working")),
    },
  });
  await host.loadPlugins();
  await host.emit("ready", {});
  assert.deepEqual(heard, ["working"]);
  assert.equal(record.notes.length, 1);
  assert.equal(record.notes[0].kind, "error");
  assert.match(record.notes[0].text, /Plugin "broken" failed handling "ready": boom/);
  assert.equal(record.errors.length, 1);
});

test("a plugin's own events need a name with a colon", async () => {
  const heard = [];
  const { host } = setup({
    plugins: {
      mine(mail) {
        mail.on("mine:changed", (payload) => heard.push(payload));
        assert.throws(() => mail.emit("changed", {}), /must contain ":"/);
        return mail.emit("mine:changed", { count: 2 });
      },
    },
  });
  await host.loadPlugins();
  assert.deepEqual(heard, [{ count: 2 }]);
});

test("setRenderer hands the renderer it replaces to the new one", async () => {
  const { host } = setup({
    corePlugin: (mail) => mail.setRenderer("listRow", (email) => mail.h("div", {}, email.subject)),
    plugins: {
      badge: (mail) =>
        mail.setRenderer("listRow", (email, ctx, previous) => mail.h("div", { class: "badged" }, previous(email, ctx))),
    },
  });
  await host.loadPlugins();
  assert.deepEqual(host.render("listRow", { subject: "Hello" }, { thread: null, selected: false }), {
    tag: "div",
    props: { class: "badged" },
    children: [{ tag: "div", props: {}, children: ["Hello"] }],
  });
});

test("setRenderer refuses an unknown renderer name", async () => {
  const { host, record } = setup({ corePlugin: (mail) => mail.setRenderer("sidebar", () => null) });
  await host.loadPlugins();
  assert.match(record.notes[0].text, /Plugin "core" failed to load: .*no renderer "sidebar"/);
});

test("a renderer that throws is reported and the one it replaced draws instead", async () => {
  const { host, record } = setup({
    corePlugin: (mail) => mail.setRenderer("emailHeader", () => "core header"),
    plugins: {
      broken: (mail) =>
        mail.setRenderer("emailHeader", () => {
          throw new Error("bad header");
        }),
    },
  });
  await host.loadPlugins();
  assert.equal(host.render("emailHeader", {}, {}), "core header");
  assert.match(record.notes[0].text, /Plugin "broken" failed rendering emailHeader: bad header/);
});

test("each plugin's storage is JSON under its own prefix", async () => {
  let first;
  let second;
  const { host, storage } = setup({
    plugins: {
      first(mail) {
        first = mail.storage;
      },
      second(mail) {
        second = mail.storage;
      },
    },
  });
  await host.loadPlugins();
  first.set("senders", ["a@example.com"]);
  second.set("senders", ["b@example.com"]);
  assert.equal(storage.getItem("modestmail:plugin:first:senders"), '["a@example.com"]');
  assert.deepEqual(first.get("senders"), ["a@example.com"]);
  assert.deepEqual(second.get("senders"), ["b@example.com"]);
  assert.equal(first.get("missing"), undefined);
  first.remove("senders");
  assert.equal(first.get("senders"), undefined);
  assert.deepEqual(second.get("senders"), ["b@example.com"]);
});

test("a plugin that fails to import or to run is reported and the others still load", async () => {
  const loaded = [];
  const { host, record } = setup({
    plugins: {
      missing: null,
      throws() {
        throw new Error("factory broke");
      },
      fine: () => loaded.push("fine"),
    },
  });
  await host.loadPlugins();
  assert.deepEqual(loaded, ["fine"]);
  assert.deepEqual(
    record.notes.map((note) => note.kind),
    ["error", "error"],
  );
  assert.match(record.notes[0].text, /Plugin "missing" failed to load: Cannot find module/);
  assert.match(record.notes[1].text, /Plugin "throws" failed to load: factory broke/);
  assert.equal(record.errors.length, 2);
});

test("panels and status items reach the UI in registration order", async () => {
  const { host, record } = setup({
    plugins: {
      mine(mail) {
        mail.ui.setPanel("folders", "folders panel");
        mail.ui.setPanel("tags", "tags panel");
        mail.ui.setPanel("folders", null);
        mail.ui.setStatus("sync", "Synced");
      },
    },
  });
  await host.loadPlugins();
  assert.deepEqual(record.panels.at(-1), [{ id: "tags", element: "tags panel" }]);
  assert.deepEqual(record.statusItems.at(-1), [{ key: "sync", plugin: "mine", text: "Synced" }]);
});

test("reload unloads, clears every registry, re-adds the themes and runs the plugins again", async () => {
  const runs = [];
  const order = [];
  let firstMail;
  const { host, record } = setup({
    corePlugin(mail) {
      runs.push("core");
      mail.registerCommand("refresh", { title: "Refresh", run: () => {} });
    },
    plugins: {
      mine(mail) {
        runs.push("mine");
        firstMail ??= mail;
        if (runs.filter((run) => run === "mine").length === 1) {
          mail.registerCommand("once", { title: "Only the first time", run: () => {} });
          mail.registerView("search", { title: "Search", filter: {} });
          mail.registerShortcut("x", "once");
          mail.ui.setPanel("p", "panel");
          mail.ui.setStatus("s", "status");
          mail.on("unload", () => order.push("unload"));
        }
        mail.on("ready", () => order.push("ready"));
      },
    },
  });
  await host.loadPlugins();
  await firstMail.reload();

  assert.deepEqual(runs, ["core", "mine", "core", "mine"]);
  assert.deepEqual(order, ["unload", "ready"]);
  assert.deepEqual(
    host.availableCommands().map((command) => command.id),
    ["refresh"],
  );
  assert.equal(host.view("search"), undefined);
  assert.equal(host.shortcuts.size, 0);
  assert.deepEqual(record.panels.at(-1), []);
  assert.deepEqual(record.statusItems.at(-1), []);
  assert.equal(record.themeReloads, 1);
  assert.equal(record.restores, 1);
  assert.deepEqual(record.imports, [`${BASE}/mine.js`, `${BASE}/mine.js?v=1234`]);
});

test("refresh reloads the mailboxes and emits mailboxes before refreshing the list", async () => {
  const inbox = { id: "m1", name: "Inbox", role: "inbox", unreadThreads: 2 };
  const heard = [];
  let mail;
  const { host, record } = setup({
    mailboxes: [inbox],
    plugins: {
      mine(given) {
        mail = given;
        mail.on("mailboxes", ({ mailboxes }) => heard.push({ mailboxes, refreshes: record.refreshes }));
      },
    },
  });
  await host.loadPlugins();
  await mail.refresh();

  assert.deepEqual(heard, [{ mailboxes: [inbox], refreshes: 0 }]);
  assert.deepEqual(mail.mailboxes, [inbox]);
  assert.equal(mail.mailbox("inbox"), inbox);
  assert.equal(record.refreshes, 1);
});

test("reload emits mailboxes to the plugins it has just loaded again", async () => {
  const heard = [];
  let mail;
  const { host } = setup({
    mailboxes: [{ id: "m1", name: "Inbox", role: "inbox" }],
    plugins: {
      mine(given) {
        mail = given;
        mail.on("mailboxes", () => heard.push("mailboxes"));
        mail.on("ready", () => heard.push("ready"));
      },
    },
  });
  await host.loadPlugins();
  await mail.reload();

  assert.deepEqual(heard, ["mailboxes", "ready"]);
});
