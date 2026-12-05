// One thread: what to ask the server for, the parts of each email's body, how its addresses, dates
// and attachments' sizes read, the address of the page that opens it, and marking its emails read
// or unread.

const EMAIL_PROPERTIES = [
  "id",
  "threadId",
  "mailboxIds",
  "keywords",
  "messageId",
  "references",
  "from",
  "to",
  "cc",
  "replyTo",
  "subject",
  "receivedAt",
  "htmlBody",
  "bodyValues",
  "attachments",
];
const BODY_PROPERTIES = ["partId", "blobId", "type", "charset", "cid", "name", "disposition", "size"];
const MAX_BODY_VALUE_BYTES = 1048576;
const SIZE_UNITS = [
  ["gigabyte", 1000 ** 3],
  ["megabyte", 1000 ** 2],
  ["kilobyte", 1000],
];

/**
 * @typedef {Object} Thread
 * @property {string} id
 * @property {Object[]} emails The thread's emails as Email/get returns them, oldest first.
 */

/**
 * Fetches a thread with every one of its emails, whatever mailbox each is in.
 *
 * @param {(methodCalls: Array) => Promise<Object>} request
 * @param {string} threadId
 * @returns {Promise<Thread|null>} null when the server has no such thread.
 */
export async function fetchThread(request, threadId) {
  const { thread, emails } = await request([
    ["Thread/get", { ids: [threadId] }, "thread"],
    [
      "Email/get",
      {
        "#ids": { resultOf: "thread", name: "Thread/get", path: "/list/*/emailIds" },
        properties: EMAIL_PROPERTIES,
        fetchHTMLBodyValues: true,
        maxBodyValueBytes: MAX_BODY_VALUE_BYTES,
        bodyProperties: BODY_PROPERTIES,
      },
      "emails",
    ],
  ]);
  const found = thread.list.find((candidate) => candidate.id === threadId);
  if (!found) {
    return null;
  }
  const emailsById = new Map(emails.list.map((email) => [email.id, email]));
  return {
    id: found.id,
    emails: found.emailIds.filter((id) => emailsById.has(id)).map((id) => emailsById.get(id)),
  };
}

/**
 * @typedef {Object} BodyPart
 * @property {"html"|"text"|"image"} kind
 * @property {string} [value] An HTML or text part's text.
 * @property {boolean} [truncated] Whether the server cut an HTML or text part's value short.
 * @property {string} [partId] An image's part id.
 * @property {string} [name] An image's file name, or "" when it has none.
 */

/**
 * The parts of an email's body that can be shown, in htmlBody order: those imagePartIds names as
 * images, and the others as text or HTML. Parts of other types, such as images imagePartIds
 * doesn't name, and parts without a body value are left out.
 *
 * @param {Object} email With htmlBody and bodyValues.
 * @param {Object} [options]
 * @param {Set<string>} [options.imagePartIds] The part ids of the body's parts shown as images.
 * @returns {BodyPart[]}
 */
export function bodyParts(email, { imagePartIds = new Set() } = {}) {
  const parts = [];
  for (const part of email.htmlBody ?? []) {
    if (imagePartIds.has(part.partId)) {
      parts.push({ kind: "image", partId: part.partId, name: part.name ?? "" });
      continue;
    }
    const bodyValue = email.bodyValues?.[part.partId];
    const type = (part.type ?? "").toLowerCase();
    if (!bodyValue || (type !== "text/html" && type !== "text/plain")) {
      continue;
    }
    parts.push({ kind: type === "text/html" ? "html" : "text", value: bodyValue.value, truncated: bodyValue.isTruncated === true });
  }
  return parts;
}

/**
 * Writes an address as "Name <email>", or just the email when it has no name.
 *
 * @param {{name?: string|null, email: string}} address
 * @returns {string}
 */
export function formatAddress({ name, email }) {
  return name ? `${name} <${email}>` : email;
}

/**
 * Writes a list of addresses separated by commas.
 *
 * @param {Array<{name?: string|null, email: string}>|null|undefined} list
 * @returns {string} "" for a missing or empty list.
 */
export function formatAddressList(list) {
  return (list ?? []).map(formatAddress).join(", ");
}

/**
 * Formats when an email arrived for the reader: the date and the time.
 *
 * @param {string} iso
 * @param {Object} [options]
 * @param {string} [options.locale] The browser's by default.
 * @returns {string}
 */
export function formatEmailDate(iso, { locale } = {}) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}

/**
 * Writes an attachment's size in decimal units: in bytes below 1000, otherwise in the largest of
 * kilobytes, megabytes and gigabytes that is no more than the size, to at most one decimal place.
 *
 * @param {number} bytes
 * @param {Object} [options]
 * @param {string} [options.locale] The browser's by default.
 * @returns {string} Such as "245 bytes" or "1.5 kB" in English.
 */
export function formatSize(bytes, { locale } = {}) {
  const unit = SIZE_UNITS.find(([, factor]) => bytes >= factor);
  if (!unit) {
    return new Intl.NumberFormat(locale, { style: "unit", unit: "byte", unitDisplay: "long" }).format(bytes);
  }
  const [name, factor] = unit;
  return new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short", maximumFractionDigits: 1 }).format(bytes / factor);
}

/**
 * The id of the thread a page address's hash names.
 *
 * @param {string} hash Such as location.hash: "" or a string starting with "#".
 * @returns {string|null} null when the hash names no thread.
 */
export function threadIdFromHash(hash) {
  return new URLSearchParams(hash.slice(1)).get("thread") || null;
}

/**
 * The hash of the page address that opens a thread.
 *
 * @param {string} id
 * @returns {string}
 */
export function threadHash(id) {
  return "#thread=" + encodeURIComponent(id);
}

/**
 * The ids of a thread's emails that haven't been read: those without the $seen keyword.
 *
 * @param {Thread} thread
 * @returns {string[]} In thread order.
 */
export function unreadEmailIds(thread) {
  return thread.emails.filter((email) => email.keywords?.$seen !== true).map((email) => email.id);
}

/**
 * The email that marking a thread unread marks: the newest of its emails in the Inbox, the one
 * the Inbox's row for the thread shows. When none is in the Inbox, the thread's newest email.
 *
 * @param {Thread} thread
 * @param {string} inboxId
 * @returns {string|null} null for a thread with no emails.
 */
export function emailToMarkUnread(thread, inboxId) {
  const newestInInbox = thread.emails.findLast((email) => email.mailboxIds?.[inboxId]);
  return (newestInInbox ?? thread.emails.at(-1))?.id ?? null;
}

/**
 * The Email/set call that marks emails read, or unread.
 *
 * @param {string[]} ids
 * @param {boolean} seen
 * @returns {[string, Object, string]}
 */
export function buildSeenCall(ids, seen) {
  const update = Object.fromEntries(ids.map((id) => [id, { "keywords/$seen": seen ? true : null }]));
  return ["Email/set", { update }, "seen"];
}

/**
 * Marks emails read, or unread.
 *
 * @param {(methodCalls: Array) => Promise<Object>} request
 * @param {string[]} ids
 * @param {boolean} seen
 * @returns {Promise<void>}
 * @throws {RequestRefused|MethodError} As the requester throws them.
 * @throws {Error} The server didn't change an email, saying why, or didn't say whether it
 *   changed each one.
 */
export async function setSeen(request, ids, seen) {
  const { seen: answer } = await request([buildSeenCall(ids, seen)]);
  const failure = ids.map((id) => answer?.notUpdated?.[id]).find(Boolean);
  if (failure) {
    throw new Error(failure.description || failure.type);
  }
  if (!ids.every((id) => Object.hasOwn(answer?.updated ?? {}, id))) {
    throw new Error("The mail server didn't say whether it was changed.");
  }
}
