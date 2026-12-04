// The JMAP requests the core makes: mailboxes, a page of threads, one thread, and updates.

const MAILBOX_PROPERTIES = ["id", "name", "role", "parentId", "sortOrder", "totalEmails", "unreadEmails", "totalThreads", "unreadThreads"];
const LIST_PROPERTIES = ["id", "threadId", "mailboxIds", "keywords", "from", "to", "subject", "receivedAt", "preview", "hasAttachment"];
const READER_PROPERTIES = [
  ...["id", "threadId", "mailboxIds", "keywords", "from", "to", "cc", "replyTo", "subject", "sentAt", "receivedAt"],
  ...["htmlBody", "textBody", "attachments", "bodyValues"],
];
const BODY_PROPERTIES = ["partId", "blobId", "size", "name", "type", "charset", "disposition", "cid"];
const MAX_BODY_VALUE_BYTES = 1048576;

function responsesById(methodResponses) {
  return Object.fromEntries(methodResponses.map(([, args, callId]) => [callId, args]));
}

/**
 * @param {(methodCalls: Array) => Promise<Array>} request  jmap.request or mail.jmap
 * @returns {Promise<Object[]>} every mailbox
 */
export async function fetchMailboxes(request) {
  const responses = responsesById(await request([["Mailbox/get", { ids: null, properties: MAILBOX_PROPERTIES }, "mailboxes"]]));
  return responses.mailboxes.list;
}

/**
 * A page of a view's threads, newest first by default: each thread's list email and the
 * thread, in one request.
 *
 * @param {(methodCalls: Array) => Promise<Array>} request
 * @param {{filter: Object, sort: Object[]}} view
 * @param {number} position
 * @param {number} limit
 * @returns {Promise<{rows: {email: Object, thread: Object}[], total: number}>}
 */
export async function fetchThreadPage(request, view, position, limit) {
  const responses = responsesById(
    await request([
      ["Email/query", { filter: view.filter, sort: view.sort, collapseThreads: true, position, limit, calculateTotal: true }, "query"],
      ["Email/get", { "#ids": { resultOf: "query", name: "Email/query", path: "/ids" }, properties: LIST_PROPERTIES }, "emails"],
      ["Thread/get", { "#ids": { resultOf: "emails", name: "Email/get", path: "/list/*/threadId" } }, "threads"],
    ]),
  );
  const emails = new Map(responses.emails.list.map((email) => [email.id, email]));
  const threads = new Map(responses.threads.list.map((thread) => [thread.id, thread]));
  const rows = responses.query.ids
    .filter((id) => emails.has(id))
    .map((id) => {
      const email = emails.get(id);
      return { email, thread: threads.get(email.threadId) ?? { id: email.threadId, emailIds: [email.id] } };
    });
  return { rows, total: responses.query.total ?? position + rows.length };
}

/**
 * A thread and its emails, oldest first, with their bodies.
 *
 * @param {(methodCalls: Array) => Promise<Array>} request
 * @param {string} threadId
 * @returns {Promise<{thread: {id: string, emailIds: string[]}, emails: Object[]}|null>} null if the thread is gone
 */
export async function fetchThread(request, threadId) {
  const responses = responsesById(
    await request([
      ["Thread/get", { ids: [threadId] }, "thread"],
      [
        "Email/get",
        {
          "#ids": { resultOf: "thread", name: "Thread/get", path: "/list/*/emailIds" },
          properties: READER_PROPERTIES,
          fetchHTMLBodyValues: true,
          maxBodyValueBytes: MAX_BODY_VALUE_BYTES,
          bodyProperties: BODY_PROPERTIES,
        },
        "emails",
      ],
    ]),
  );
  const thread = responses.thread.list[0];
  if (!thread) {
    return null;
  }
  const byId = new Map(responses.emails.list.map((email) => [email.id, email]));
  return { thread, emails: thread.emailIds.filter((id) => byId.has(id)).map((id) => byId.get(id)) };
}

/**
 * Sends an Email/set update and throws if any email wasn't updated.
 *
 * @param {(methodCalls: Array) => Promise<Array>} request
 * @param {Object<string, Object>} update  email id → patch
 */
export async function updateEmails(request, update) {
  const responses = responsesById(await request([["Email/set", { update }, "set"]]));
  const failures = Object.values(responses.set.notUpdated ?? {});
  if (failures.length > 0) {
    throw new Error(failures[0].description ?? failures[0].type);
  }
}
