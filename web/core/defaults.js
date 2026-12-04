// The built-in plugin, loaded first as "core": the inbox view, the core commands and
// shortcuts, and the default renderers. It uses the same `mail` API as every plugin, plus the
// few app actions in `core` that the API doesn't offer.

import { updateEmails } from "./requests.js";

const rowTime = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const rowDayMonth = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const rowFullDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const headerDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * A list row's date: the time today, the day and month this year, else day, month and year.
 *
 * @param {string} iso
 * @param {Date} [now]
 * @returns {string}
 */
export function formatRowDate(iso, now = new Date()) {
  const date = new Date(iso);
  if (date.toDateString() === now.toDateString()) {
    return rowTime.format(date);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return rowDayMonth.format(date);
  }
  return rowFullDate.format(date);
}

/**
 * @param {number} bytes
 * @returns {string}  such as "512 B", "2.0 KB" or "1.4 MB"
 */
export function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatAddresses(addresses) {
  return (addresses ?? []).map(({ name, email }) => (name ? `${name} <${email}>` : email)).join(", ");
}

async function downloadPart(mail, part) {
  const name = part.name || "attachment";
  try {
    const blob = await mail.download(part.blobId, { type: part.type, name });
    const url = URL.createObjectURL(blob);
    mail.h("a", { href: url, download: name }).click();
    // Revoking at once can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    mail.ui.notify(`Couldn't download ${name}: ${error.message}`, { kind: "error" });
  }
}

/**
 * Creates the core plugin.
 *
 * @param {Object} core  app actions the mail API doesn't offer
 * @param {() => void} core.showCommands  opens the command bar
 * @param {() => boolean} core.hasThreads
 * @param {() => boolean} core.hasMore      whether the view has threads not yet loaded
 * @param {() => Promise<void>} core.loadMore
 * @param {() => Promise<void>} core.selectNext      moves the selection down, opening it if a thread is open
 * @param {() => Promise<void>} core.selectPrevious
 * @param {(() => Promise<void>)|null} core.signOut  null when the page doesn't sign people in
 * @returns {(mail: Object) => void}
 */
export function createCorePlugin(core) {
  return function corePlugin(mail) {
    const { h } = mail;
    const inbox = mail.mailbox("inbox");
    if (!inbox) {
      throw new Error("the account has no Inbox");
    }
    mail.registerView("inbox", { title: "Inbox", filter: { inMailbox: inbox.id } });

    mail.registerCommand("palette", { title: "Show all commands", run: () => core.showCommands() });
    mail.registerCommand("refresh", { title: "Refresh", run: () => mail.refresh() });
    mail.registerCommand("next", {
      title: "Next thread",
      when: () => core.hasThreads(),
      run: () => core.selectNext(),
    });
    mail.registerCommand("previous", {
      title: "Previous thread",
      when: () => core.hasThreads(),
      run: () => core.selectPrevious(),
    });
    mail.registerCommand("open", {
      title: "Open thread",
      when: (ctx) => ctx.thread !== null && !ctx.open,
      run: (ctx) => mail.openThread(ctx.thread.id),
    });
    mail.registerCommand("close", {
      title: "Close thread",
      when: (ctx) => ctx.open,
      run: () => mail.closeThread(),
    });
    mail.registerCommand("mark-unread", {
      title: "Mark as unread",
      when: (ctx) => ctx.thread !== null,
      async run(ctx) {
        await updateEmails(mail.jmap, { [ctx.thread.newest.id]: { "keywords/$seen": null } });
        mail.closeThread();
        await mail.refresh();
      },
    });
    mail.registerCommand("trash", {
      title: "Move to Trash",
      when: (ctx) => ctx.thread !== null && mail.mailbox("trash") !== undefined,
      async run(ctx) {
        const trash = mail.mailbox("trash");
        const update = {};
        for (const id of ctx.thread.emailIds) {
          update[id] = { mailboxIds: { [trash.id]: true } };
        }
        await updateEmails(mail.jmap, update);
        if (ctx.open) {
          mail.closeThread();
        }
        await mail.refresh();
      },
    });
    mail.registerCommand("load-more", {
      title: "Show more threads",
      when: () => core.hasMore(),
      run: () => core.loadMore(),
    });
    mail.registerCommand("reload", { title: "Reload plugins and themes", run: () => mail.reload() });
    if (core.signOut) {
      mail.registerCommand("sign-out", { title: "Sign out", run: () => core.signOut() });
    }

    mail.registerShortcut("Mod+k", "palette");
    mail.registerShortcut("ArrowDown", "next");
    mail.registerShortcut("ArrowUp", "previous");
    mail.registerShortcut("Enter", "open");
    mail.registerShortcut("Escape", "close");

    mail.setRenderer("listRow", (email, { thread }) => {
      const sender = email.from?.[0];
      const count = thread?.emailIds.length ?? 1;
      return h(
        "div",
        { class: "mm-row" },
        h("span", { class: "mm-row-from" }, sender ? sender.name || sender.email : "(no sender)"),
        h("time", { class: "mm-row-date", datetime: email.receivedAt }, formatRowDate(email.receivedAt)),
        h("span", { class: "mm-row-subject" }, email.subject || "(no subject)"),
        h("span", { class: "mm-row-preview" }, email.preview ?? ""),
        count > 1 && h("span", { class: "mm-row-count" }, String(count), h("span", { class: "mm-visually-hidden" }, " emails")),
        email.hasAttachment && h("span", { class: "mm-row-attachment mm-visually-hidden" }, "Has attachment"),
      );
    });

    mail.setRenderer("emailHeader", (email) => {
      const sender = email.from?.[0];
      const date = email.sentAt ?? email.receivedAt;
      return h(
        "header",
        { class: "mm-email-header" },
        h(
          "p",
          { class: "mm-email-from" },
          sender ? [sender.name ? `${sender.name} ` : "", h("span", { class: "mm-email-address" }, `<${sender.email}>`)] : "(no sender)",
        ),
        h(
          "p",
          { class: "mm-email-to" },
          email.to?.length > 0 && h("span", {}, `To: ${formatAddresses(email.to)}`),
          email.cc?.length > 0 && [" ", h("span", {}, `Cc: ${formatAddresses(email.cc)}`)],
        ),
        h("p", { class: "mm-email-date" }, h("time", { datetime: date }, headerDate.format(new Date(date)))),
      );
    });

    mail.setRenderer("attachments", (email, { parts }) =>
      h(
        "ul",
        { class: "mm-attachments" },
        parts.map((part) =>
          h(
            "li",
            {},
            h(
              "button",
              { class: "mm-attachment", type: "button", onClick: () => downloadPart(mail, part) },
              `${part.name || "attachment"} (${formatSize(part.size ?? 0)})`,
            ),
          ),
        ),
      ),
    );
  };
}
