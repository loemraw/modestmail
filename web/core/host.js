// The plugin host: the registries plugins fill, the events they hear, and the `mail` object
// each plugin is given. The built-in plugin "core" loads first, through the same API.

import { SignInRequired } from "./auth.js";
import { normaliseShortcut, shortcutsByCommand } from "./keys.js";
import { fetchMailboxes } from "./requests.js";

const RENDERER_NAMES = ["listRow", "emailHeader", "attachments"];
const DEFAULT_SORT = [{ property: "receivedAt", isAscending: false }];

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) {
      deepFreeze(inner);
    }
  }
  return value;
}

function viewCopy(view) {
  return structuredClone({ id: view.id, title: view.title, filter: view.filter, sort: view.sort });
}

/**
 * Creates the plugin host. Call attach() with the app and its UI before loading plugins.
 *
 * @param {Object} dependencies
 * @param {import("./config.js").Config} dependencies.config
 * @param {{session: Object, accountId: string, request: Function, download: Function}} dependencies.jmap
 * @param {(mail: Object) => any} dependencies.corePlugin  the built-in plugin, loaded first as "core"
 * @param {(url: string) => Promise<{default: Function}>} dependencies.importPlugin
 * @param {() => Promise<void>} dependencies.reloadThemes  re-adds the themes' stylesheets
 * @param {Storage} dependencies.storage  where plugins' storage lives
 * @param {Function} dependencies.h  the element helper given to plugins as mail.h
 * @param {boolean} dependencies.apple  whether Mod means Meta
 * @param {{error: Function, info: Function}} [dependencies.log]
 * @param {() => number} [dependencies.now]
 */
export function createHost({ config, jmap, corePlugin, importPlugin, reloadThemes, storage, h, apple, log = console, now = Date.now }) {
  const frozenConfig = deepFreeze(structuredClone(config));
  const commands = new Map();
  const shortcuts = new Map();
  const views = new Map();
  const renderers = new Map();
  const panels = new Map();
  const statusItems = new Map();
  let handlers = [];
  let mailboxes = [];
  let app = null;
  let ui = null;

  /**
   * @param {Object} parts
   * @param {Object} parts.app  getState, commandContext, showView, openThread, closeThread,
   *   refresh, restoreAfterReload
   * @param {Object} parts.ui   notify, setStatusItems, setPanels, prompt, choose
   */
  function attach(parts) {
    app = parts.app;
    ui = parts.ui;
  }

  function report(message, error) {
    if (error instanceof SignInRequired) {
      return;
    }
    const text = `${message}: ${error?.message ?? String(error)}`;
    log.error(text, error);
    ui.notify(text, { kind: "error" });
  }

  /**
   * Runs an event's handlers in the order they were registered, one at a time. A handler
   * that throws is reported and the rest still run.
   *
   * @param {string} event
   * @param {Object} payload  given to every handler; handlers may change it
   */
  async function emit(event, payload) {
    for (const entry of handlers.filter((handler) => handler.event === event)) {
      if (entry.removed) {
        continue;
      }
      try {
        await entry.handler(payload);
      } catch (error) {
        report(`Plugin "${entry.plugin}" failed handling "${event}"`, error);
      }
    }
  }

  function passes(id, command, ctx) {
    if (!command.when) {
      return true;
    }
    try {
      return Boolean(command.when(ctx));
    } catch (error) {
      report(`Plugin "${command.plugin}" failed checking whether "${id}" applies`, error);
      return false;
    }
  }

  /**
   * Runs a command if it exists and its `when` passes. Says whether it ran; errors from the
   * run are reported, not thrown.
   *
   * @param {string} id
   * @returns {boolean}
   */
  function runCommand(id) {
    const command = commands.get(id);
    if (!command) {
      return false;
    }
    const ctx = app.commandContext();
    if (!passes(id, command, ctx)) {
      return false;
    }
    const failed = (error) => report(`"${command.title}" failed (plugin "${command.plugin}")`, error);
    try {
      Promise.resolve(command.run(ctx)).catch(failed);
    } catch (error) {
      failed(error);
    }
    return true;
  }

  /**
   * The commands whose `when` passes now, sorted by title, each with its shortcuts.
   *
   * @returns {{id: string, title: string, keys: string[]}[]}
   */
  function availableCommands() {
    const ctx = app.commandContext();
    const keysByCommand = shortcutsByCommand(shortcuts);
    return [...commands]
      .filter(([id, command]) => passes(id, command, ctx))
      .map(([id, command]) => ({ id, title: command.title, keys: keysByCommand.get(id) ?? [] }))
      .sort((first, second) => first.title.localeCompare(second.title));
  }

  /**
   * @param {string} commandId
   * @returns {string[]} the command's shortcuts, normalised
   */
  function shortcutsFor(commandId) {
    return shortcutsByCommand(shortcuts).get(commandId) ?? [];
  }

  /**
   * Draws `data` with the renderer `name`. If a plugin's renderer throws, it is reported and
   * the renderer it replaced draws instead.
   *
   * @param {string} name
   * @param {any} data
   * @param {Object} ctx
   * @returns {HTMLElement}
   */
  function render(name, data, ctx) {
    for (let entry = renderers.get(name); entry; entry = entry.previous) {
      try {
        return entry.call(data, ctx);
      } catch (error) {
        report(`Plugin "${entry.plugin}" failed rendering ${name}`, error);
      }
    }
    return h("div");
  }

  function showPanels() {
    ui.setPanels([...panels].map(([id, element]) => ({ id, element })));
  }

  function showStatusItems() {
    ui.setStatusItems([...statusItems.values()]);
  }

  function createStorage(name) {
    const prefix = `modestmail:plugin:${name}:`;
    return Object.freeze({
      get(key) {
        const text = storage.getItem(prefix + key);
        return text === null ? undefined : JSON.parse(text);
      },
      set(key, value) {
        storage.setItem(prefix + key, JSON.stringify(value));
      },
      remove(key) {
        storage.removeItem(prefix + key);
      },
    });
  }

  function createApi(name) {
    function on(event, handler) {
      if (typeof handler !== "function") {
        throw new TypeError(`mail.on("${event}"): the handler must be a function.`);
      }
      const entry = { event, handler, plugin: name, removed: false };
      handlers.push(entry);
      return function off() {
        entry.removed = true;
        handlers = handlers.filter((other) => other !== entry);
      };
    }

    function pluginEmit(event, payload) {
      if (typeof event !== "string" || !event.includes(":")) {
        throw new Error(`mail.emit("${event}"): a plugin's event name must contain ":", such as "${name}:changed".`);
      }
      return emit(event, payload);
    }

    function registerCommand(id, { title, run, when } = {}) {
      if (typeof id !== "string" || id === "" || typeof title !== "string" || typeof run !== "function") {
        throw new TypeError("mail.registerCommand(id, {title, run, when}) needs an id, a title and a run function.");
      }
      if (when !== undefined && typeof when !== "function") {
        throw new TypeError(`mail.registerCommand("${id}"): when must be a function.`);
      }
      const earlier = commands.get(id);
      if (earlier) {
        log.info(`Command "${id}" from plugin "${earlier.plugin}" is replaced by plugin "${name}".`);
      }
      commands.set(id, { title, run, when, plugin: name });
    }

    function registerShortcut(keys, commandId) {
      if (typeof commandId !== "string") {
        throw new TypeError("mail.registerShortcut(keys, commandId) needs a command id.");
      }
      shortcuts.set(normaliseShortcut(keys, { apple }), { commandId, plugin: name });
    }

    function registerView(id, { title, filter, sort } = {}) {
      if (typeof id !== "string" || id === "" || typeof title !== "string" || filter === null || typeof filter !== "object") {
        throw new TypeError("mail.registerView(id, {title, filter, sort}) needs an id, a title and a filter object.");
      }
      if (sort !== undefined && !Array.isArray(sort)) {
        throw new TypeError(`mail.registerView("${id}"): sort must be an array.`);
      }
      views.set(id, { id, title, filter, sort: sort ?? DEFAULT_SORT, plugin: name });
      commands.set(`view:${id}`, { title: `Go to ${title}`, run: () => app.showView(id), plugin: name });
    }

    function setRenderer(rendererName, renderer) {
      if (!RENDERER_NAMES.includes(rendererName)) {
        throw new Error(`mail.setRenderer: there is no renderer "${rendererName}"; the renderers are ${RENDERER_NAMES.join(", ")}.`);
      }
      if (typeof renderer !== "function") {
        throw new TypeError(`mail.setRenderer("${rendererName}"): the renderer must be a function.`);
      }
      const previous = renderers.get(rendererName);
      renderers.set(rendererName, {
        plugin: name,
        previous,
        call: (data, ctx) => renderer(data, ctx, previous?.call),
      });
    }

    function notify(text, { kind = "info" } = {}) {
      ui.notify(String(text), { kind: kind === "error" ? "error" : "info" });
    }

    function setStatus(key, text) {
      const id = `${name}:${key}`;
      if (text === null || text === undefined) {
        statusItems.delete(id);
      } else {
        statusItems.set(id, { key, plugin: name, text: String(text) });
      }
      showStatusItems();
    }

    function setPanel(id, element) {
      if (element === null || element === undefined) {
        panels.delete(id);
      } else {
        panels.set(id, element);
      }
      showPanels();
    }

    return Object.freeze({
      name,
      config: frozenConfig,
      get session() {
        return jmap.session;
      },
      get accountId() {
        return jmap.accountId;
      },
      get mailboxes() {
        return mailboxes;
      },
      get state() {
        return app.getState();
      },
      storage: createStorage(name),
      jmap: (methodCalls, options) => jmap.request(methodCalls, options),
      download: (blobId, details) => jmap.download(blobId, details),
      mailbox: (role) => mailboxes.find((mailbox) => mailbox.role === role),
      on,
      emit: pluginEmit,
      registerCommand,
      registerShortcut,
      registerView,
      setRenderer,
      showView: (id) => app.showView(id),
      openThread: (threadId) => app.openThread(threadId),
      closeThread: () => app.closeThread(),
      refresh: async () => {
        await loadMailboxes();
        await app.refresh();
      },
      reload: () => reload(),
      h,
      ui: Object.freeze({
        notify,
        setStatus,
        prompt: (options) => ui.prompt(options),
        choose: (options) => ui.choose(options),
        setPanel,
      }),
    });
  }

  async function runFactory(name, factory, options) {
    try {
      await factory(createApi(name), options);
    } catch (error) {
      report(`Plugin "${name}" failed to load`, error);
    }
  }

  /**
   * Runs the core plugin, then imports and runs each plugin in config order. A plugin that
   * fails is reported and the rest still load.
   *
   * @param {number} [version]  added to each plugin's URL as ?v= to bypass the module cache
   */
  async function loadPlugins(version) {
    await runFactory("core", corePlugin, {});
    for (const plugin of frozenConfig.plugins) {
      let factory;
      try {
        const url = new URL(plugin.src);
        if (version !== undefined) {
          url.searchParams.set("v", String(version));
        }
        const module = await importPlugin(url.href);
        if (typeof module.default !== "function") {
          throw new Error("its default export isn't a function");
        }
        factory = module.default;
      } catch (error) {
        report(`Plugin "${plugin.name}" failed to load`, error);
        continue;
      }
      await runFactory(plugin.name, factory, plugin.options);
    }
  }

  function clearRegistries() {
    commands.clear();
    shortcuts.clear();
    views.clear();
    renderers.clear();
    panels.clear();
    statusItems.clear();
    for (const entry of handlers) {
      entry.removed = true;
    }
    handlers = [];
    showPanels();
    showStatusItems();
  }

  /**
   * Fetches the mailboxes afresh, then emits the mailboxes event.
   */
  async function loadMailboxes() {
    mailboxes = await fetchMailboxes(jmap.request);
    await emit("mailboxes", { mailboxes });
  }

  /**
   * Unloads every plugin, re-adds the themes, loads the core and the plugins afresh, and
   * reloads the mailboxes.
   */
  async function reload() {
    await emit("unload", {});
    clearRegistries();
    await reloadThemes();
    await loadPlugins(now());
    try {
      await loadMailboxes();
    } catch (error) {
      report("Couldn't reload the folders", error);
    }
    await app.restoreAfterReload();
    await emit("ready", {});
  }

  return {
    attach,
    loadPlugins: () => loadPlugins(),
    reload,
    emit,
    runCommand,
    availableCommands,
    shortcutsFor,
    render,
    report,
    get shortcuts() {
      return shortcuts;
    },
    /** @returns {{id, title, filter, sort}|undefined} a copy of the view */
    view(id) {
      const view = views.get(id);
      return view ? viewCopy(view) : undefined;
    },
    get mailboxes() {
      return mailboxes;
    },
    loadMailboxes,
    mailbox: (role) => mailboxes.find((mailbox) => mailbox.role === role),
  };
}
