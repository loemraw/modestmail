// The JMAP session and method calls (RFC 8620). Requests carry the site's cookies; whoever is in
// front of the mail server adds its credentials.

const CORE_CAPABILITY = "urn:ietf:params:jmap:core";
const DEFAULT_MAX_CONCURRENT_UPLOAD = 4;
const DEFAULT_MAX_OBJECTS_IN_GET = 500;
const MAIL_CAPABILITY = "urn:ietf:params:jmap:mail";

/** The capability for sending mail (RFC 8621, section 1.3.2). */
export const SUBMISSION_CAPABILITY = "urn:ietf:params:jmap:submission";

/**
 * The mail server refused the request (401 or 403), or answered as if no one were signed in:
 * whoever is in front of it didn't add credentials it accepts.
 */
export class RequestRefused extends Error {
  name = "RequestRefused";
}

/** A JMAP method answered with an error (RFC 8620, section 3.6.2). */
export class MethodError extends Error {
  name = "MethodError";

  /**
   * @param {string} message
   * @param {string} type The error's type, such as "invalidArguments".
   */
  constructor(message, type) {
    super(message);
    this.type = type;
  }
}

function unreachable(url, error) {
  return new Error(
    `Couldn't reach ${url} (${error.message}). If the site's sign-in has expired, reloading the page signs you in again.`,
  );
}

/**
 * @typedef {Object} Session
 * @property {string} username The account's name, or "" if the server didn't send one.
 * @property {string} accountId The id of the primary mail account.
 * @property {string} apiUrl The absolute URL method calls are posted to.
 * @property {number} maxObjectsInGet How many objects one get or result reference may ask for: the
 *   server's limit, or 500 if it doesn't say.
 * @property {boolean} canSend Whether the server offers sending mail: its capabilities include
 *   submission.
 * @property {string} downloadUrl The session's downloadUrl template as the server sent it, or "" if
 *   it sent none.
 * @property {string} eventSourceUrl The URL template of the server's event source for push (RFC 8620,
 *   section 7.3), as the server sent it, or "" if it sent none.
 * @property {string} uploadUrl The session's uploadUrl template as the server sent it, or "" if it
 *   sent none.
 * @property {number | null} maxSizeUpload The largest file, in bytes, the server takes in one
 *   upload, or null if it doesn't say.
 * @property {number} maxConcurrentUpload How many uploads the server takes at once: its limit, or
 *   4 if it doesn't say.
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
    throw unreachable(sessionUrl, error);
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
  let apiUrl;
  try {
    apiUrl = new URL(session.apiUrl, sessionUrl).href;
  } catch {
    apiUrl = "";
  }
  if (typeof session.apiUrl !== "string" || session.apiUrl === "" || apiUrl === "") {
    throw new Error("The mail server's JMAP session has no API URL.");
  }
  const core = session.capabilities?.[CORE_CAPABILITY];
  return {
    username: typeof session.username === "string" ? session.username : "",
    accountId,
    apiUrl,
    maxObjectsInGet: isPositiveInteger(core?.maxObjectsInGet) ? core.maxObjectsInGet : DEFAULT_MAX_OBJECTS_IN_GET,
    canSend: Object.hasOwn(session.capabilities ?? {}, SUBMISSION_CAPABILITY),
    downloadUrl: typeof session.downloadUrl === "string" ? session.downloadUrl : "",
    eventSourceUrl: typeof session.eventSourceUrl === "string" ? session.eventSourceUrl : "",
    uploadUrl: typeof session.uploadUrl === "string" ? session.uploadUrl : "",
    maxSizeUpload: isPositiveInteger(core?.maxSizeUpload) ? core.maxSizeUpload : null,
    maxConcurrentUpload: isPositiveInteger(core?.maxConcurrentUpload) ? core.maxConcurrentUpload : DEFAULT_MAX_CONCURRENT_UPLOAD,
    raw: session,
  };
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

/**
 * Fills in one of the session's URL templates, such as its downloadUrl (RFC 8620, section 2):
 * each {name} that values has becomes its value, percent-encoded.
 *
 * @param {string} template
 * @param {Object<string, string>} values
 * @param {string} baseUrl The session's URL, which a relative template is resolved against.
 * @returns {string} The absolute URL.
 */
export function fillUrlTemplate(template, values, baseUrl) {
  const filled = template.replace(/\{(\w+)\}/g, (placeholder, name) =>
    Object.hasOwn(values, name) ? encodeURIComponent(values[name]) : placeholder,
  );
  return new URL(filled, baseUrl).href;
}

/**
 * Downloads a blob, sending the site's cookies.
 *
 * @param {Object} options
 * @param {typeof fetch} options.fetch
 * @param {string} options.url The blob's download URL, filled in from the session's downloadUrl.
 * @returns {Promise<Uint8Array>} The blob's bytes.
 * @throws {RequestRefused} The server answered 401 or 403.
 * @throws {Error} The server can't be reached, or answered with another HTTP error.
 */
export async function fetchBlob({ fetch, url }) {
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw unreachable(url, error);
  }
  if (response.status === 401 || response.status === 403) {
    throw new RequestRefused("The mail server refused the request.");
  }
  if (!response.ok) {
    throw new Error(`${url} answered HTTP ${response.status}.`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Creates the function that uploads files (RFC 8620, section 6.1), sending the site's cookies.
 *
 * @param {Object} options
 * @param {typeof fetch} options.fetch
 * @param {string} options.url The upload URL, filled in from the session's uploadUrl.
 * @param {number} options.maxConcurrent How many uploads may be in flight at once; the others wait,
 *   and start in the order they were asked for.
 * @returns {(body: Blob, options: {type: string, signal?: AbortSignal}) => Promise<{blobId: string, type: string, size: number}>}
 *   Posts body with type as its Content-Type, and resolves to the blob the server made of it. An
 *   upload whose signal aborts while it waits is never posted, and rejects with the signal's
 *   reason; one that aborts once posted rejects as fetch does.
 * @throws {RequestRefused} The server answered 401 or 403.
 * @throws {Error} The server can't be reached, answered with another HTTP error (the message is
 *   the problem's detail when it has one), or answered without a blob id.
 */
export function createUploader({ fetch, url, maxConcurrent }) {
  let inFlight = 0;
  const waiting = [];

  function startWaiting() {
    while (inFlight < maxConcurrent && waiting.length > 0) {
      waiting.shift()();
    }
  }

  function takeTurn(signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const stopWaiting = () => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(signal.reason);
      };
      const start = () => {
        signal?.removeEventListener("abort", stopWaiting);
        inFlight += 1;
        resolve();
      };
      signal?.addEventListener("abort", stopWaiting, { once: true });
      waiting.push(start);
      startWaiting();
    });
  }

  async function post(body, type, signal) {
    let response;
    try {
      response = await fetch(url, { method: "POST", headers: { "Content-Type": type }, body, signal });
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      throw unreachable(url, error);
    }
    if (response.status === 401 || response.status === 403) {
      throw new RequestRefused("The mail server refused the request.");
    }
    const answer = await response.json().catch(() => {
      signal?.throwIfAborted();
      return null;
    });
    if (!response.ok) {
      throw new Error(typeof answer?.detail === "string" ? answer.detail : `${url} answered HTTP ${response.status}.`);
    }
    if (typeof answer?.blobId !== "string") {
      throw new Error("The mail server's answer to an upload has no blob id.");
    }
    return { blobId: answer.blobId, type: answer.type, size: answer.size };
  }

  return async function upload(body, { type, signal } = {}) {
    await takeTurn(signal);
    try {
      return await post(body, type, signal);
    } finally {
      inFlight -= 1;
      startWaiting();
    }
  };
}

/**
 * Creates the function that sends JMAP method calls.
 *
 * @param {Object} options
 * @param {typeof fetch} options.fetch
 * @param {string} options.apiUrl The session's API URL.
 * @param {string} options.accountId Added to every call's arguments that don't name an account.
 * @returns {(methodCalls: Array<[string, Object, string]>, options?: {using?: string[]}) => Promise<Object<string, Object>>}
 *   Sends `[name, arguments, callId]` calls in one request and resolves to each call's response
 *   arguments by call id. The request uses the core and mail capabilities, plus any in `using`.
 *
 *   Only the first response for each call id is kept; a later one with the same id is left out,
 *   even an error. A call can make the server answer twice under its id: EmailSubmission/set's
 *   onSuccessUpdateEmail adds an implicit Email/set after the submission's own response (RFC
 *   8621, section 7.5), so the submission's response is the one kept, and an email that was sent
 *   but couldn't be moved to Sent afterwards doesn't count as a failed send.
 * @throws {RequestRefused} The server answered 401 or 403.
 * @throws {MethodError} A method answered with an error in the first response for its call id.
 * @throws {Error} The server can't be reached, or didn't answer with method responses.
 */
export function createRequester({ fetch, apiUrl, accountId }) {
  return async function request(methodCalls, { using = [] } = {}) {
    const body = {
      using: [...new Set([CORE_CAPABILITY, MAIL_CAPABILITY, ...using])],
      methodCalls: methodCalls.map(([name, args, callId]) => [name, { accountId, ...args }, callId]),
    };
    let response;
    try {
      response = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw unreachable(apiUrl, error);
    }
    if (response.status === 401 || response.status === 403) {
      throw new RequestRefused("The mail server refused the request.");
    }
    const answer = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = typeof answer?.detail === "string" ? answer.detail : "";
      throw new Error(`${apiUrl} answered HTTP ${response.status}${detail ? `: ${detail}` : "."}`);
    }
    if (!Array.isArray(answer?.methodResponses)) {
      throw new Error(`${apiUrl} didn't answer with JMAP method responses.`);
    }
    const results = {};
    for (const [name, args, callId] of answer.methodResponses) {
      if (Object.hasOwn(results, callId)) {
        continue;
      }
      if (name === "error") {
        throw new MethodError(`${callId}: ${args.description ?? args.type}`, args.type);
      }
      results[callId] = args;
    }
    return results;
  };
}
