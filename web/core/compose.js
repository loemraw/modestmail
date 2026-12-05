// A new email: the addresses typed for it, what a reply or a forward fills it with, what sending it
// needs from the account, and the method calls that create it and send it (RFC 8621, sections 4
// and 7).

import { SUBMISSION_CAPABILITY } from "./jmap.js";
import { formatAddress, formatAddressList } from "./thread.js";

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
 * Writes addresses for a field such as To, so that parseAddresses reads them back: `Name <email>`,
 * or the bare email when there is no name, separated by commas. A name holding a comma, semicolon,
 * angle bracket or double quote is put in double quotes, without its own double quotes.
 *
 * @param {EmailAddress[]} list
 * @returns {string}
 */
export function addressesToText(list) {
  return list.map(addressToText).join(", ");
}

function addressToText({ name, email }) {
  if (!name) {
    return email;
  }
  const writtenName = /[,;<>"]/.test(name) ? `"${name.replaceAll('"', "")}"` : name;
  return `${writtenName} <${email}>`;
}

/**
 * The subject of a reply: the original's, after "Re: " unless it already starts with "Re:".
 *
 * @param {string | null | undefined} subject The original's subject; missing counts as "".
 * @returns {string}
 */
export function replySubject(subject) {
  const original = subject ?? "";
  return /^\s*re\s*:/i.test(original) ? original : `Re: ${original}`;
}

/**
 * The subject of a forward: the original's, after "Fwd: " unless it already starts with "Fwd:" or
 * "Fw:".
 *
 * @param {string | null | undefined} subject The original's subject; missing counts as "".
 * @returns {string}
 */
export function forwardSubject(subject) {
  const original = subject ?? "";
  return /^\s*(fwd?|fw)\s*:/i.test(original) ? original : `Fwd: ${original}`;
}

/**
 * Who a reply goes to. A reply goes to the original's Reply-To, else its sender; or, when the
 * original was sent from ownAddress, to the original's To. Reply all adds the original's To, and
 * copies its Cc. The own address is left out, and so is each address after its first appearance,
 * ignoring case.
 *
 * @param {Object} email The original, with from, to, cc and replyTo.
 * @param {string} ownAddress The address replies are sent from.
 * @param {Object} [options]
 * @param {boolean} [options.all] Reply all.
 * @returns {{to: EmailAddress[], cc: EmailAddress[]}}
 */
export function replyRecipients(email, ownAddress, { all = false } = {}) {
  const own = ownAddress.toLowerCase();
  const sender = email.from?.[0];
  let replyTo;
  if (sender && sender.email.toLowerCase() === own) {
    replyTo = email.to ?? [];
  } else if (isNonEmptyArray(email.replyTo)) {
    replyTo = email.replyTo;
  } else {
    replyTo = email.from ?? [];
  }
  const seen = new Set([own]);
  const firstAppearances = (list) =>
    list.filter((address) => {
      const key = address.email.toLowerCase();
      const isNew = !seen.has(key);
      seen.add(key);
      return isNew;
    });
  const to = firstAppearances(all ? [...replyTo, ...(email.to ?? [])] : replyTo);
  const cc = firstAppearances(all ? (email.cc ?? []) : []);
  return { to, cc };
}

/**
 * Quotes text for a reply: each line after "> ", and each empty line as ">".
 *
 * @param {string} text Lines end in LF, CRLF or CR.
 * @returns {string} Lines end in LF.
 */
export function quote(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}

const COMPOSER_TITLES = { reply: "Reply", replyAll: "Reply all", forward: "Forward" };
const BODY_TEXT_TYPES = new Set(["text/plain", "text/html"]);

/**
 * @typedef {Object} CarriedPart A file a new email carries from another, such as a forwarded
 *   email's attachment.
 * @property {string} blobId
 * @property {string} type
 * @property {string | null} name
 * @property {string} [charset] Only a part whose original names its character set has it.
 */

/**
 * What the composer opens with to reply to an email, reply to all, or forward it. A reply quotes
 * the original and names it in In-Reply-To and References. A forward carries the images and other
 * media in the original's body, in body order, then its attachments, each part once.
 *
 * @param {"reply" | "replyAll" | "forward"} kind
 * @param {Object} email The original, with id, messageId, references, from, to, cc, replyTo,
 *   subject, htmlBody and attachments.
 * @param {Object} options
 * @param {string} options.ownAddress The address the message is sent from.
 * @param {string} options.text The original's body as plain text.
 * @param {string} options.dateText The original's date as it is shown.
 * @returns {{title: string, to: string, cc: string, subject: string, body: string,
 *   inReplyTo?: string[], references?: string[], attachments: CarriedPart[],
 *   answers: {emailId: string, keyword: string}}} The `initial` for openComposer.
 */
export function composeInitial(kind, email, { ownAddress, text, dateText }) {
  const sender = email.from?.[0] ? formatAddress(email.from[0]) : "Unknown sender";
  if (kind === "forward") {
    const header = [
      "---------- Forwarded message ----------",
      `From: ${sender}`,
      `Date: ${dateText}`,
      `Subject: ${email.subject ?? ""}`,
      `To: ${formatAddressList(email.to)}`,
      ...(isNonEmptyArray(email.cc) ? [`Cc: ${formatAddressList(email.cc)}`] : []),
    ];
    return {
      title: COMPOSER_TITLES.forward,
      to: "",
      cc: "",
      subject: forwardSubject(email.subject),
      body: `\n\n${header.join("\n")}\n\n${text}`,
      attachments: forwardedParts(email).map(carriedPart),
      answers: { emailId: email.id, keyword: "$forwarded" },
    };
  }
  const { to, cc } = replyRecipients(email, ownAddress, { all: kind === "replyAll" });
  const threading = isNonEmptyArray(email.messageId)
    ? { inReplyTo: email.messageId, references: [...(email.references ?? []), ...email.messageId] }
    : {};
  return {
    title: COMPOSER_TITLES[kind],
    to: addressesToText(to),
    cc: addressesToText(cc),
    subject: replySubject(email.subject),
    body: `\n\nOn ${dateText}, ${sender} wrote:\n${quote(text)}`,
    ...threading,
    attachments: [],
    answers: { emailId: email.id, keyword: "$answered" },
  };
}

function forwardedParts(email) {
  const media = (email.htmlBody ?? []).filter((part) => !BODY_TEXT_TYPES.has((part.type ?? "").toLowerCase()));
  const mediaIds = new Set(media.map((part) => part.partId));
  // RFC 8621 lists an inline image in an HTML branch of a multipart/alternative in both htmlBody
  // and attachments.
  const attachments = (email.attachments ?? []).filter((part) => !mediaIds.has(part.partId));
  return [...media, ...attachments];
}

function carriedPart({ blobId, type, name, charset }) {
  return { blobId, type, name, ...(charset ? { charset } : {}) };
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
 * one, it is created in Sent. With attachments, the text is followed by them, in a
 * multipart/mixed, each with its character set when it has one.
 *
 * @param {Object} message
 * @param {Identity} message.identity
 * @param {string | null} message.draftsId
 * @param {string} message.sentId
 * @param {EmailAddress[]} message.to Left out of the email when empty.
 * @param {EmailAddress[]} message.cc Left out of the email when empty.
 * @param {string} message.subject
 * @param {string} message.body
 * @param {string[]} [message.inReplyTo] Message-IDs; left out of the email when empty.
 * @param {string[]} [message.references] Message-IDs; left out of the email when empty.
 * @param {CarriedPart[]} [message.attachments]
 * @returns {[string, Object, string]} An Email/set call with call id "draft", creating "draft".
 */
export function buildEmailCall({ identity, draftsId, sentId, to, cc, subject, body, inReplyTo, references, attachments }) {
  const textPart = { partId: "body", type: "text/plain" };
  const email = {
    mailboxIds: { [draftsId ?? sentId]: true },
    keywords: draftsId ? { $draft: true, $seen: true } : { $seen: true },
    from: [{ name: identity.name || null, email: identity.email }],
    ...(to.length ? { to } : {}),
    ...(cc.length ? { cc } : {}),
    ...(isNonEmptyArray(identity.replyTo) ? { replyTo: identity.replyTo } : {}),
    ...(isNonEmptyArray(identity.bcc) ? { bcc: identity.bcc } : {}),
    ...(isNonEmptyArray(inReplyTo) ? { inReplyTo } : {}),
    ...(isNonEmptyArray(references) ? { references } : {}),
    subject,
    bodyValues: { body: { value: body } },
    ...(isNonEmptyArray(attachments)
      ? {
          bodyStructure: {
            type: "multipart/mixed",
            subParts: [textPart, ...attachments.map((attachment) => ({ ...carriedPart(attachment), disposition: "attachment" }))],
          },
        }
      : { textBody: [textPart] }),
  };
  return ["Email/set", { create: { draft: email } }, "draft"];
}

/**
 * The method call that adds a keyword to an email, such as "$answered" once it is replied to.
 *
 * @param {string} emailId
 * @param {string} keyword
 * @returns {[string, Object, string]} An Email/set call with call id "keyword".
 */
export function buildKeywordCall(emailId, keyword) {
  return ["Email/set", { update: { [emailId]: { [`keywords/${keyword}`]: true } } }, "keyword"];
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
