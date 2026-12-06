// The boot sequence: config, then themes, then the JMAP session, then the app's frame, the plugins
// and the Inbox, then the thread the address names. When the page can't start, a screen says why.

import { createCommandBar } from "./command-bar.js";
import { createCommands } from "./commands.js";
import { composeInitial } from "./compose.js";
import { openComposer, setMessageEditor } from "./composer.js";
import { DEFAULT_THEME, loadConfig } from "./config.js";
import { h } from "./dom.js";
import { showEmail } from "./email-frame.js";
import { imageDataUrl, listedParts } from "./inline-images.js";
import { createRequester, fetchBlob, fetchSession, fillUrlTemplate, RequestRefused } from "./jmap.js";
import { createNotices } from "./notices.js";
import { htmlToText } from "./plain-text.js";
import { pluginProblem, startPlugins } from "./plugins.js";
import {
  bodyParts,
  emailToMarkUnread,
  fetchThread,
  formatAddressList,
  formatEmailDate,
  formatSize,
  setSeen,
  threadHash,
  threadIdFromHash,
  unreadEmailIds,
} from "./thread.js";
import { fetchThreadPage, findInbox, formatRowDate, PAGE_SIZE } from "./threads.js";

const root = document.getElementById("app");

let notices = null;
let inboxId = null;
let openThreadId = null;
let openThreadMarkedRead = null;
let readerTurn = 0;
let commandBar = null;

function showScreen({ title, message, label, action }) {
  // The bar's commands are the app's, and the screen takes the app's place.
  commandBar?.close();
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
function showFrame(session, { compose, openCommandBar }) {
  const app = h(
    "div",
    { class: "mm-app" },
    h(
      "header",
      { class: "mm-header" },
      h("h1", { class: "mm-title" }, "modestmail"),
      session.canSend && h("button", { type: "button", class: "mm-compose", onClick: compose }, "New message"),
      h(
        "button",
        { type: "button", class: "mm-commands", "aria-keyshortcuts": "Control+K Meta+K", onClick: openCommandBar },
        "Commands",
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

function listItem(threadId) {
  return root.querySelector(`.mm-item[data-thread-id="${CSS.escape(threadId)}"]`);
}

function buildRow(row) {
  const selected = row.threadId === openThreadId;
  const classes = ["mm-item", row.unread && "is-unread", selected && "is-selected"].filter(Boolean);
  return h(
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

async function showInbox(request, maxObjectsInGet, attachmentUrl, canDownload, openComposerFor) {
  try {
    const mailboxId = await findInbox(request);
    inboxId = mailboxId;
    const limit = Math.min(PAGE_SIZE, maxObjectsInGet);
    const page = await fetchThreadPage(request, { mailboxId, limit });
    showList({ request, mailboxId, maxObjectsInGet }, page, limit);
  } catch (error) {
    showConnectionProblem(error);
    return;
  }
  const followHash = () => showThreadFromHash(request, attachmentUrl, canDownload, openComposerFor);
  window.addEventListener("hashchange", followHash);
  followHash();
}

function reader() {
  return root.querySelector(".mm-reader");
}

function enabledButtons(container, selector) {
  const buttons = container?.querySelectorAll(selector) ?? [];
  return [...buttons].filter((button) => button.getAttribute("aria-disabled") !== "true");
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

async function showOwnImage(shown, part, targets, attachmentUrl) {
  try {
    // The frame's policy allows images only from data: until Load remote content, so the page
    // downloads the email's own images and hands them to the frame as data: URLs. The download is
    // asked for as application/octet-stream, as every file is; the data: URL gives the image its
    // own type.
    const bytes = await fetchBlob({ fetch: (...args) => fetch(...args), url: attachmentUrl(part) });
    const dataUrl = imageDataUrl(part.type.toLowerCase(), bytes);
    for (const target of targets) {
      shown.showImage(target, dataUrl);
    }
  } catch {
    // An image that fails stays empty, and nothing says so: the rest of the email shows as usual.
  }
}

function showOwnImages(shown, { bodyImages, cidImages }, attachmentUrl) {
  const targetsByPartId = new Map();
  const addTarget = (part, target) => {
    const entry = targetsByPartId.get(part.partId) ?? { part, targets: [] };
    entry.targets.push(target);
    targetsByPartId.set(part.partId, entry);
  };
  for (const part of bodyImages) {
    addTarget(part, { partId: part.partId });
  }
  for (const [cid, part] of cidImages) {
    addTarget(part, { cid });
  }
  for (const { part, targets } of targetsByPartId.values()) {
    showOwnImage(shown, part, targets, attachmentUrl);
  }
}

function plainTextOf(email) {
  return bodyParts(email)
    .map((part) => (part.kind === "html" ? htmlToText(part.value) : part.value))
    .join("\n\n");
}

function buildEmailActions(email, openComposerFor) {
  const action = (className, kind, label) =>
    h("button", { type: "button", class: className, onClick: () => openComposerFor(kind, email) }, label);
  return h(
    "div",
    { class: "mm-email-actions" },
    action("mm-reply", "reply", "Reply"),
    action("mm-reply-all", "replyAll", "Reply all"),
    action("mm-forward", "forward", "Forward"),
  );
}

function buildEmail(email, attachmentUrl, canDownload, openComposerFor) {
  const shown = showEmail(email, { canDownload });
  const listed = listedParts(email, shown.images);
  showOwnImages(shown, shown.images, attachmentUrl);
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
      "Load remote content",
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
    openComposerFor && buildEmailActions(email, openComposerFor),
    truncated && h("p", { class: "mm-email-truncated" }, "This email is too long to show in full."),
    loadImagesButton,
    shown.element,
    listed.length > 0 &&
      h(
        "ul",
        { class: "mm-attachments", "aria-label": "Attachments" },
        listed.map((part) => buildAttachment(part, attachmentUrl)),
      ),
  );
}

function buildEmailOrProblem(email, attachmentUrl, canDownload, openComposerFor) {
  try {
    return buildEmail(email, attachmentUrl, canDownload, openComposerFor);
  } catch (error) {
    return h(
      "section",
      { class: "mm-email", "data-email-id": email.id },
      h("p", { class: "mm-email-problem" }, `Couldn't show this email: ${error.message}`),
    );
  }
}

async function markUnread(request, thread, button) {
  if (button.getAttribute("aria-disabled") === "true") {
    return;
  }
  button.setAttribute("aria-disabled", "true");
  const turn = readerTurn;
  // Sent sooner, it could reach the server before the Email/set marking the thread read.
  await openThreadMarkedRead;
  try {
    await setSeen(request, [emailToMarkUnread(thread, inboxId)], false);
  } catch (error) {
    if (error instanceof RequestRefused) {
      showConnectionProblem(error);
      return;
    }
    notices.show(`Couldn't mark this thread unread: ${error.message}`);
    button.removeAttribute("aria-disabled");
    return;
  }
  const item = listItem(thread.id);
  item?.classList.add("is-unread");
  if (!isCurrent(turn)) {
    return;
  }
  if (item) {
    // A narrow screen hides the list until the thread has closed, and a hidden link can't take focus.
    window.addEventListener("hashchange", () => item.querySelector(".mm-row").focus(), { once: true });
  }
  location.hash = "";
}

function buildThread(request, thread, attachmentUrl, canDownload, openComposerFor) {
  const markUnreadButton = h(
    "button",
    { type: "button", class: "mm-mark-unread", onClick: () => markUnread(request, thread, markUnreadButton) },
    "Mark unread",
  );
  return h(
    "article",
    { class: "mm-thread" },
    h(
      "header",
      { class: "mm-thread-header" },
      h("h2", { class: "mm-thread-subject" }, thread.emails[0]?.subject || "(no subject)"),
      thread.emails.length > 0 && h("div", { class: "mm-thread-actions" }, markUnreadButton),
    ),
    thread.emails.map((email) => buildEmailOrProblem(email, attachmentUrl, canDownload, openComposerFor)),
  );
}

async function markRead(request, thread) {
  const ids = unreadEmailIds(thread);
  if (ids.length === 0) {
    return;
  }
  const item = listItem(thread.id);
  const wasUnread = item?.classList.contains("is-unread");
  item?.classList.remove("is-unread");
  try {
    await setSeen(request, ids, true);
  } catch (error) {
    if (error instanceof RequestRefused) {
      showConnectionProblem(error);
      return;
    }
    if (wasUnread && item.isConnected) {
      item.classList.add("is-unread");
    }
    notices.show(`Couldn't mark this thread read: ${error.message}`);
  }
}

// Whether what was fetched on a turn may still be shown: no other thread has been opened or
// closed since, and no screen has taken the app's place.
function isCurrent(turn) {
  return turn === readerTurn && reader() !== null;
}

async function openThread(request, threadId, attachmentUrl, canDownload, openComposerFor) {
  const turn = ++readerTurn;
  openThreadId = threadId;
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
    showInReader(buildThread(request, thread, attachmentUrl, canDownload, openComposerFor));
    openThreadMarkedRead = markRead(request, thread);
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

function showThreadFromHash(request, attachmentUrl, canDownload, openComposerFor) {
  // A screen saying the page can't go on may have taken the app's place.
  if (!reader()) {
    return;
  }
  const threadId = threadIdFromHash(location.hash);
  if (threadId === null) {
    closeThread();
  } else {
    openThread(request, threadId, attachmentUrl, canDownload, openComposerFor);
  }
}

// A name of "." or ".." would be a dot segment in the URL's path, which resolving the URL drops:
// ".." takes the blob id before it too.
function nameInDownloadUrl(part) {
  return !part.name || part.name === "." || part.name === ".." ? "attachment" : part.name;
}

// Ctrl+K or ⌘K, while the app is shown, unless a plugin has taken the key or another modal
// dialog, such as the composer, is open.
function toggleOnControlK(event) {
  const isShortcut = (event.key === "k" || event.key === "K") && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
  if (!isShortcut || event.defaultPrevented || root.querySelector(".mm-app") === null) {
    return;
  }
  const modal = document.querySelector("dialog:modal");
  if (modal !== null && !modal.classList.contains("mm-command-bar")) {
    return;
  }
  event.preventDefault();
  commandBar.toggle();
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
  const openComposerFor = session.canSend
    ? (kind, email) => {
        const text = plainTextOf(email);
        const dateText = formatEmailDate(email.receivedAt);
        const initial = composeInitial(kind, email, { ownAddress: session.username, text, dateText });
        openComposer({ request, username: session.username, initial });
      }
    : null;
  const compose = () => openComposer({ request, username: session.username });
  const commands = createCommands();
  notices = showFrame(session, { compose, openCommandBar: () => commandBar.open() });
  commandBar = createCommandBar({ commands, reportProblem: notices.show });
  document.addEventListener("keydown", toggleOnControlK);

  const createApi = () => ({
    account: { username: session.username },
    addCommand: (command) => commands.add(command),
    runCommand: (id) => commands.run(id, notices.show),
    commands: () => commands.listAvailable(),
    setMessageEditor: (editor) => setMessageEditor(editor),
  });
  const core = createApi();
  core.addCommand({ id: "new-message", title: "New message", isAvailable: () => session.canSend, run: compose });
  core.addCommand({
    id: "go-to-inbox",
    title: "Go to Inbox",
    isAvailable: () => openThreadId !== null,
    run: () => {
      location.hash = "";
    },
  });
  // These click their buttons, so that each does just what its button does. The thread shows its
  // emails oldest first, so its last Reply, Reply all or Forward button is the newest email's.
  const addButtonCommand = (id, title, buttons, { focus = false } = {}) =>
    core.addCommand({
      id,
      title,
      isAvailable: () => buttons().length > 0,
      run: () => {
        for (const button of buttons()) {
          if (focus) {
            button.focus();
          }
          button.click();
        }
      },
    });
  addButtonCommand("reply", "Reply", () => enabledButtons(reader(), ".mm-thread .mm-reply").slice(-1));
  addButtonCommand("reply-all", "Reply all", () => enabledButtons(reader(), ".mm-thread .mm-reply-all").slice(-1));
  addButtonCommand("forward", "Forward", () => enabledButtons(reader(), ".mm-thread .mm-forward").slice(-1));
  addButtonCommand("mark-unread", "Mark unread", () => enabledButtons(reader(), ".mm-thread .mm-mark-unread"));
  addButtonCommand("load-remote-content", "Load remote content", () => enabledButtons(reader(), ".mm-thread .mm-load-images"));
  // Pressing Show more leaves focus on it. The bar gives focus back to where it was before, which
  // may be a row that Show more replaces.
  addButtonCommand("show-more", "Show more", () => enabledButtons(listPane(), ".mm-more"), { focus: true });
  await startPlugins(config.plugins, {
    importModule: (url) => import(url),
    createApi,
    reportProblem: (problem) => {
      notices.show(pluginProblem(problem));
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  await showInbox(request, session.maxObjectsInGet, attachmentUrl, session.downloadUrl !== "", openComposerFor);
}

boot();
