// A new email: the addresses typed for it, what sending it needs from the account, and the method
// calls that create it and send it (RFC 8621, sections 4 and 7).

import { SUBMISSION_CAPABILITY } from "./jmap.js";

/**
 * @typedef {Object} EmailAddress
 * @property {string | null} name
 * @property {string} email
 */

/**
 * @typedef {Object} Identity
 * @property {string} id
 * @property {string} name
 * @property {string} email
 * @property {EmailAddress[] | null} [replyTo]
 * @property {EmailAddress[] | null} [bcc]
 */

/**
 * Reads the addresses typed into a field such as To: `casey@example.test`,
 * `Casey Test <casey@example.test>` or `"Test, Casey" <casey@example.test>`, separated by commas
 * or semicolons.
 *
 * @param {string} text
 * @returns {{addresses: EmailAddress[], invalid: string[]}} invalid holds each entry that isn't
 *   a valid address, as typed.
 */
export function parseAddresses(text) {
  const addresses = [];
  const invalid = [];
  for (const entry of splitEntries(text)) {
    const address = parseEntry(entry);
    if (address) {
      addresses.push(address);
    } else {
      invalid.push(entry);
    }
  }
  return { addresses, invalid };
}

function splitEntries(text) {
  const entries = [];
  let current = "";
  let inQuotes = false;
  let inAngleBrackets = false;
  for (const character of text) {
    if (character === '"' && !inAngleBrackets) {
      inQuotes = !inQuotes;
    } else if (character === "<" && !inQuotes) {
      inAngleBrackets = true;
    } else if (character === ">" && !inQuotes) {
      inAngleBrackets = false;
    } else if ((character === "," || character === ";") && !inQuotes && !inAngleBrackets) {
      entries.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  entries.push(current);
  return entries.map((entry) => entry.trim()).filter((entry) => entry !== "");
}

function parseEntry(entry) {
  const named = entry.match(/^(.*?)\s*<([^<>]*)>$/s);
  if (!named) {
    return isValidEmail(entry) ? { name: null, email: entry } : null;
  }
  const email = named[2].trim();
  if (!isValidEmail(email) || hasAngleBracketOutsideQuotes(named[1])) {
    return null;
  }
  const name = named[1].trim().replace(/^"(.*)"$/s, "$1");
  return { name: name || null, email };
}

function isValidEmail(text) {
  const parts = text.split("@");
  return parts.length === 2 && parts[0] !== "" && parts[1] !== "" && !/\s/.test(text);
}

function hasAngleBracketOutsideQuotes(text) {
  let inQuotes = false;
  for (const character of text) {
    if (character === '"') {
      inQuotes = !inQuotes;
    } else if ((character === "<" || character === ">") && !inQuotes) {
      return true;
    }
  }
  return false;
}

/**
 * Finds what sending needs from the account, in one request: the identity to send from, the
 * Drafts mailbox if there is one, and the Sent mailbox.
 *
 * @param {(methodCalls: Array, options?: {using?: string[]}) => Promise<Object>} request
 * @param {string} username The session's username: the identity with this address is chosen,
 *   ignoring case, else the first.
 * @returns {Promise<{identity: Identity, draftsId: string | null, sentId: string}>}
 * @throws {Error} The account has no identity, or no Sent mailbox.
 */
export async function fetchSendingSetup(request, username) {
  const { drafts, sent, identities } = await request(
    [
      ["Mailbox/query", { filter: { role: "drafts" } }, "drafts"],
      ["Mailbox/query", { filter: { role: "sent" } }, "sent"],
      ["Identity/get", { ids: null }, "identities"],
    ],
    { using: [SUBMISSION_CAPABILITY] },
  );
  if (identities.list.length === 0) {
    throw new Error("This account has no identity to send from.");
  }
  if (sent.ids.length === 0) {
    throw new Error("The account has no Sent mailbox.");
  }
  const wanted = username.toLowerCase();
  const identity = identities.list.find((candidate) => candidate.email.toLowerCase() === wanted) ?? identities.list[0];
  return { identity, draftsId: drafts.ids[0] ?? null, sentId: sent.ids[0] };
}

/**
 * The method call that creates a plain-text email from the identity, with the identity's Reply-To
 * and Bcc if it has them. With a Drafts mailbox, the email is created there as a draft; without
 * one, it is created in Sent.
 *
 * @param {Object} message
 * @param {Identity} message.identity
 * @param {string | null} message.draftsId
 * @param {string} message.sentId
 * @param {EmailAddress[]} message.to Left out of the email when empty.
 * @param {EmailAddress[]} message.cc Left out of the email when empty.
 * @param {string} message.subject
 * @param {string} message.body
 * @returns {[string, Object, string]} An Email/set call with call id "draft", creating "draft".
 */
export function buildEmailCall({ identity, draftsId, sentId, to, cc, subject, body }) {
  const email = {
    mailboxIds: { [draftsId ?? sentId]: true },
    keywords: draftsId ? { $draft: true, $seen: true } : { $seen: true },
    from: [{ name: identity.name || null, email: identity.email }],
    ...(to.length ? { to } : {}),
    ...(cc.length ? { cc } : {}),
    ...(isNonEmptyArray(identity.replyTo) ? { replyTo: identity.replyTo } : {}),
    ...(isNonEmptyArray(identity.bcc) ? { bcc: identity.bcc } : {}),
    subject,
    bodyValues: { body: { value: body } },
    textBody: [{ partId: "body", type: "text/plain" }],
  };
  return ["Email/set", { create: { draft: email } }, "draft"];
}

function isNonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0;
}

/**
 * The method call that sends a created email. With a Drafts mailbox, it also moves the email to
 * Sent and takes away its draft keyword once it is sent.
 *
 * @param {Object} submission
 * @param {Identity} submission.identity
 * @param {string} submission.emailId
 * @param {string | null} submission.draftsId
 * @param {string} submission.sentId
 * @returns {[string, Object, string]} An EmailSubmission/set call with call id "send", creating
 *   "send".
 */
export function buildSubmissionCall({ identity, emailId, draftsId, sentId }) {
  const submission = {
    create: { send: { identityId: identity.id, emailId } },
  };
  if (draftsId) {
    submission.onSuccessUpdateEmail = {
      "#send": { [`mailboxIds/${draftsId}`]: null, [`mailboxIds/${sentId}`]: true, "keywords/$draft": null },
    };
  }
  return ["EmailSubmission/set", submission, "send"];
}

/** The server answered that it didn't create an object (RFC 8620, section 5.3). */
export class NotCreated extends Error {
  name = "NotCreated";
}

/**
 * The id of the object a /set call created under a creation id.
 *
 * @param {Object} response The /set call's response arguments.
 * @param {string} creationId
 * @returns {string}
 * @throws {NotCreated} The server answered that it didn't create the object: the message is its
 *   description of why, else the error's type.
 * @throws {Error} The answer says neither that the object was created nor that it wasn't.
 */
export function createdId(response, creationId) {
  const created = response?.created?.[creationId];
  if (typeof created?.id === "string") {
    return created.id;
  }
  const failure = response?.notCreated?.[creationId];
  if (failure) {
    throw new NotCreated(failure.description ?? failure.type);
  }
  throw new Error("The mail server didn't say whether it was created.");
}
