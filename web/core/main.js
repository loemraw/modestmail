// The boot sequence: config, then themes, then the JMAP session, then the app's frame and the Inbox.
// When the page can't start, a screen says why.

import { DEFAULT_THEME, loadConfig } from "./config.js";
import { h } from "./dom.js";
import { createRequester, fetchSession, RequestRefused } from "./jmap.js";
import { fetchThreadPage, findInbox, formatRowDate, PAGE_SIZE } from "./threads.js";

const root = document.getElementById("app");

function showScreen({ title, message, label, action }) {
  root.replaceChildren(
    h(
      "main",
      { class: "mm-screen" },
      h("h1", {}, title),
      h("p", {}, message),
      h("button", { type: "button", onClick: action }, label),
    ),
  );
}

function showConnectionProblem(error) {
  if (error instanceof RequestRefused) {
    showScreen({
      title: "The mail server refused the request",
      message: "Reload the page, and sign in to the site again if it asks. If this keeps happening, the credentials the site adds for the mail server are wrong or missing.",
      label: "Try again",
      action: () => location.reload(),
    });
    return;
  }
  showScreen({ title: "Couldn't connect to the mail server", message: error.message, label: "Try again", action: () => location.reload() });
}

// The themes' stylesheets, added after core.css in config order.
function loadThemes(urls) {
  const links = urls.map((href) => h("link", { rel: "stylesheet", href }));
  const loaded = links.map(
    (link) =>
      new Promise((resolve) => {
        link.addEventListener("load", resolve);
        link.addEventListener("error", resolve);
      }),
  );
  document.head.append(...links);
  return Promise.all(loaded);
}

function showFrame(session) {
  root.replaceChildren(
    h(
      "div",
      { class: "mm-app" },
      h(
        "header",
        { class: "mm-header" },
        h("h1", { class: "mm-title" }, "modestmail"),
        h("p", { class: "mm-account" }, session.username),
      ),
      h(
        "div",
        { class: "mm-main" },
        h("section", { class: "mm-list-pane", "aria-label": "Threads" }),
        h("section", { class: "mm-reader", "aria-label": "Thread" }),
      ),
    ),
  );
}

function listPane() {
  return root.querySelector(".mm-list-pane");
}

function buildRow(row) {
  return h(
    "li",
    { class: row.unread ? "mm-item is-unread" : "mm-item", "data-thread-id": row.threadId },
    h("span", { class: "mm-row-from" }, row.from),
    row.count > 1 && h("span", { class: "mm-row-count" }, String(row.count)),
    h("time", { class: "mm-row-date", datetime: row.receivedAt }, formatRowDate(row.receivedAt)),
    h("span", { class: "mm-row-subject" }, row.subject),
    h("span", { class: "mm-row-preview" }, row.preview),
  );
}

// Below the list: the button while there are more threads to load and the server allows asking
// for more; otherwise, if threads are left out, a note saying so.
function updateListEnd(inbox, page, limit, button) {
  const pane = listPane();
  const hasMore = page.ids.length < page.total;
  const canAskForMore = limit < inbox.maxObjectsInGet;
  pane.querySelector(".mm-list-limit")?.remove();
  if (hasMore && canAskForMore) {
    if (!button.isConnected) {
      pane.append(button);
    }
    return;
  }
  button.remove();
  if (hasMore) {
    pane.append(h("p", { class: "mm-list-limit" }, `Showing the newest ${inbox.maxObjectsInGet} threads.`));
  }
}

async function loadMore(inbox, state, list, button) {
  if (button.getAttribute("aria-disabled") === "true") {
    return;
  }
  button.setAttribute("aria-disabled", "true");
  try {
    const limit = Math.min(state.limit + PAGE_SIZE, inbox.maxObjectsInGet);
    const page = await fetchThreadPage(inbox.request, { mailboxId: inbox.mailboxId, limit });
    state.limit = limit;
    if (page.total === 0) {
      showList(inbox, page, limit);
      return;
    }
    list.replaceChildren(...page.rows.map(buildRow));
    button.removeAttribute("aria-disabled");
    updateListEnd(inbox, page, limit, button);
  } catch (error) {
    showConnectionProblem(error);
  }
}

function showList(inbox, page, limit) {
  const pane = listPane();
  pane.replaceChildren(h("h2", { class: "mm-list-title" }, "Inbox"));
  if (page.total === 0) {
    pane.append(h("p", { class: "mm-list-empty" }, "No mail in the Inbox."));
    return;
  }
  const list = h("ul", { class: "mm-list" }, page.rows.map(buildRow));
  const state = { limit };
  const button = h("button", { type: "button", class: "mm-more", onClick: () => loadMore(inbox, state, list, button) }, "Show more");
  pane.append(list);
  updateListEnd(inbox, page, limit, button);
}

async function showInbox(request, maxObjectsInGet) {
  try {
    const mailboxId = await findInbox(request);
    const limit = Math.min(PAGE_SIZE, maxObjectsInGet);
    const page = await fetchThreadPage(request, { mailboxId, limit });
    showList({ request, mailboxId, maxObjectsInGet }, page, limit);
  } catch (error) {
    showConnectionProblem(error);
  }
}

async function boot() {
  const configUrl = new URL("config.json", location.href).href;
  let config;
  try {
    config = await loadConfig({ fetch: (...args) => fetch(...args), configUrl });
  } catch (error) {
    await loadThemes([new URL(DEFAULT_THEME, configUrl).href]);
    showScreen({ title: "modestmail can't start", message: error.message, label: "Try again", action: () => location.reload() });
    return;
  }

  await loadThemes(config.themes);

  let session;
  try {
    session = await fetchSession({
      fetch: (...args) => fetch(...args),
      sessionUrl: new URL("/.well-known/jmap", location.origin).href,
    });
  } catch (error) {
    showConnectionProblem(error);
    return;
  }
  const request = createRequester({ fetch: (...args) => fetch(...args), apiUrl: session.apiUrl, accountId: session.accountId });
  showFrame(session);
  await showInbox(request, session.maxObjectsInGet);
}

boot();
