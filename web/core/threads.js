// The Inbox's threads: what to ask the server for, and the rows made from its answer.

export const PAGE_SIZE = 50;

/**
 * @typedef {Object} ThreadRow
 * @property {string} threadId
 * @property {string} emailId The thread's newest email in the mailbox.
 * @property {string} from The newest email's sender: a name, else an address.
 * @property {string} subject
 * @property {string} preview
 * @property {string} receivedAt When the newest email arrived, as an ISO date.
 * @property {boolean} unread
 * @property {number} count How many emails the thread holds.
 */

/**
 * Finds the Inbox.
 *
 * @param {(methodCalls: Array) => Promise<Object>} request
 * @returns {Promise<string>} The Inbox's id.
 * @throws {Error} The account has no Inbox.
 */
export async function findInbox(request) {
  const { inbox } = await request([["Mailbox/query", { filter: { role: "inbox" } }, "inbox"]]);
  if (inbox.ids.length === 0) {
    throw new Error("The account has no Inbox.");
  }
  return inbox.ids[0];
}

/**
 * Fetches one page of a mailbox's threads, newest first.
 *
 * @param {(methodCalls: Array) => Promise<Object>} request
 * @param {Object} options
 * @param {string} options.mailboxId
 * @param {number} [options.position] How many threads to skip.
 * @param {number} [options.limit]
 * @returns {Promise<{rows: ThreadRow[], total: number, ids: string[]}>} total is how many threads
 *   the mailbox has; ids are the ids the query returned, including any that have no row.
 */
export async function fetchThreadPage(request, { mailboxId, position = 0, limit = PAGE_SIZE }) {
  const { query, emails, threads } = await request([
    [
      "Email/query",
      {
        filter: { inMailbox: mailboxId },
        sort: [{ property: "receivedAt", isAscending: false }],
        collapseThreads: true,
        position,
        limit,
        calculateTotal: true,
      },
      "query",
    ],
    [
      "Email/get",
      {
        "#ids": { resultOf: "query", name: "Email/query", path: "/ids" },
        properties: ["id", "threadId", "from", "subject", "receivedAt", "preview", "keywords"],
      },
      "emails",
    ],
    [
      "Thread/get",
      { "#ids": { resultOf: "emails", name: "Email/get", path: "/list/*/threadId" } },
      "threads",
    ],
  ]);
  const emailsById = new Map(emails.list.map((email) => [email.id, email]));
  const threadsById = new Map(threads.list.map((thread) => [thread.id, thread]));
  const rows = query.ids
    .filter((id) => emailsById.has(id))
    .map((id) => toRow(emailsById.get(id), threadsById.get(emailsById.get(id).threadId)));
  return { rows, total: query.total ?? position + rows.length, ids: query.ids };
}

function toRow(email, thread) {
  const sender = email.from?.[0];
  return {
    threadId: email.threadId,
    emailId: email.id,
    from: sender?.name || sender?.email || "Unknown sender",
    subject: email.subject || "(no subject)",
    preview: email.preview || "",
    receivedAt: email.receivedAt,
    unread: email.keywords?.$seen !== true,
    count: thread?.emailIds.length ?? 1,
  };
}

const SHOWN_ROW_FIELDS = ["threadId", "from", "count", "receivedAt", "subject", "preview", "unread"];

/**
 * Whether two rows look the same: every field a row shows is equal.
 *
 * @param {ThreadRow} a
 * @param {ThreadRow} b
 * @returns {boolean}
 */
export function sameRow(a, b) {
  return SHOWN_ROW_FIELDS.every((field) => a[field] === b[field]);
}

/**
 * Formats when an email arrived for a list row: the time if it was today, the day and month if
 * it was earlier this year, otherwise with the year as well.
 *
 * @param {string} iso
 * @param {Object} [options]
 * @param {Date} [options.now]
 * @param {string} [options.locale] The browser's by default.
 * @returns {string}
 */
export function formatRowDate(iso, { now = new Date(), locale } = {}) {
  const date = new Date(iso);
  let options;
  if (date.toDateString() === now.toDateString()) {
    options = { timeStyle: "short" };
  } else if (date.getFullYear() === now.getFullYear()) {
    options = { day: "numeric", month: "short" };
  } else {
    options = { day: "numeric", month: "short", year: "numeric" };
  }
  return new Intl.DateTimeFormat(locale, options).format(date);
}
