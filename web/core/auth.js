// Sign-in. With "oauth" (the default): OAuth 2.0's authorization code grant with PKCE, against
// the mail server's own authorization server; the page holds no credentials and draws no
// sign-in form. With "none": a proxy in front of the mail server signs people in and adds the
// server's credentials, so the page only sends the site's cookies.

const PENDING_KEY = "modestmail:pending";
const LAST_REDIRECT_KEY = "modestmail:last-sign-in-redirect";
const LAST_CLIENT_RESET_KEY = "modestmail:last-client-reset";
const REFRESH_LOCK = "modestmail-refresh";
const REFRESH_MARGIN = 60_000;
const LOOP_WINDOW = 10_000;
const DEFAULT_LIFETIME_SECONDS = 3600;
// The server's 401s may challenge for Basic credentials; sending none keeps the browser from
// answering with its own password dialog.
const NO_CREDENTIALS = "omit";

export const STATE_MISMATCH = "The sign-in response didn't match a sign-in this page started.";
export const ISSUER_MISMATCH = "The sign-in response came from a different server.";
export const SIGN_IN_LOOP =
  "The mail server sent this page back without signing you in. Sign in again, or check the server's sign-in settings.";

/** Thrown where signing in again has started, or can't happen without the person. */
export class SignInRequired extends Error {
  constructor(message = "Signing in again.") {
    super(message);
    this.name = "SignInRequired";
  }
}

/**
 * base64url without padding.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * The PKCE S256 challenge for a verifier: base64url(SHA-256(verifier)).
 *
 * @param {string} verifier
 * @param {Crypto} crypto
 * @returns {Promise<string>}
 */
export async function codeChallenge(verifier, crypto) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/**
 * Finds the authorization server's endpoints: the issuer from the server's protected-resource
 * metadata if it has some, else the server itself; then the issuer's authorization-server
 * metadata, or failing that its OpenID configuration.
 *
 * @param {string} server
 * @param {typeof fetch} fetch
 * @returns {Promise<Object>} the metadata, with at least authorization_endpoint and token_endpoint
 */
export async function discover(server, fetch) {
  let issuer = server;
  const resource = await getJson(fetch, `${server}/.well-known/oauth-protected-resource`);
  if (resource && Array.isArray(resource.authorization_servers) && typeof resource.authorization_servers[0] === "string") {
    issuer = resource.authorization_servers[0].replace(/\/+$/, "");
  }
  for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
    const metadata = await getJson(fetch, `${issuer}${path}`);
    if (metadata && typeof metadata.authorization_endpoint === "string" && typeof metadata.token_endpoint === "string") {
      return metadata;
    }
  }
  throw new Error(`Couldn't find the sign-in settings of ${issuer}: it publishes no OAuth authorization server metadata.`);
}

// The JSON of a 200 answer, or null for anything else, including a network error.
async function getJson(fetch, url) {
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, credentials: NO_CREDENTIALS });
    if (response.status !== 200) {
      return null;
    }
    return await response.json();
  } catch {
    return null;
  }
}

class OAuthError extends Error {
  constructor(status, answer) {
    const code = typeof answer?.error === "string" ? answer.error : null;
    const description = typeof answer?.error_description === "string" ? `: ${answer.error_description}` : "";
    super(`${code ?? `HTTP ${status}`}${description}`);
    this.name = "OAuthError";
    this.status = status;
    this.code = code;
  }

  /** Whether the server refused the request, as opposed to failing to answer it. */
  get refused() {
    return (this.status === 400 || this.status === 401) && this.code !== null;
  }
}

/**
 * Creates the OAuth sign-in flow for one server.
 *
 * @param {Object} dependencies
 * @param {{server: string, clientId: string|null, scope: string|null}} dependencies.config
 * @param {typeof fetch} dependencies.fetch
 * @param {Storage} dependencies.localStorage
 * @param {Storage} dependencies.sessionStorage
 * @param {string} dependencies.pageUrl  the page's URL as it was loaded
 * @param {(url: string) => void} dependencies.navigate  leaves the page for `url`
 * @param {(url: string) => void} dependencies.replaceUrl  changes the address bar without loading
 * @param {() => number} dependencies.now  milliseconds since the epoch
 * @param {Crypto} dependencies.crypto
 * @param {LockManager} [dependencies.locks]  navigator.locks, when the browser has it
 * @param {{signInProblem: (message: string) => void, signedOut: () => void}} dependencies.ui
 */
export function createAuth({ config, fetch, localStorage, sessionStorage, pageUrl, navigate, replaceUrl, now, crypto, locks, ui }) {
  const page = new URL(pageUrl);
  const redirectUri = page.origin + page.pathname;
  const tokensKey = `modestmail:auth:${config.server}`;
  const clientKey = `modestmail:client:${config.server}:${redirectUri}`;
  let metadataPromise = null;
  let refreshing = null;
  let signedOut = false;

  function metadata() {
    if (!metadataPromise) {
      metadataPromise = discover(config.server, fetch).catch((error) => {
        metadataPromise = null;
        throw error;
      });
    }
    return metadataPromise;
  }

  function readJson(storage, key) {
    const text = storage.getItem(key);
    if (text === null) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  function readTokens() {
    const tokens = readJson(localStorage, tokensKey);
    return tokens && typeof tokens.accessToken === "string" ? tokens : null;
  }

  function storeTokens(clientId, answer, previousRefreshToken = null) {
    if (typeof answer?.access_token !== "string") {
      throw new Error("The token endpoint's answer has no access_token.");
    }
    const lifetime = typeof answer.expires_in === "number" ? answer.expires_in : DEFAULT_LIFETIME_SECONDS;
    const tokens = {
      clientId,
      accessToken: answer.access_token,
      refreshToken: typeof answer.refresh_token === "string" ? answer.refresh_token : previousRefreshToken,
      expiresAt: now() + lifetime * 1000,
    };
    localStorage.setItem(tokensKey, JSON.stringify(tokens));
    return tokens;
  }

  function knownClientId() {
    return config.clientId ?? readJson(localStorage, clientKey)?.clientId ?? null;
  }

  async function clientIdFor(endpoints) {
    const known = knownClientId();
    if (known) {
      return known;
    }
    if (typeof endpoints.registration_endpoint !== "string") {
      throw new Error("The mail server doesn't let this app register itself, and config.json sets no clientId.");
    }
    const registration = {
      client_name: "modestmail",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
    if (config.scope) {
      registration.scope = config.scope;
    }
    const response = await fetch(endpoints.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(registration),
      credentials: NO_CREDENTIALS,
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || typeof answer?.client_id !== "string") {
      throw new Error(`The mail server refused to register this app (${new OAuthError(response.status, answer).message}).`);
    }
    localStorage.setItem(clientKey, JSON.stringify({ clientId: answer.client_id }));
    return answer.client_id;
  }

  async function postForm(url, fields) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
      credentials: NO_CREDENTIALS,
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok) {
      throw new OAuthError(response.status, answer);
    }
    return answer;
  }

  /**
   * Leaves the page for the authorization server's sign-in page.
   */
  async function signIn() {
    const endpoints = await metadata();
    const clientId = await clientIdFor(endpoints);
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state, verifier }));

    const url = new URL(endpoints.authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code_challenge", await codeChallenge(verifier, crypto));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    if (config.scope) {
      url.searchParams.set("scope", config.scope);
    }
    navigate(url.href);
  }

  function recent(time) {
    return Boolean(time) && now() - time < LOOP_WINDOW;
  }

  /**
   * Leaves for the sign-in page without being asked, unless that would loop: if the page
   * already left less than 10 s ago and came back without signing in, it shows the sign-in
   * problem instead. Forgetting a refused client id earns one more try within those 10 s,
   * so that registering afresh can happen without the person. Never leaves the page after
   * signing out.
   *
   * @param {{clientReset?: boolean}} [options]  whether the client id was just forgotten
   */
  async function automaticSignIn({ clientReset = false } = {}) {
    if (signedOut) {
      return;
    }
    const lastRedirect = Number(sessionStorage.getItem(LAST_REDIRECT_KEY));
    const lastClientReset = Number(sessionStorage.getItem(LAST_CLIENT_RESET_KEY));
    const anotherTry = clientReset && !recent(lastClientReset);
    if (recent(lastRedirect) && !anotherTry) {
      ui.signInProblem(SIGN_IN_LOOP);
      return;
    }
    if (clientReset) {
      sessionStorage.setItem(LAST_CLIENT_RESET_KEY, String(now()));
    }
    sessionStorage.setItem(LAST_REDIRECT_KEY, String(now()));
    await signIn();
  }

  // A registered client id stops working when the server's keys change. The one from
  // config.json is the deployment's, so only a registered one is forgotten.
  async function signInWithNewClient() {
    localStorage.removeItem(tokensKey);
    localStorage.removeItem(clientKey);
    await automaticSignIn({ clientReset: true });
  }

  async function finishSignIn(params) {
    const pending = readJson(sessionStorage, PENDING_KEY);
    const withoutQuery = new URL(page);
    withoutQuery.search = "";
    replaceUrl(withoutQuery.href);

    if (!pending || params.get("state") !== pending.state) {
      ui.signInProblem(STATE_MISMATCH);
      return false;
    }
    sessionStorage.removeItem(PENDING_KEY);

    const endpoints = await metadata();
    if (endpoints.authorization_response_iss_parameter_supported === true && params.get("iss") !== endpoints.issuer) {
      ui.signInProblem(ISSUER_MISMATCH);
      return false;
    }

    if (params.has("error")) {
      if (params.get("error") === "invalid_client") {
        await signInWithNewClient();
        return false;
      }
      const description = params.get("error_description");
      ui.signInProblem(`The mail server answered ${params.get("error")}${description ? `: ${description}` : "."}`);
      return false;
    }

    const clientId = knownClientId();
    if (!clientId) {
      ui.signInProblem("This page no longer knows the client id it signed in with.");
      return false;
    }
    let answer;
    try {
      answer = await postForm(endpoints.token_endpoint, {
        grant_type: "authorization_code",
        code: params.get("code"),
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: pending.verifier,
      });
    } catch (error) {
      if (error instanceof OAuthError && error.code === "invalid_client") {
        await signInWithNewClient();
        return false;
      }
      if (error instanceof OAuthError) {
        ui.signInProblem(`The mail server refused the sign-in: ${error.message}`);
        return false;
      }
      throw error;
    }
    storeTokens(clientId, answer);
    return true;
  }

  /**
   * Runs at boot. Resolves to true when signed in; false when the page is leaving for the
   * sign-in page or showing a problem. Throws when the server can't be reached.
   *
   * @returns {Promise<boolean>}
   */
  async function start() {
    const params = page.searchParams;
    if (params.has("code") || params.has("error")) {
      return finishSignIn(params);
    }
    if (readTokens()) {
      return true;
    }
    await automaticSignIn();
    return false;
  }

  function withLock(task) {
    return locks ? locks.request(REFRESH_LOCK, task) : task();
  }

  // Resolves to a fresh access token, or null when there is nothing to refresh with. Throws
  // an OAuthError when the token endpoint answers with an error.
  function refresh(staleAccessToken) {
    if (!refreshing) {
      refreshing = withLock(async () => {
        // Another tab may have refreshed while this one waited for the lock.
        const current = readTokens();
        if (!current) {
          return null;
        }
        if (current.accessToken !== staleAccessToken && current.expiresAt - now() > REFRESH_MARGIN) {
          return current.accessToken;
        }
        if (!current.refreshToken) {
          return null;
        }
        const endpoints = await metadata();
        const answer = await postForm(endpoints.token_endpoint, {
          grant_type: "refresh_token",
          refresh_token: current.refreshToken,
          client_id: current.clientId,
        });
        return storeTokens(current.clientId, answer, current.refreshToken).accessToken;
      }).finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  /**
   * The access token, refreshed first when less than 60 s of it remain, or when `force` is
   * set because the server just refused it. When there is no token, or the token endpoint
   * refuses the refresh (a 400 or 401 with an OAuth error), signs in again and throws
   * SignInRequired. Any other failure to refresh keeps the tokens: the current access token
   * is returned while it lasts, and after that a plain Error is thrown.
   *
   * @param {{force?: boolean}} [options]
   * @returns {Promise<string>}
   */
  async function getAccessToken({ force = false } = {}) {
    const tokens = readTokens();
    if (tokens && !force && tokens.expiresAt - now() > REFRESH_MARGIN) {
      return tokens.accessToken;
    }
    let fresh = null;
    try {
      fresh = tokens ? await refresh(tokens.accessToken) : null;
    } catch (error) {
      if (!(error instanceof OAuthError && error.refused)) {
        // A forced refresh means the server has already refused the current token.
        if (!force && tokens.expiresAt > now()) {
          return tokens.accessToken;
        }
        const problem = error instanceof OAuthError ? `HTTP ${error.status}` : error.message;
        throw new Error(`Couldn't refresh the sign-in (${problem}). Try again shortly.`);
      }
      if (error.code === "invalid_client") {
        await signInWithNewClient();
        throw new SignInRequired();
      }
    }
    if (fresh) {
      return fresh;
    }
    await signInAgain();
    throw new SignInRequired();
  }

  /**
   * Revokes the refresh token where the server allows it, forgets the tokens, and shows the
   * signed-out screen. The page doesn't sign in again by itself after this. It holds the
   * refresh lock, so a refresh in flight finishes first and its new tokens are the ones
   * revoked and forgotten.
   */
  async function signOut() {
    signedOut = true;
    await withLock(async () => {
      const tokens = readTokens();
      if (tokens?.refreshToken) {
        try {
          const endpoints = await metadata();
          if (typeof endpoints.revocation_endpoint === "string") {
            await fetch(endpoints.revocation_endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({ token: tokens.refreshToken, client_id: tokens.clientId }).toString(),
              credentials: NO_CREDENTIALS,
            });
          }
        } catch {
          // Revoking is a courtesy to the server; the tokens are forgotten either way.
        }
      }
      localStorage.removeItem(tokensKey);
    });
    ui.signedOut();
  }

  /**
   * Forgets the tokens and signs in again (see automaticSignIn), for when the server
   * refuses the token or its refresh.
   */
  async function signInAgain() {
    localStorage.removeItem(tokensKey);
    await automaticSignIn();
  }

  return { mode: "oauth", start, signIn, signOut, getAccessToken, signInAgain, redirectUri };
}

/**
 * Sign-in for "none": a proxy in front of the mail server signs people in and adds the
 * server's credentials to each request. Requests carry the site's cookies and no token, and
 * a refusal can only be mended by signing in to the site again.
 *
 * @param {{ui: {requestRefused: () => void}}} dependencies
 */
export function createProxyAuth({ ui }) {
  return {
    mode: "none",
    refused() {
      ui.requestRefused();
    },
  };
}
