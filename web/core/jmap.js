// The JMAP session (RFC 8620). Requests carry the site's cookies; whoever is in front of the mail
// server adds its credentials.

const MAIL_CAPABILITY = "urn:ietf:params:jmap:mail";

/**
 * The mail server refused the request (401 or 403), or answered as if no one were signed in:
 * whoever is in front of it didn't add credentials it accepts.
 */
export class RequestRefused extends Error {
  name = "RequestRefused";
}

/**
 * @typedef {Object} Session
 * @property {string} username The account's name, or "" if the server didn't send one.
 * @property {string} accountId The id of the primary mail account.
 * @property {Object} raw The parsed session as the server sent it.
 */

/**
 * Fetches the JMAP session, sending the site's cookies.
 *
 * @param {Object} options
 * @param {typeof fetch} options.fetch
 * @param {string} options.sessionUrl The absolute URL of `/.well-known/jmap`.
 * @returns {Promise<Session>}
 * @throws {RequestRefused} The server answered 401 or 403, or with an anonymous session.
 * @throws {Error} The server can't be reached, or didn't answer with a session that has a mail account.
 */
export async function fetchSession({ fetch, sessionUrl }) {
  let response;
  try {
    response = await fetch(sessionUrl);
  } catch (error) {
    throw new Error(
      `Couldn't reach ${sessionUrl} (${error.message}). If the site's sign-in has expired, reloading the page signs you in again.`,
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new RequestRefused("The mail server refused the request.");
  }
  if (!response.ok) {
    throw new Error(`${sessionUrl} answered HTTP ${response.status}.`);
  }
  let session;
  try {
    session = await response.json();
  } catch {
    session = null;
  }
  if (session === null || typeof session !== "object" || Array.isArray(session)) {
    throw new Error(`${sessionUrl} didn't answer with a JMAP session.`);
  }
  const accountId = session.primaryAccounts?.[MAIL_CAPABILITY];
  if (typeof accountId !== "string" || accountId === "") {
    if (typeof session.username !== "string" || session.username === "") {
      throw new RequestRefused("The mail server got no credentials.");
    }
    throw new Error("The mail server's JMAP session has no mail account.");
  }
  return {
    username: typeof session.username === "string" ? session.username : "",
    accountId,
    raw: session,
  };
}
