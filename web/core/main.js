// The boot sequence: config, then themes, then the JMAP session, then the app's frame, the plugins
// and the Inbox, then the thread the address names, then live updates. When the page can't start, a
// screen says why.

import { openComposer } from "./composer.js";
import { DEFAULT_THEME, loadConfig } from "./config.js";
import { h } from "./dom.js";
import { showEmail } from "./email-frame.js";
import { createRequester, fetchSession, fillUrlTemplate, RequestRefused } from "./jmap.js";
import { startLiveUpdates } from "./live.js";
import { createNotices } from "./notices.js";
import { pluginProblem, startPlugins } from "./plugins.js";
import {
  bodyParts,
  fetchEmails,
  fetchThread,
  fetchThreadEmailIds,
  formatAddressList,
  formatEmailDate,
  formatSize,
  planThreadUpdate,
  threadHash,
  threadIdFromHash,
} from "./thread.js";
import { fetchThreadPage, findInbox, formatRowDate, PAGE_SIZE, sameRow } from "./threads.js";

const root = document.getElementById("app");
const rowOfItem = new WeakMap();
const emailOfSection = new WeakMap();

let openThreadId = null;
let readerTurn = 0;
let listTurn = 0;
let shownListTurn = 0;
let threadRefreshMissed = false;
let threadRefreshes = Promise.resolve();
let live = null;

function showScreen({ title, message, label, action }) {
  live?.stop();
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

// Returns the app's notices.
function showFrame(session, request) {
  const app = h(
    "div",
    { class: "mm-app" },
    h(
      "header",
      { class: "mm-header" },
      h("h1", { class: "mm-title" }, "modestmail"),
      session.canSend &&
        h(
          "button",
          { type: "button", class: "mm-compose", onClick: () => openComposer({ request, username: session.username }) },
          "New message",
        ),
      h("p", { class: "mm-account" }, session.username),
    ),
    h(
      "div",
      { class: "mm-main" },
      h("section", { class: "mm-list-pane", "aria-label": "Threads" }),
      h("section", { class: "mm-reader", "aria-label": "Thread" }),
    ),
  );
  root.replaceChildren(app);
  return createNotices(app);
}

function listPane() {
  return root.querySelector(".mm-list-pane");
}

function buildRow(row) {
  const selected = row.threadId === openThreadId;
  const classes = ["mm-item", row.unread && "is-unread", selected && "is-selected"].filter(Boolean);
  const item = h(
    "li",
    { class: classes.join(" "), "data-thread-id": row.threadId },
    h(
      "a",
      { class: "mm-row", href: threadHash(row.threadId), "aria-current": selected && "true" },
      h("span", { class: "mm-row-from" }, row.from),
      row.count > 1 && h("span", { class: "mm-row-count" }, String(row.count)),
      h("time", { class: "mm-row-date", datetime: row.receivedAt }, formatRowDate(row.receivedAt)),
      h("span", { class: "mm-row-subject" }, row.subject),
      h("span", { class: "mm-row-preview" }, row.preview),
    ),
  );
  rowOfItem.set(item, row);
  return item;
}

// Below the list: the button while there are more threads to load and the server allows asking
// for more; otherwise, if threads are left out, a note saying so.
function updateListEnd(inbox, page) {
  const pane = listPane();
  const hasMore = page.ids.length < page.total;
  const canAskForMore = inbox.shownLimit < inbox.maxObjectsInGet;
  const button = pane.querySelector(".mm-more");
  pane.querySelector(".mm-list-limit")?.remove();
  if (hasMore && canAskForMore) {
    if (button === null) {
      pane.append(buildMoreButton(inbox));
    }
    return;
  }
  button?.remove();
  if (hasMore) {
    pane.append(h("p", { class: "mm-list-limit" }, `Showing the newest ${inbox.maxObjectsInGet} threads.`));
  }
}

function buildMoreButton(inbox) {
  const button = h("button", { type: "button", class: "mm-more", onClick: () => loadMore(inbox, button) }, "Show more");
  return button;
}

// Fetches the newest limit threads and shows them, unless the list already shows the answer to a
// fetch that started later.
async function fetchAndUpdateList(inbox, limit) {
  const turn = ++listTurn;
  inbox.wantedLimit = Math.max(inbox.wantedLimit, limit);
  const page = await fetchThreadPage(inbox.request, { mailboxId: inbox.mailboxId, limit });
  if (turn <= shownListTurn || listPane() === null) {
    return;
  }
  shownListTurn = turn;
  inbox.shownLimit = limit;
  updateList(inbox, page);
}

// While the pane shows a list and the mailbox still has mail, the list changes in place, so the
// pane keeps its scroll position and a focused row keeps focus.
function updateList(inbox, page) {
  const pane = listPane();
  const list = pane.querySelector(".mm-list");
  const showsEmpty = pane.querySelector(".mm-list-empty") !== null;
  if (showsEmpty && page.total === 0) {
    return;
  }
  if (list === null || page.total === 0) {
    showList(inbox, page);
    return;
  }
  const focused = document.activeElement;
  const focusedThreadId = focused?.matches(".mm-row") && list.contains(focused) ? focused.closest(".mm-item").dataset.threadId : null;
  updateItems(list, page.rows);
  const focusedItem = [...list.children].find((item) => item.dataset.threadId === focusedThreadId);
  focusedItem?.querySelector(".mm-row").focus({ preventScroll: true });
  updateListEnd(inbox, page);
}

// A row that hasn't changed keeps its item, untouched, so that a press on it isn't lost; an item
// moves only when it isn't already in its place.
function updateItems(list, rows) {
  const shownItems = new Map([...list.children].map((item) => [item.dataset.threadId, item]));
  const items = rows.map((row) => {
    const shown = shownItems.get(row.threadId);
    return shown && sameRow(rowOfItem.get(shown), row) ? shown : buildRow(row);
  });
  const kept = new Set(items);
  for (const item of shownItems.values()) {
    if (!kept.has(item)) {
      item.remove();
    }
  }
  items.forEach((item, index) => {
    if (list.children[index] !== item) {
      list.insertBefore(item, list.children[index] ?? null);
    }
  });
}

async function loadMore(inbox, button) {
  if (button.getAttribute("aria-disabled") === "true") {
    return;
  }
  button.setAttribute("aria-disabled", "true");
  try {
    await fetchAndUpdateList(inbox, Math.min(inbox.shownLimit + PAGE_SIZE, inbox.maxObjectsInGet));
  } catch (error) {
    showConnectionProblem(error);
  } finally {
    button.removeAttribute("aria-disabled");
  }
}

function showList(inbox, page) {
  const pane = listPane();
  pane.replaceChildren(h("h2", { class: "mm-list-title" }, "Inbox"));
  if (page.total === 0) {
    pane.append(h("p", { class: "mm-list-empty" }, "No mail in the Inbox."));
    return;
  }
  pane.append(h("ul", { class: "mm-list" }, page.rows.map(buildRow)));
  updateListEnd(inbox, page);
}

// Resolves to the list's state, which Show more and live updates share: the Inbox and how to ask
// for its threads; shownLimit, how many threads the list's answer asked for; and wantedLimit, the
// most any fetch has asked for. Resolves to null when the Inbox couldn't be shown.
async function showInbox(request, maxObjectsInGet, attachmentUrl) {
  let inbox;
  try {
    const mailboxId = await findInbox(request);
    inbox = { request, mailboxId, maxObjectsInGet, shownLimit: 0, wantedLimit: 0 };
    await fetchAndUpdateList(inbox, Math.min(PAGE_SIZE, maxObjectsInGet));
  } catch (error) {
    showConnectionProblem(error);
    return null;
  }
  const followHash = () => showThreadFromHash(request, attachmentUrl);
  window.addEventListener("hashchange", followHash);
  followHash();
  return inbox;
}

function reader() {
  return root.querySelector(".mm-reader");
}

function markOpenThread() {
  for (const item of root.querySelectorAll(".mm-item")) {
    const selected = item.dataset.threadId === openThreadId;
    item.classList.toggle("is-selected", selected);
    const link = item.querySelector(".mm-row");
    if (selected) {
      link.setAttribute("aria-current", "true");
    } else {
      link.removeAttribute("aria-current");
    }
  }
}

// While a thread is open, the reader starts with the link back to the list.
function showInReader(content) {
  reader().replaceChildren(h("a", { class: "mm-back", href: "#" }, "Inbox"), content);
}

function showReaderNote(text) {
  showInReader(h("p", { class: "mm-reader-note" }, text));
}

function buildAttachment(part, attachmentUrl) {
  const href = attachmentUrl(part);
  return h(
    "li",
    { class: "mm-attachment" },
    h(
      "a",
      { class: "mm-attachment-link", href, download: href !== null && (part.name || "attachment") },
      h("span", { class: "mm-attachment-name" }, part.name || "Attachment"),
      " ",
      h("span", { class: "mm-attachment-size" }, formatSize(part.size)),
    ),
  );
}

function buildEmail(email, attachmentUrl) {
  const shown = showEmail(email);
  const sender = email.from?.[0];
  const truncated = bodyParts(email).some((part) => part.truncated);
  const loadImagesButton =
    shown.hasWebImages &&
    h(
      "button",
      {
        type: "button",
        class: "mm-load-images",
        onClick: () => {
          shown.loadImages();
          loadImagesButton.remove();
        },
      },
      "Load images",
    );
  return h(
    "section",
    { class: "mm-email", "data-email-id": email.id },
    h(
      "header",
      { class: "mm-email-header" },
      h(
        "p",
        { class: "mm-email-from" },
        h("span", { class: "mm-email-name" }, sender?.name || sender?.email || "Unknown sender"),
        sender?.name ? [" ", h("span", { class: "mm-email-address" }, sender.email)] : null,
      ),
      h("time", { class: "mm-email-date", datetime: email.receivedAt }, formatEmailDate(email.receivedAt)),
      email.to?.length > 0 && h("p", { class: "mm-email-to" }, `To: ${formatAddressList(email.to)}`),
      email.cc?.length > 0 && h("p", { class: "mm-email-cc" }, `Cc: ${formatAddressList(email.cc)}`),
    ),
    truncated && h("p", { class: "mm-email-truncated" }, "This email is too long to show in full."),
    loadImagesButton,
    shown.element,
    email.attachments?.length > 0 &&
      h(
        "ul",
        { class: "mm-attachments", "aria-label": "Attachments" },
        email.attachments.map((part) => buildAttachment(part, attachmentUrl)),
      ),
  );
}

function buildEmailOrProblem(email, attachmentUrl) {
  let section;
  try {
    section = buildEmail(email, attachmentUrl);
  } catch (error) {
    section = h(
      "section",
      { class: "mm-email", "data-email-id": email.id },
      h("p", { class: "mm-email-problem" }, `Couldn't show this email: ${error.message}`),
    );
  }
  emailOfSection.set(section, email);
  return section;
}

function threadSubject(firstEmail) {
  return firstEmail?.subject || "(no subject)";
}

function buildThread(thread, attachmentUrl) {
  return h(
    "article",
    { class: "mm-thread" },
    h("header", { class: "mm-thread-header" }, h("h2", { class: "mm-thread-subject" }, threadSubject(thread.emails[0]))),
    thread.emails.map((email) => buildEmailOrProblem(email, attachmentUrl)),
  );
}

// Whether what was fetched on a turn may still be shown: no other thread has been opened or
// closed since, and no screen has taken the app's place.
function isCurrent(turn) {
  return turn === readerTurn && reader() !== null;
}

async function openThread(request, threadId, attachmentUrl) {
  const turn = ++readerTurn;
  openThreadId = threadId;
  threadRefreshMissed = false;
  root.querySelector(".mm-app").classList.add("is-reading");
  markOpenThread();
  showReaderNote("Loading…");
  try {
    const thread = await fetchThread(request, threadId);
    if (!isCurrent(turn)) {
      return;
    }
    if (thread === null) {
      showReaderNote("This thread no longer exists.");
      return;
    }
    showInReader(buildThread(thread, attachmentUrl));
    if (threadRefreshMissed) {
      threadRefreshMissed = false;
      refreshOpenThreadInOrder(request, attachmentUrl).catch(handleRefreshFailure);
    }
  } catch (error) {
    if (!isCurrent(turn)) {
      return;
    }
    if (error instanceof RequestRefused) {
      showConnectionProblem(error);
      return;
    }
    showReaderNote(`Couldn't open this thread: ${error.message}`);
  }
}

function closeThread() {
  readerTurn += 1;
  openThreadId = null;
  root.querySelector(".mm-app").classList.remove("is-reading");
  markOpenThread();
  reader().replaceChildren();
}

// Emails that stay keep their sections, untouched: moving or rebuilding one would reload its frame.
function applyThreadUpdate(plan, newEmails, attachmentUrl) {
  const thread = reader().querySelector(".mm-thread");
  const sections = new Map([...thread.querySelectorAll("section.mm-email")].map((section) => [section.dataset.emailId, section]));
  for (const id of plan.remove) {
    sections.get(id).remove();
  }
  const newEmailsById = new Map(newEmails.map((email) => [email.id, email]));
  for (const { id, beforeId } of plan.insert) {
    if (!newEmailsById.has(id)) {
      continue;
    }
    const section = buildEmailOrProblem(newEmailsById.get(id), attachmentUrl);
    if (beforeId === null) {
      thread.append(section);
    } else {
      sections.get(beforeId).before(section);
    }
  }
  const subject = threadSubject(emailOfSection.get(thread.querySelector("section.mm-email")));
  const heading = thread.querySelector(".mm-thread-subject");
  if (heading.textContent !== subject) {
    heading.textContent = subject;
  }
}

async function refreshOpenThread(request, attachmentUrl) {
  const turn = readerTurn;
  const threadId = openThreadId;
  if (threadId === null || reader() === null) {
    return;
  }
  // A thread still loading may have been fetched before this change: it is refreshed once it shows.
  if (!reader().querySelector(".mm-thread")) {
    threadRefreshMissed = true;
    return;
  }
  const ids = await fetchThreadEmailIds(request, threadId);
  if (!isCurrent(turn)) {
    return;
  }
  if (ids === null) {
    showReaderNote("This thread no longer exists.");
    return;
  }
  const shownIds = [...reader().querySelectorAll("section.mm-email")].map((section) => section.dataset.emailId);
  const plan = planThreadUpdate(shownIds, ids);
  if (plan === null) {
    const thread = await fetchThread(request, threadId);
    if (!isCurrent(turn)) {
      return;
    }
    if (thread === null) {
      showReaderNote("This thread no longer exists.");
      return;
    }
    showInReader(buildThread(thread, attachmentUrl));
    return;
  }
  if (plan.remove.length === 0 && plan.insert.length === 0) {
    return;
  }
  const newEmails = plan.insert.length > 0 ? await fetchEmails(request, plan.insert.map(({ id }) => id)) : [];
  if (isCurrent(turn)) {
    applyThreadUpdate(plan, newEmails, attachmentUrl);
  }
}

// Thread refreshes run one after another, so that each plans from what the one before it showed.
function refreshOpenThreadInOrder(request, attachmentUrl) {
  const refreshed = threadRefreshes.then(() => refreshOpenThread(request, attachmentUrl));
  threadRefreshes = refreshed.catch(() => {});
  return refreshed;
}

// Other failures wait for the next change or reconnection, which refreshes again.
function handleRefreshFailure(error) {
  if (error instanceof RequestRefused) {
    showConnectionProblem(error);
  }
}

// Brings the list and the open thread up to date with the server.
async function refresh(inbox, attachmentUrl) {
  try {
    await fetchAndUpdateList(inbox, inbox.wantedLimit);
    await refreshOpenThreadInOrder(inbox.request, attachmentUrl);
  } catch (error) {
    handleRefreshFailure(error);
  }
}

function showThreadFromHash(request, attachmentUrl) {
  // A screen saying the page can't go on may have taken the app's place.
  if (!reader()) {
    return;
  }
  const threadId = threadIdFromHash(location.hash);
  if (threadId === null) {
    closeThread();
  } else {
    openThread(request, threadId, attachmentUrl);
  }
}

// A name of "." or ".." would be a dot segment in the URL's path, which resolving the URL drops:
// ".." takes the blob id before it too.
function nameInDownloadUrl(part) {
  return !part.name || part.name === "." || part.name === ".." ? "attachment" : part.name;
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
  const sessionUrl = new URL("/.well-known/jmap", location.origin).href;
  try {
    session = await fetchSession({
      fetch: (...args) => fetch(...args),
      sessionUrl,
    });
  } catch (error) {
    showConnectionProblem(error);
    return;
  }
  const request = createRequester({ fetch: (...args) => fetch(...args), apiUrl: session.apiUrl, accountId: session.accountId });
  // Every file is asked for as application/octet-stream, whatever its own type: the server answers
  // with the type the URL names, and an HTML or SVG file served from the page's own origin would,
  // opened in a tab, run its scripts with the account's access.
  const attachmentUrl = (part) =>
    session.downloadUrl === ""
      ? null
      : fillUrlTemplate(
          session.downloadUrl,
          { accountId: session.accountId, blobId: part.blobId, name: nameInDownloadUrl(part), type: "application/octet-stream" },
          sessionUrl,
        );
  const notices = showFrame(session, request);
  await startPlugins(config.plugins, {
    importModule: (url) => import(url),
    createApi: () => ({ account: { username: session.username } }),
    reportProblem: (problem) => {
      notices.show(pluginProblem(problem));
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const inbox = await showInbox(request, session.maxObjectsInGet, attachmentUrl);
  if (inbox === null || session.eventSourceUrl === "") {
    return;
  }
  live = startLiveUpdates({
    url: fillUrlTemplate(session.eventSourceUrl, { types: "Email", closeafter: "no", ping: "30" }, sessionUrl),
    accountId: session.accountId,
    createEventSource: (url) => new EventSource(url),
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    refresh: () => refresh(inbox, attachmentUrl),
  });
}

boot();
