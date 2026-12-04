// A JMAP client (RFC 8620, with the mail capability of RFC 8621).

import { SignInRequired } from "./auth.js";

const CORE = "urn:ietf:params:jmap:core";
const MAIL = "urn:ietf:params:jmap:mail";

/** The image types a download keeps; every other download is typed application/octet-stream. */
export const INLINE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"];

/** Common mislabels of inline image types, and the type each one means. */
export const INLINE_IMAGE_TYPE_ALIASES = { "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "image/x-png": "image/png" };

/**
 * The inline image type a MIME type names, ignoring case and parameters and reading aliases
 * as the type they mean, or null when it names none.
 *
 * @param {string|null|undefined} type  such as "IMAGE/PNG; name=x.png" or "image/jpg"
 * @returns {string|null}
 */
export function inlineImageType(type) {
  const bare = (type ?? "").split(";")[0].trim().toLowerCase();
  const meant = INLINE_IMAGE_TYPE_ALIASES[bare] ?? bare;
  return INLINE_IMAGE_TYPES.includes(meant) ? meant : null;
}

/**
 * Whether a MIME type names an inline image type (see inlineImageType).
 *
 * @param {string|null|undefined} type
 * @returns {boolean}
 */
export function isInlineImageType(type) {
  return inlineImageType(type) !== null;
}

/** A method-level error answer: ["error", {type, description}, callId]. */
export class JmapError extends Error {
  /**
   * @param {{type: string, description?: string, callId: string}} details
   */
  constructor({ type, description, callId }) {
    super(description ? `${type}: ${description}` : type);
    this.name = "JmapError";
    this.type = type;
    this.description = description;
    this.callId = callId;
  }
}

/**
 * Fills in a JMAP request: the core and mail capabilities plus `using`, a call id for each
 * call without one ("c" and its index), and the account id for every method except
 * Core/echo.
 *
 * @param {Array} methodCalls  [name, args, id?] triples
 * @param {Object} options
 * @param {string[]} options.using
 * @param {string} options.accountId
 * @returns {{using: string[], methodCalls: Array}}
 */
export function buildRequest(methodCalls, { using, accountId }) {
  return {
    using: [...new Set([CORE, MAIL, ...using])],
    methodCalls: methodCalls.map(([name, args = {}, callId], index) => {
      const filled = { ...args };
      if (name.includes("/") && name !== "Core/echo" && !("accountId" in filled)) {
        filled.accountId = accountId;
      }
      return [name, filled, callId ?? `c${index}`];
    }),
  };
}

/**
 * Expands a session's downloadUrl template.
 *
 * @param {string} template
 * @param {{accountId: string, blobId: string, type: string, name: string}} values
 * @returns {string}
 */
export function expandDownloadUrl(template, values) {
  return template.replace(/\{(accountId|blobId|type|name)\}/g, (_, key) => encodeURIComponent(values[key]));
}

async function problemDetails(response) {
  const answer = await response.json().catch(() => null);
  if (!answer || typeof answer !== "object") {
    return "";
  }
  const parts = [answer.type, answer.title, answer.detail].filter((part) => typeof part === "string");
  return parts.length > 0 ? ` (${parts.join(": ")})` : "";
}

/**
 * Creates a JMAP client.
 *
 * @param {Object} dependencies
 * @param {string} dependencies.server  JMAP's session is at <server>/.well-known/jmap
 * @param {typeof fetch} dependencies.fetch
 * @param {Object} dependencies.auth  from createAuth (mode "oauth": getAccessToken, signInAgain)
 *   or createProxyAuth (mode "none": refused)
 * @param {{error: Function}} [dependencies.log]
 */
export function createJmapClient({ server, fetch, auth, log = console }) {
  const sessionUrl = `${server}/.well-known/jmap`;
  let session = null;
  let accountId = null;
  let sessionRefetch = null;

  // With OAuth: fetch with the access token and no cookies. A 401 gets one retry with a
  // refreshed token; a second 401 signs in again. With "none": fetch with the site's cookies
  // for the proxy in front of the server, and a 401 asks the person to sign in to the site.
  async function authorisedFetch(url, init = {}) {
    if (auth.mode === "none") {
      const response = await fetch(url, { ...init, credentials: "same-origin" });
      if (response.status === 401) {
        auth.refused();
        throw new SignInRequired("The mail server refused the request.");
      }
      return response;
    }

    const send = (token) =>
      fetch(url, { ...init, credentials: "omit", headers: { ...init.headers, Authorization: `Bearer ${token}` } });
    let response = await send(await auth.getAccessToken());
    if (response.status === 401) {
      response = await send(await auth.getAccessToken({ force: true }));
      if (response.status === 401) {
        await auth.signInAgain();
        throw new SignInRequired("The mail server refused the sign-in. Signing in again.");
      }
    }
    return response;
  }

  /**
   * Fetches the JMAP session.
   *
   * @returns {Promise<Object>} the session
   */
  async function connect() {
    const response = await authorisedFetch(sessionUrl, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      throw new Error(`Couldn't fetch the JMAP session: HTTP ${response.status}${await problemDetails(response)}.`);
    }
    const fetched = await response.json();
    const mailAccount = fetched?.primaryAccounts?.[MAIL];
    if (typeof mailAccount !== "string") {
      throw new Error("The mail server has no mail account for you.");
    }
    session = fetched;
    accountId = mailAccount;
    return session;
  }

  function refetchSession() {
    if (!sessionRefetch) {
      sessionRefetch = connect()
        .catch((error) => log.error("Couldn't refetch the JMAP session:", error))
        .finally(() => {
          sessionRefetch = null;
        });
    }
  }

  /**
   * Sends method calls and resolves to the method responses. Throws a JmapError if any
   * response is an error.
   *
   * @param {Array} methodCalls  [name, args, id?] triples; args may leave out accountId
   * @param {{using?: string[]}} [options]  capabilities beyond core and mail
   * @returns {Promise<Array>}
   */
  async function request(methodCalls, { using = [] } = {}) {
    const body = buildRequest(methodCalls, { using, accountId });
    const response = await authorisedFetch(new URL(session.apiUrl, sessionUrl).href, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`The JMAP request failed: HTTP ${response.status}${await problemDetails(response)}.`);
    }
    const answer = await response.json();
    if (answer.sessionState !== undefined && answer.sessionState !== session.state) {
      refetchSession();
    }
    const failed = answer.methodResponses.find(([name]) => name === "error");
    if (failed) {
      const [, args, callId] = failed;
      throw new JmapError({ type: args.type, description: args.description, callId });
    }
    return answer.methodResponses;
  }

  /**
   * Downloads a blob. The server is asked for `type`; the Blob is typed with the inline image
   * type `type` names (see inlineImageType), else application/octet-stream.
   *
   * @param {string} blobId
   * @param {{type?: string, name?: string}} [details]
   * @returns {Promise<Blob>}
   */
  async function download(blobId, { type, name } = {}) {
    const url = expandDownloadUrl(session.downloadUrl, {
      accountId,
      blobId,
      type: type ?? "application/octet-stream",
      name: name ?? "download",
    });
    const response = await authorisedFetch(new URL(url, sessionUrl).href);
    if (!response.ok) {
      throw new Error(`Couldn't download ${name ?? blobId}: HTTP ${response.status}.`);
    }
    // A blob: URL runs at this page's origin, so a download that a browser could render as a
    // page or script (HTML, SVG) must never carry that type.
    return new Blob([await response.blob()], { type: inlineImageType(type) ?? "application/octet-stream" });
  }

  return {
    connect,
    request,
    download,
    get session() {
      return session;
    },
    get accountId() {
      return accountId;
    },
  };
}
