// The app's UI: the layout, the thread list, the reader, and the state they share.

import { h } from "./dom.js";
import { renderEmailBody } from "./email-frame.js";
import { fetchThread, fetchThreadPage, updateEmails } from "./requests.js";

const PAGE_SIZE = 50;
const STATUS_MESSAGE_LIFETIME = 6000;

function isSignInRequired(error) {
  return error?.name === "SignInRequired";
}

/**
 * Creates the app's UI and mounts it in `root`.
 *
 * @param {Object} dependencies
 * @param {HTMLElement} dependencies.root
 * @param {Object} dependencies.host  the plugin host
 * @param {Object} dependencies.jmap  the JMAP client
 * @param {import("./config.js").Config} dependencies.config
 * @param {(event: KeyboardEvent) => void} dependencies.onFrameKeydown  hears keys pressed inside an email
 */
export function createApp({ root, host, jmap, config, onFrameKeydown }) {
  const title = h("h1", { class: "mm-title" });
  const menuButton = h("button", { class: "mm-menu-button", type: "button", "aria-expanded": "false", onClick: toggleSidebar }, "Menu");
  const commandsButton = h("button", { class: "mm-commands-button", type: "button", onClick: () => host.runCommand("palette") });
  const header = h(
    "header",
    { class: "mm-header" },
    menuButton,
    h("button", { class: "mm-back-button", type: "button", onClick: () => host.runCommand("close") }, "Back"),
    title,
    commandsButton,
  );
  const sidebar = h("nav", { class: "mm-sidebar", "aria-label": "Panels" });
  const list = h("ol", { class: "mm-list", role: "listbox", tabindex: "0", "aria-label": "Threads" });
  const listPane = h("section", { class: "mm-list-pane", "aria-label": "Threads" }, list);
  const reader = h("section", { class: "mm-reader", "aria-label": "Thread" });
  const main = h("div", { class: "mm-main" }, listPane, reader);
  const statusMessage = h("p", { class: "mm-status-message", role: "status", "aria-live": "polite" });
  const statusItems = h("ul", { class: "mm-status-items" });
  const element = h("div", { class: "mm-app" }, header, main, h("footer", { class: "mm-status" }, statusMessage, statusItems));

  let currentView = null;
  // The loaded rows, in list order: each the thread's list email and the thread.
  let rows = [];
  let total = 0;
  let selectedIndex = -1;
  let listProblem = null;
  let listGeneration = 0;
  // The open thread: {id, emailIds, emails}, emails oldest first.
  let openThread = null;
  let openGeneration = 0;
  let readerCleanup = [];
  let messageTimer = null;

  list.addEventListener("click", (event) => {
    const item = event.target.closest(".mm-item");
    if (!item || !list.contains(item)) {
      return;
    }
    const index = [...list.children].indexOf(item);
    select(index);
    showThread(rows[index].thread.id).catch((error) => host.report("Couldn't open the thread", error));
  });

  function toggleSidebar() {
    const open = element.classList.toggle("is-sidebar-open");
    menuButton.setAttribute("aria-expanded", String(open));
  }

  function closeSidebar() {
    element.classList.remove("is-sidebar-open");
    menuButton.setAttribute("aria-expanded", "false");
  }

  // ---------- The UI that plugins reach through mail.ui ----------

  const ui = {
    notify(text, { kind }) {
      clearTimeout(messageTimer);
      statusMessage.textContent = text;
      statusMessage.classList.toggle("is-error", kind === "error");
      if (kind !== "error") {
        messageTimer = setTimeout(() => {
          statusMessage.textContent = "";
        }, STATUS_MESSAGE_LIFETIME);
      }
    },
    setStatusItems(items) {
      statusItems.replaceChildren(...items.map((item) => h("li", { "data-status": item.key, "data-plugin": item.plugin }, item.text)));
    },
    setPanels(panels) {
      if (panels.length === 0) {
        sidebar.remove();
        element.classList.remove("has-panels");
        closeSidebar();
        return;
      }
      sidebar.replaceChildren(...panels.map(({ id, element: panel }) => h("section", { class: "mm-panel", "data-panel": id }, panel)));
      if (sidebar.parentNode !== main) {
        main.prepend(sidebar);
      }
      element.classList.add("has-panels");
    },
  };

  // ---------- The list ----------

  // Loads rows into the list. A failure is shown in the list pane rather than thrown.
  async function loadRows(position, limit, merge) {
    const generation = ++listGeneration;
    try {
      const result = await fetchThreadPage(jmap.request, currentView, position, limit);
      if (generation !== listGeneration) {
        return false;
      }
      merge(result.rows);
      total = result.total;
      listProblem = null;
    } catch (error) {
      if (generation !== listGeneration || isSignInRequired(error)) {
        return false;
      }
      listProblem = `Couldn't load the threads: ${error.message}`;
    }
    renderList();
    return true;
  }

  function itemId(row) {
    return `mm-thread-${row.thread.id}`;
  }

  function renderItem(index) {
    const row = rows[index];
    const selected = index === selectedIndex;
    const keywords = row.email.keywords ?? {};
    const states = [selected && "is-selected", !keywords.$seen && "is-unread", keywords.$flagged && "is-flagged"];
    return h(
      "li",
      {
        class: ["mm-item", ...states.filter(Boolean)].join(" "),
        id: itemId(row),
        role: "option",
        "data-thread-id": row.thread.id,
        "aria-selected": String(selected),
      },
      host.render("listRow", row.email, { thread: row.thread, selected }),
    );
  }

  function updateItem(index) {
    if (index >= 0 && index < rows.length) {
      list.children[index]?.replaceWith(renderItem(index));
    }
  }

  function renderList() {
    const scrollTop = listPane.scrollTop;
    list.replaceChildren(...rows.map((_, index) => renderItem(index)));
    const extras = [];
    if (rows.length < total) {
      extras.push(h("button", { class: "mm-more", type: "button", onClick: () => loadMore() }, "Show more"));
    }
    if (rows.length === 0 && listProblem === null) {
      extras.push(h("p", { class: "mm-empty" }, "No threads"));
    }
    if (listProblem !== null) {
      extras.push(h("div", { class: "mm-notice is-error" }, h("p", {}, listProblem)));
    }
    listPane.replaceChildren(list, ...extras);
    listPane.scrollTop = scrollTop;
    markSelected();
  }

  function markSelected() {
    const row = rows[selectedIndex];
    if (row) {
      list.setAttribute("aria-activedescendant", itemId(row));
    } else {
      list.removeAttribute("aria-activedescendant");
    }
  }

  function revealSelected() {
    list.children[selectedIndex]?.scrollIntoView({ block: "nearest" });
  }

  function select(index) {
    const previous = selectedIndex;
    selectedIndex = index;
    if (previous !== index) {
      updateItem(previous);
    }
    updateItem(index);
    markSelected();
    revealSelected();
  }

  async function move(step) {
    if (rows.length === 0) {
      return;
    }
    const index = Math.min(Math.max(selectedIndex + step, 0), rows.length - 1);
    if (index === selectedIndex) {
      return;
    }
    select(index);
    if (openThread) {
      await showThread(rows[index].thread.id);
    }
  }

  /**
   * Shows a view: closes the open thread, loads the view's first threads and selects the
   * first, without opening it.
   *
   * @param {string} id
   */
  async function showView(id) {
    const view = host.view(id);
    if (!view) {
      throw new Error(`There is no view "${id}".`);
    }
    currentView = view;
    title.textContent = view.title;
    closeSidebar();
    closeThread();
    rows = [];
    total = 0;
    selectedIndex = -1;
    listProblem = null;
    list.replaceChildren();
    listPane.replaceChildren(list);
    listPane.scrollTop = 0;
    const loaded = await loadRows(0, PAGE_SIZE, (fetched) => {
      rows = fetched;
      selectedIndex = fetched.length > 0 ? 0 : -1;
    });
    if (loaded) {
      revealSelected();
      await host.emit("view", { view: host.view(id) ?? view });
    }
  }

  async function loadMore() {
    await loadRows(rows.length, PAGE_SIZE, (fetched) => {
      const known = new Set(rows.map((row) => row.thread.id));
      rows = rows.concat(fetched.filter((row) => !known.has(row.thread.id)));
    });
  }

  /**
   * Reloads the current view's rows (as many as are loaded) and the open thread. The
   * selection stays on its thread, or on the same index if that thread is gone.
   */
  async function refresh() {
    const selectedId = rows[selectedIndex]?.thread.id;
    const previousIndex = selectedIndex;
    await loadRows(0, Math.max(PAGE_SIZE, rows.length), (fetched) => {
      rows = fetched;
      const kept = rows.findIndex((row) => row.thread.id === selectedId);
      selectedIndex = kept !== -1 ? kept : rows.length === 0 ? -1 : Math.min(Math.max(previousIndex, 0), rows.length - 1);
    });
    if (openThread) {
      await showThread(openThread.id, { keepScroll: true });
    }
  }

  // ---------- The reader ----------

  function clearReader() {
    for (const cleanup of readerCleanup) {
      cleanup();
    }
    readerCleanup = [];
  }

  /**
   * Closes the open thread, if any.
   */
  function closeThread() {
    openGeneration += 1;
    openThread = null;
    clearReader();
    reader.replaceChildren(h("p", { class: "mm-reader-empty" }, "No thread open"));
    element.classList.remove("is-reading");
  }

  async function markRead(emails) {
    const unread = emails.filter((email) => !email.keywords?.$seen);
    if (unread.length === 0) {
      return;
    }
    await updateEmails(jmap.request, Object.fromEntries(unread.map((email) => [email.id, { "keywords/$seen": true }])));
    const marked = new Set(unread.map((email) => email.id));
    for (const email of unread) {
      email.keywords = { ...email.keywords, $seen: true };
    }
    await host.loadMailboxes();
    rows.forEach((row, index) => {
      if (marked.has(row.email.id)) {
        row.email.keywords = { ...row.email.keywords, $seen: true };
        updateItem(index);
      }
    });
  }

  /**
   * Opens a thread: loads its emails, shows them oldest first, runs the open event, and
   * marks the unread ones read. Closes the reader if the thread no longer exists.
   *
   * @param {string} threadId
   * @param {{keepScroll?: boolean}} [options]
   */
  async function showThread(threadId, { keepScroll = false } = {}) {
    const generation = ++openGeneration;
    const loaded = await fetchThread(jmap.request, threadId);
    if (generation !== openGeneration) {
      return;
    }
    if (!loaded) {
      closeThread();
      return;
    }
    const { thread, emails } = loaded;
    const scrollTop = reader.scrollTop;

    clearReader();
    const cleanup = [];
    readerCleanup = cleanup;
    const current = () => generation === openGeneration;
    openThread = { id: thread.id, emailIds: thread.emailIds, emails };
    element.classList.add("is-reading");
    const index = rows.findIndex((row) => row.thread.id === thread.id);
    if (index !== -1 && index !== selectedIndex) {
      select(index);
    }

    const threadInfo = { id: thread.id, emailIds: thread.emailIds };
    reader.replaceChildren(h("h2", { class: "mm-thread-subject" }, emails.at(-1)?.subject || "(no subject)"));
    for (const email of emails) {
      const article = h("article", { class: "mm-email" }, host.render("emailHeader", email, { thread: threadInfo }));
      reader.append(article);
      const body = await renderEmailBody(email, {
        emit: host.emit,
        download: jmap.download,
        trackObjectUrl(url) {
          if (current()) {
            cleanup.push(() => URL.revokeObjectURL(url));
          } else {
            URL.revokeObjectURL(url);
          }
        },
        onKeydown: onFrameKeydown,
      });
      if (!current()) {
        body.dispose();
        return;
      }
      cleanup.push(body.dispose);
      const parts = (email.attachments ?? []).filter((part) => !body.inlinedPartIds.has(part.partId));
      article.append(body.frame, host.render("attachments", email, { thread: threadInfo, parts }));
      if (keepScroll) {
        // The reader is as tall as before only once the frames have loaded and been sized.
        body.loaded.then(() => {
          if (current()) {
            reader.scrollTop = scrollTop;
          }
        });
      }
    }

    await host.emit("open", { thread: { id: thread.id, emailIds: [...thread.emailIds] }, emails });
    if (current()) {
      await markRead(emails);
    }
  }

  // ---------- State for plugins and commands ----------

  function getState() {
    return {
      view: currentView ? structuredClone(currentView) : null,
      selectedThreadId: rows[selectedIndex]?.thread.id ?? null,
      openThreadId: openThread?.id ?? null,
    };
  }

  function commandContext() {
    let thread = null;
    if (openThread) {
      const row = rows.find((candidate) => candidate.thread.id === openThread.id);
      thread = { id: openThread.id, emailIds: [...openThread.emailIds], newest: row?.email ?? openThread.emails.at(-1) ?? null };
    } else if (rows[selectedIndex]) {
      const row = rows[selectedIndex];
      thread = { id: row.thread.id, emailIds: [...row.thread.emailIds], newest: row.email };
    }
    return { view: currentView ? structuredClone(currentView) : null, thread, open: openThread !== null };
  }

  /**
   * The view to start with: config.startView if a plugin registered it, else the inbox.
   */
  function startViewId() {
    return host.view(config.startView) ? config.startView : "inbox";
  }

  function updateCommandsButton() {
    const keys = host.shortcutsFor("palette");
    commandsButton.replaceChildren("Commands", ...(keys.length > 0 ? [" ", h("kbd", {}, keys[0])] : []));
  }

  async function restoreAfterReload() {
    const openId = openThread?.id;
    updateCommandsButton();
    await showView(currentView && host.view(currentView.id) ? currentView.id : startViewId());
    if (openId) {
      await showThread(openId);
    }
  }

  reader.append(h("p", { class: "mm-reader-empty" }, "No thread open"));
  root.replaceChildren(element);

  return {
    element,
    ui,
    showView,
    openThread: (threadId) => showThread(threadId),
    closeThread,
    refresh,
    getState,
    commandContext,
    restoreAfterReload,
    startViewId,
    updateCommandsButton,
    selectNext: () => move(1),
    selectPrevious: () => move(-1),
    hasThreads: () => rows.length > 0,
    hasMore: () => rows.length < total,
    loadMore,
  };
}
