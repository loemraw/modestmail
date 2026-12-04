import { test } from "node:test";
import assert from "node:assert/strict";
import { codeChallenge, createAuth, discover, ISSUER_MISMATCH, SIGN_IN_LOOP, SignInRequired, STATE_MISMATCH } from "../../web/core/auth.js";
import { MAIL_SCOPE } from "../../web/core/config.js";

const SERVER = "https://mail.example.test";
const PAGE = "https://mail.example.test/webmail/";
const TOKENS_KEY = `modestmail:auth:${SERVER}`;
const ENDPOINTS = {
  issuer: SERVER,
  authorization_endpoint: `${SERVER}/authorize`,
  token_endpoint: `${SERVER}/token`,
  registration_endpoint: `${SERVER}/register`,
  revocation_endpoint: `${SERVER}/revoke`,
};

function memoryStorage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// A fetch that answers from `routes` ("METHOD url" → function returning a Response) and
// records every request.
function fakeFetch(routes) {
  const calls = [];
  async function fetch(url, init = {}) {
    const method = init.method ?? "GET";
    calls.push({ method, url: String(url), init });
    const route = routes[`${method} ${url}`];
    return route ? route(init) : json(404, {});
  }
  fetch.calls = calls;
  fetch.posts = (url) => calls.filter((call) => call.method === "POST" && call.url === url);
  return fetch;
}

function serverRoutes(extra = {}) {
  return {
    [`GET ${SERVER}/.well-known/oauth-authorization-server`]: () => json(200, ENDPOINTS),
    [`POST ${SERVER}/register`]: () => json(201, { client_id: "registered-client" }),
    ...extra,
  };
}

function setup({ pageUrl = PAGE, routes = serverRoutes(), config = {}, local = {}, session = {}, time = 1_000_000, locks } = {}) {
  const navigations = [];
  const problems = [];
  const replaced = [];
  const signedOut = [];
  const clock = { time };
  const localStorage = memoryStorage(local);
  const sessionStorage = memoryStorage(session);
  const fetch = fakeFetch(routes);
  const auth = createAuth({
    config: { server: SERVER, clientId: null, scope: MAIL_SCOPE, ...config },
    fetch,
    localStorage,
    sessionStorage,
    pageUrl,
    navigate: (url) => navigations.push(url),
    replaceUrl: (url) => replaced.push(url),
    now: () => clock.time,
    crypto: globalThis.crypto,
    locks,
    ui: {
      signInProblem: (message) => problems.push(message),
      signedOut: () => signedOut.push(true),
    },
  });
  return { auth, fetch, navigations, problems, replaced, signedOut, clock, localStorage, sessionStorage };
}

function storedTokens(localStorage) {
  return JSON.parse(localStorage.getItem(TOKENS_KEY));
}

function formBody(call) {
  return Object.fromEntries(new URLSearchParams(call.init.body));
}

test("the PKCE challenge matches RFC 7636's example", async () => {
  assert.equal(
    await codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", globalThis.crypto),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});

test("discovery follows the server's protected-resource metadata to its authorization server", async () => {
  const issuer = "https://login.example.com";
  const fetch = fakeFetch({
    [`GET ${SERVER}/.well-known/oauth-protected-resource`]: () => json(200, { resource: SERVER, authorization_servers: [issuer] }),
    [`GET ${issuer}/.well-known/oauth-authorization-server`]: () => json(200, { ...ENDPOINTS, issuer, authorization_endpoint: `${issuer}/auth` }),
  });
  const metadata = await discover(SERVER, fetch);
  assert.equal(metadata.authorization_endpoint, `${issuer}/auth`);
});

test("without protected-resource metadata the server is its own issuer", async () => {
  const fetch = fakeFetch(serverRoutes());
  const metadata = await discover(SERVER, fetch);
  assert.equal(metadata.token_endpoint, `${SERVER}/token`);
  assert.deepEqual(
    fetch.calls.map((call) => call.url),
    [`${SERVER}/.well-known/oauth-protected-resource`, `${SERVER}/.well-known/oauth-authorization-server`],
  );
});

test("discovery falls back to the OpenID configuration", async () => {
  const fetch = fakeFetch({ [`GET ${SERVER}/.well-known/openid-configuration`]: () => json(200, ENDPOINTS) });
  const metadata = await discover(SERVER, fetch);
  assert.equal(metadata.authorization_endpoint, `${SERVER}/authorize`);
});

test("discovery fails clearly when the server publishes no metadata", async () => {
  await assert.rejects(discover(SERVER, fakeFetch({})), /Couldn't find the sign-in settings/);
});

test("without a client id the page registers itself with the scope, then remembers the client id", async () => {
  const { auth, fetch, localStorage, navigations } = setup();
  assert.equal(await auth.start(), false);
  const [registration] = fetch.posts(`${SERVER}/register`);
  assert.deepEqual(JSON.parse(registration.init.body), {
    client_name: "modestmail",
    redirect_uris: [PAGE],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "urn:ietf:params:oauth:scope:mail",
  });
  assert.equal(navigations.length, 1);

  const again = setup({ local: Object.fromEntries(localStorage.values) });
  await again.auth.signIn();
  assert.equal(again.fetch.posts(`${SERVER}/register`).length, 0);
  assert.equal(new URL(again.navigations[0]).searchParams.get("client_id"), "registered-client");
});

test("a configured client id is used without registering", async () => {
  const { auth, fetch, navigations } = setup({ config: { clientId: "webmail" } });
  await auth.start();
  assert.equal(fetch.posts(`${SERVER}/register`).length, 0);
  assert.equal(new URL(navigations[0]).searchParams.get("client_id"), "webmail");
});

test("the authorization request carries the PKCE challenge, the state and the scope", async () => {
  const { auth, navigations, sessionStorage } = setup({ config: { clientId: "webmail" } });
  await auth.start();
  const url = new URL(navigations[0]);
  const pending = JSON.parse(sessionStorage.getItem("modestmail:pending"));
  assert.equal(url.origin + url.pathname, `${SERVER}/authorize`);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    response_type: "code",
    client_id: "webmail",
    redirect_uri: PAGE,
    code_challenge: await codeChallenge(pending.verifier, globalThis.crypto),
    code_challenge_method: "S256",
    state: pending.state,
    scope: "urn:ietf:params:oauth:scope:mail",
  });
  assert.match(pending.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(url.searchParams.has("resource"), false);

  const scoped = setup({ config: { clientId: "webmail", scope: "openid offline_access" } });
  await scoped.auth.start();
  assert.equal(new URL(scoped.navigations[0]).searchParams.get("scope"), "openid offline_access");
});

test("a null scope is sent neither when registering nor when signing in", async () => {
  const { auth, fetch, navigations } = setup({ config: { scope: null } });
  await auth.start();
  assert.equal("scope" in JSON.parse(fetch.posts(`${SERVER}/register`)[0].init.body), false);
  assert.equal(new URL(navigations[0]).searchParams.has("scope"), false);
});

test("a response whose state doesn't match the pending sign-in is refused", async () => {
  const { auth, fetch, problems, replaced } = setup({
    pageUrl: `${PAGE}?code=abc&state=forged`,
    config: { clientId: "webmail" },
    session: { "modestmail:pending": JSON.stringify({ state: "expected", verifier: "v" }) },
  });
  assert.equal(await auth.start(), false);
  assert.deepEqual(problems, [STATE_MISMATCH]);
  assert.equal(fetch.posts(`${SERVER}/token`).length, 0);
  assert.deepEqual(replaced, [PAGE]);
});

test("an error response shows the error and its description", async () => {
  const { auth, problems, sessionStorage } = setup({
    pageUrl: `${PAGE}?error=access_denied&error_description=The+user+said+no&state=s1`,
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }) },
  });
  assert.equal(await auth.start(), false);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /access_denied: The user said no/);
  assert.equal(sessionStorage.getItem("modestmail:pending"), null);
});

test("a code is exchanged for tokens, and the query leaves the address bar", async () => {
  const { auth, fetch, localStorage, sessionStorage, replaced, clock } = setup({
    pageUrl: `${PAGE}?code=the-code&state=s1#keep`,
    config: { clientId: "webmail" },
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "the-verifier" }) },
    routes: serverRoutes({
      [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-1", refresh_token: "refresh-1", expires_in: 300 }),
    }),
  });
  assert.equal(await auth.start(), true);
  const [exchange] = fetch.posts(`${SERVER}/token`);
  assert.equal(exchange.init.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.deepEqual(formBody(exchange), {
    grant_type: "authorization_code",
    code: "the-code",
    redirect_uri: PAGE,
    client_id: "webmail",
    code_verifier: "the-verifier",
  });
  assert.deepEqual(storedTokens(localStorage), {
    clientId: "webmail",
    accessToken: "access-1",
    refreshToken: "refresh-1",
    expiresAt: clock.time + 300_000,
  });
  assert.deepEqual(replaced, [`${PAGE}#keep`]);
  assert.equal(sessionStorage.getItem("modestmail:pending"), null);
});

test("tokens without expires_in last an hour", async () => {
  const { auth, localStorage, clock } = setup({
    pageUrl: `${PAGE}?code=c&state=s1`,
    config: { clientId: "webmail" },
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }) },
    routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-1" }) }),
  });
  await auth.start();
  assert.equal(storedTokens(localStorage).expiresAt, clock.time + 3_600_000);
});

function signedIn(expiresIn, extra = {}) {
  const time = 1_000_000;
  return {
    time,
    local: {
      [TOKENS_KEY]: JSON.stringify({ clientId: "webmail", accessToken: "access-1", refreshToken: "refresh-1", expiresAt: time + expiresIn }),
    },
    ...extra,
  };
}

test("stored tokens with a minute or more left are used as they are", async () => {
  const { auth, fetch } = setup(signedIn(120_000));
  assert.equal(await auth.start(), true);
  assert.equal(await auth.getAccessToken(), "access-1");
  assert.equal(fetch.calls.length, 0);
});

test("a token with under 60 s left is refreshed first, keeping the refresh token if none comes back", async () => {
  const { auth, fetch, localStorage } = setup(
    signedIn(30_000, { routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-2", expires_in: 600 }) }) }),
  );
  assert.equal(await auth.getAccessToken(), "access-2");
  const [refresh] = fetch.posts(`${SERVER}/token`);
  assert.deepEqual(formBody(refresh), { grant_type: "refresh_token", refresh_token: "refresh-1", client_id: "webmail" });
  assert.deepEqual(storedTokens(localStorage), {
    clientId: "webmail",
    accessToken: "access-2",
    refreshToken: "refresh-1",
    expiresAt: 1_000_000 + 600_000,
  });
});

test("a new refresh token replaces the old one", async () => {
  const { auth, localStorage } = setup(
    signedIn(30_000, {
      routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-2", refresh_token: "refresh-2" }) }),
    }),
  );
  await auth.getAccessToken();
  assert.equal(storedTokens(localStorage).refreshToken, "refresh-2");
});

test("forcing a refresh refreshes even a token with time left", async () => {
  const { auth, fetch } = setup(
    signedIn(600_000, { routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-2" }) }) }),
  );
  assert.equal(await auth.getAccessToken({ force: true }), "access-2");
  assert.equal(fetch.posts(`${SERVER}/token`).length, 1);
});

test("the refresh holds a lock and reuses a token another tab refreshed meanwhile", async () => {
  const requested = [];
  let localStorage;
  const locks = {
    async request(name, task) {
      requested.push(name);
      localStorage.setItem(
        TOKENS_KEY,
        JSON.stringify({ clientId: "webmail", accessToken: "from-other-tab", refreshToken: "refresh-9", expiresAt: 1_000_000 + 600_000 }),
      );
      return task();
    },
  };
  const context = setup(signedIn(30_000, { locks }));
  localStorage = context.localStorage;
  assert.equal(await context.auth.getAccessToken(), "from-other-tab");
  assert.deepEqual(requested, ["modestmail-refresh"]);
  assert.equal(context.fetch.posts(`${SERVER}/token`).length, 0);
});

test("a refused refresh forgets the tokens and signs in again", async () => {
  const { auth, localStorage, navigations } = setup(
    signedIn(30_000, { routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(400, { error: "invalid_grant" }) }) }),
  );
  await assert.rejects(auth.getAccessToken(), SignInRequired);
  assert.equal(localStorage.getItem(TOKENS_KEY), null);
  assert.equal(navigations.length, 1);
  assert.equal(new URL(navigations[0]).pathname, "/authorize");
});

for (const [failure, route] of [
  ["a 503", () => json(503, { error: "temporarily_unavailable" })],
  ["a 429", () => new Response("Slow down", { status: 429 })],
  [
    "a network failure",
    () => {
      throw new TypeError("network down");
    },
  ],
]) {
  test(`${failure} from the token endpoint keeps the tokens and the current access token`, async () => {
    const { auth, localStorage, navigations } = setup(signedIn(30_000, { routes: serverRoutes({ [`POST ${SERVER}/token`]: route }) }));
    const before = localStorage.getItem(TOKENS_KEY);
    assert.equal(await auth.getAccessToken(), "access-1");
    assert.equal(localStorage.getItem(TOKENS_KEY), before);
    assert.deepEqual(navigations, []);
  });
}

test("a failed refresh after the access token has expired says so, keeps the tokens, and doesn't redirect", async () => {
  for (const [route, problem] of [
    [() => json(503, {}), "HTTP 503"],
    [
      () => {
        throw new TypeError("network down");
      },
      "network down",
    ],
  ]) {
    const { auth, localStorage, navigations } = setup(signedIn(-1_000, { routes: serverRoutes({ [`POST ${SERVER}/token`]: route }) }));
    const before = localStorage.getItem(TOKENS_KEY);
    const error = await auth.getAccessToken().then(
      () => assert.fail("expected an error"),
      (thrown) => thrown,
    );
    assert.equal(error instanceof SignInRequired, false);
    assert.equal(error.message, `Couldn't refresh the sign-in (${problem}). Try again shortly.`);
    assert.equal(localStorage.getItem(TOKENS_KEY), before);
    assert.deepEqual(navigations, []);
  }
});

test("a failed forced refresh doesn't hand back the token the server refused", async () => {
  const { auth, localStorage, navigations } = setup(
    signedIn(600_000, { routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(502, {}) }) }),
  );
  await assert.rejects(auth.getAccessToken({ force: true }), { message: "Couldn't refresh the sign-in (HTTP 502). Try again shortly." });
  assert.notEqual(localStorage.getItem(TOKENS_KEY), null);
  assert.deepEqual(navigations, []);
});

test("with no tokens and no response the page goes straight to the sign-in page", async () => {
  const { auth, navigations, problems, sessionStorage, clock } = setup({ config: { clientId: "webmail" } });
  assert.equal(await auth.start(), false);
  assert.equal(navigations.length, 1);
  assert.deepEqual(problems, []);
  assert.equal(sessionStorage.getItem("modestmail:last-sign-in-redirect"), String(clock.time));
});

test("coming back without a code within 10 s of a redirect shows a problem instead of redirecting again", async () => {
  const time = 1_000_000;
  const looping = setup({ time, config: { clientId: "webmail" }, session: { "modestmail:last-sign-in-redirect": String(time - 5_000) } });
  assert.equal(await looping.auth.start(), false);
  assert.deepEqual(looping.problems, [SIGN_IN_LOOP]);
  assert.equal(looping.navigations.length, 0);

  const later = setup({ time, config: { clientId: "webmail" }, session: { "modestmail:last-sign-in-redirect": String(time - 11_000) } });
  await later.auth.start();
  assert.equal(later.navigations.length, 1);
});

test("the loop guard also stops signing in again after a refused refresh", async () => {
  const { auth, navigations, problems } = setup(
    signedIn(30_000, {
      session: { "modestmail:last-sign-in-redirect": String(1_000_000 - 2_000) },
      routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(400, { error: "invalid_grant" }) }),
    }),
  );
  await assert.rejects(auth.getAccessToken(), SignInRequired);
  assert.equal(navigations.length, 0);
  assert.deepEqual(problems, [SIGN_IN_LOOP]);
});

test("signing out revokes the refresh token, forgets the tokens, and never redirects", async () => {
  const { auth, fetch, localStorage, navigations, signedOut } = setup(
    signedIn(600_000, { routes: serverRoutes({ [`POST ${SERVER}/revoke`]: () => new Response("", { status: 200 }) }) }),
  );
  await auth.signOut();
  const [revocation] = fetch.posts(`${SERVER}/revoke`);
  assert.deepEqual(formBody(revocation), { token: "refresh-1", client_id: "webmail" });
  assert.equal(localStorage.getItem(TOKENS_KEY), null);
  assert.deepEqual(signedOut, [true]);

  await assert.rejects(auth.getAccessToken(), SignInRequired);
  assert.equal(navigations.length, 0);
});

test("signing out still forgets the tokens when revoking fails", async () => {
  const { auth, localStorage, signedOut } = setup(
    signedIn(600_000, {
      routes: serverRoutes({
        [`POST ${SERVER}/revoke`]: () => {
          throw new TypeError("network down");
        },
      }),
    }),
  );
  await auth.signOut();
  assert.equal(localStorage.getItem(TOKENS_KEY), null);
  assert.deepEqual(signedOut, [true]);
});

// A lock manager that runs one task at a time, in the order they were requested.
function serialLocks() {
  let tail = Promise.resolve();
  return {
    request(name, task) {
      const result = tail.then(() => task());
      tail = result.catch(() => {});
      return result;
    },
  };
}

test("signing out during a refresh waits for it, then revokes and forgets the newest tokens", async () => {
  let answerRefresh;
  const refreshAnswered = new Promise((resolve) => {
    answerRefresh = resolve;
  });
  const { auth, fetch, localStorage } = setup(
    signedIn(30_000, {
      locks: serialLocks(),
      routes: serverRoutes({
        [`POST ${SERVER}/token`]: async () => {
          await refreshAnswered;
          return json(200, { access_token: "access-2", refresh_token: "refresh-2" });
        },
        [`POST ${SERVER}/revoke`]: () => new Response("", { status: 200 }),
      }),
    }),
  );
  const refreshing = auth.getAccessToken();
  const signingOut = auth.signOut();
  answerRefresh();
  await Promise.all([refreshing, signingOut]);

  assert.equal(localStorage.getItem(TOKENS_KEY), null);
  const revocations = fetch.posts(`${SERVER}/revoke`);
  assert.equal(revocations.length, 1);
  assert.equal(formBody(revocations[0]).token, "refresh-2");
});

test("every request to the server omits credentials", async () => {
  const time = 1_000_000;
  const routes = serverRoutes({
    [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-1", refresh_token: "refresh-1", expires_in: 30 }),
    [`POST ${SERVER}/revoke`]: () => new Response("", { status: 200 }),
  });
  const first = setup({ time, routes });
  await first.auth.start();
  const pending = first.sessionStorage.getItem("modestmail:pending");
  const state = JSON.parse(pending).state;

  const second = setup({
    time,
    routes,
    pageUrl: `${PAGE}?code=c&state=${state}`,
    local: Object.fromEntries(first.localStorage.values),
    session: { "modestmail:pending": pending },
  });
  await second.auth.start();
  await second.auth.getAccessToken();
  await second.auth.signOut();

  const calls = [...first.fetch.calls, ...second.fetch.calls];
  const kinds = new Set(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`));
  for (const kind of ["GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-authorization-server", "POST /register", "POST /token", "POST /revoke"]) {
    assert.ok(kinds.has(kind), kind);
  }
  for (const call of calls) {
    assert.equal(call.init.credentials, "omit", `${call.method} ${call.url}`);
  }
});

const REGISTERED = { [`modestmail:client:${SERVER}:${PAGE}`]: JSON.stringify({ clientId: "stale-client" }) };

function freshRegistrationRoutes(extra = {}) {
  return serverRoutes({ [`POST ${SERVER}/register`]: () => json(201, { client_id: "fresh-client" }), ...extra });
}

test("an invalid_client redirect forgets the registered client id and registers again", async () => {
  const time = 1_000_000;
  const { auth, fetch, navigations, problems } = setup({
    time,
    pageUrl: `${PAGE}?error=invalid_client&state=s1`,
    local: REGISTERED,
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }), "modestmail:last-sign-in-redirect": String(time - 1_000) },
    routes: freshRegistrationRoutes(),
  });
  assert.equal(await auth.start(), false);
  assert.deepEqual(problems, []);
  assert.equal(fetch.posts(`${SERVER}/register`).length, 1);
  assert.equal(new URL(navigations[0]).searchParams.get("client_id"), "fresh-client");
});

test("a second invalid_client within 10 s of registering again stops at the loop guard", async () => {
  const time = 1_000_000;
  const { auth, navigations, problems } = setup({
    time,
    pageUrl: `${PAGE}?error=invalid_client&state=s1`,
    local: REGISTERED,
    session: {
      "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }),
      "modestmail:last-sign-in-redirect": String(time - 1_000),
      "modestmail:last-client-reset": String(time - 1_000),
    },
    routes: freshRegistrationRoutes(),
  });
  await auth.start();
  assert.equal(navigations.length, 0);
  assert.deepEqual(problems, [SIGN_IN_LOOP]);
});

test("an invalid_client from the code exchange forgets the registered client id and registers again", async () => {
  const { auth, fetch, localStorage, navigations } = setup({
    pageUrl: `${PAGE}?code=c&state=s1`,
    local: REGISTERED,
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }) },
    routes: freshRegistrationRoutes({ [`POST ${SERVER}/token`]: () => json(401, { error: "invalid_client" }) }),
  });
  assert.equal(await auth.start(), false);
  assert.equal(fetch.posts(`${SERVER}/token`).length, 1);
  assert.equal(fetch.posts(`${SERVER}/register`).length, 1);
  assert.equal(JSON.parse(localStorage.getItem(`modestmail:client:${SERVER}:${PAGE}`)).clientId, "fresh-client");
  assert.equal(new URL(navigations[0]).searchParams.get("client_id"), "fresh-client");
});

test("an invalid_client from a refresh forgets the tokens and the registered client id, and registers again", async () => {
  const time = 1_000_000;
  const { auth, fetch, localStorage, navigations } = setup({
    time,
    local: {
      ...REGISTERED,
      [TOKENS_KEY]: JSON.stringify({ clientId: "stale-client", accessToken: "a", refreshToken: "r", expiresAt: time + 1_000 }),
    },
    routes: freshRegistrationRoutes({ [`POST ${SERVER}/token`]: () => json(401, { error: "invalid_client" }) }),
  });
  await assert.rejects(auth.getAccessToken(), SignInRequired);
  assert.equal(localStorage.getItem(TOKENS_KEY), null);
  assert.equal(fetch.posts(`${SERVER}/register`).length, 1);
  assert.equal(new URL(navigations[0]).searchParams.get("client_id"), "fresh-client");
});

test("an invalid_client never forgets the client id from config.json", async () => {
  const { auth, fetch, navigations } = setup({
    pageUrl: `${PAGE}?error=invalid_client&state=s1`,
    config: { clientId: "webmail" },
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }) },
  });
  await auth.start();
  assert.equal(fetch.posts(`${SERVER}/register`).length, 0);
  assert.equal(new URL(navigations[0]).searchParams.get("client_id"), "webmail");
});

function issuerRoutes(extra = {}) {
  return serverRoutes({
    [`GET ${SERVER}/.well-known/oauth-authorization-server`]: () => json(200, { ...ENDPOINTS, authorization_response_iss_parameter_supported: true }),
    [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-1" }),
    ...extra,
  });
}

test("when the server sends iss, a response with its issuer is accepted", async () => {
  const { auth, problems } = setup({
    pageUrl: `${PAGE}?code=c&state=s1&iss=${encodeURIComponent(SERVER)}`,
    config: { clientId: "webmail" },
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }) },
    routes: issuerRoutes(),
  });
  assert.equal(await auth.start(), true);
  assert.deepEqual(problems, []);
});

test("when the server sends iss, a missing or different iss is refused", async () => {
  for (const query of ["code=c&state=s1", "code=c&state=s1&iss=https%3A%2F%2Fother.example.com", "error=access_denied&state=s1"]) {
    const { auth, fetch, problems } = setup({
      pageUrl: `${PAGE}?${query}`,
      config: { clientId: "webmail" },
      session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }) },
      routes: issuerRoutes(),
    });
    assert.equal(await auth.start(), false, query);
    assert.deepEqual(problems, [ISSUER_MISMATCH], query);
    assert.equal(fetch.posts(`${SERVER}/token`).length, 0, query);
  }
});

test("when the server doesn't send iss, its absence is fine", async () => {
  const { auth } = setup({
    pageUrl: `${PAGE}?code=c&state=s1`,
    config: { clientId: "webmail" },
    session: { "modestmail:pending": JSON.stringify({ state: "s1", verifier: "v" }) },
    routes: serverRoutes({ [`POST ${SERVER}/token`]: () => json(200, { access_token: "access-1" }) }),
  });
  assert.equal(await auth.start(), true);
});

test("with auth none a refused request asks the person to sign in to the site", async () => {
  const { createProxyAuth } = await import("../../web/core/auth.js");
  const refusals = [];
  const auth = createProxyAuth({ ui: { requestRefused: () => refusals.push(true) } });
  assert.equal(auth.mode, "none");
  auth.refused();
  assert.deepEqual(refusals, [true]);
});
