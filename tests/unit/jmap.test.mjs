import { test } from "node:test";
import assert from "node:assert/strict";
import { SignInRequired } from "../../web/core/auth.js";
import { buildRequest, createJmapClient, expandDownloadUrl, INLINE_IMAGE_TYPES, JmapError } from "../../web/core/jmap.js";

const SERVER = "https://mail.example.test";
const SESSION = {
  apiUrl: `${SERVER}/jmap/`,
  downloadUrl: `${SERVER}/jmap/download/{accountId}/{blobId}/{name}?accept={type}`,
  primaryAccounts: { "urn:ietf:params:jmap:core": "a1", "urn:ietf:params:jmap:mail": "a1" },
  state: "s1",
};

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// A JMAP server: the session, and an API that answers with `answer(request)`. Requests are
// recorded with the token they carried.
function fakeServer({ answer = () => ({ methodResponses: [], sessionState: "s1" }), apiStatuses = [] } = {}) {
  const calls = [];
  const statuses = [...apiStatuses];
  async function fetch(url, init = {}) {
    const call = { url: String(url), method: init.method ?? "GET", token: init.headers?.Authorization, init };
    calls.push(call);
    if (call.url === `${SERVER}/.well-known/jmap`) {
      return json(200, SESSION);
    }
    if (call.url === SESSION.apiUrl) {
      const status = statuses.shift() ?? 200;
      return status === 200 ? json(200, answer(JSON.parse(init.body))) : json(status, { type: "about:blank", title: "Refused", detail: "No." });
    }
    if (call.url.startsWith(`${SERVER}/jmap/download/`)) {
      return new Response("file contents", { status: 200, headers: { "Content-Type": new URL(call.url).searchParams.get("accept") } });
    }
    return json(404, {});
  }
  fetch.calls = calls;
  return fetch;
}

function fakeAuth() {
  const auth = {
    mode: "oauth",
    forced: 0,
    signInAgainCalls: 0,
    async getAccessToken({ force = false } = {}) {
      if (force) {
        auth.forced += 1;
      }
      return `token-${auth.forced}`;
    },
    async signInAgain() {
      auth.signInAgainCalls += 1;
    },
  };
  return auth;
}

async function connected(serverOptions) {
  const fetch = fakeServer(serverOptions);
  const auth = fakeAuth();
  const client = createJmapClient({ server: SERVER, fetch, auth, log: { error() {} } });
  await client.connect();
  return { client, fetch, auth };
}

test("connect fetches the session with the bearer token and finds the mail account", async () => {
  const { client, fetch } = await connected();
  assert.equal(fetch.calls[0].url, `${SERVER}/.well-known/jmap`);
  assert.equal(fetch.calls[0].token, "Bearer token-0");
  assert.equal(client.accountId, "a1");
  assert.equal(client.session.apiUrl, SESSION.apiUrl);
});

test("a request names core, mail and extra capabilities, numbers calls, and fills in the account", () => {
  const body = buildRequest(
    [
      ["Mailbox/get", { ids: null }],
      ["Core/echo", { hello: true }],
      ["Email/get", { accountId: "other", ids: ["e1"] }, "mine"],
    ],
    { using: ["urn:ietf:params:jmap:submission", "urn:ietf:params:jmap:mail"], accountId: "a1" },
  );
  assert.deepEqual(body, {
    using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"],
    methodCalls: [
      ["Mailbox/get", { ids: null, accountId: "a1" }, "c0"],
      ["Core/echo", { hello: true }, "c1"],
      ["Email/get", { accountId: "other", ids: ["e1"] }, "mine"],
    ],
  });
});

test("request posts to the session's apiUrl and returns the method responses", async () => {
  const responses = [["Mailbox/get", { list: [] }, "c0"]];
  const { client, fetch } = await connected({ answer: () => ({ methodResponses: responses, sessionState: "s1" }) });
  assert.deepEqual(await client.request([["Mailbox/get", { ids: null }]]), responses);
  const post = fetch.calls.at(-1);
  assert.equal(post.method, "POST");
  assert.equal(post.token, "Bearer token-0");
  assert.deepEqual(JSON.parse(post.init.body).methodCalls, [["Mailbox/get", { ids: null, accountId: "a1" }, "c0"]]);
});

test("an error response throws a JmapError with its type, description and call id", async () => {
  const { client } = await connected({
    answer: () => ({
      methodResponses: [
        ["Mailbox/get", { list: [] }, "c0"],
        ["error", { type: "invalidArguments", description: "Unknown property" }, "c1"],
      ],
      sessionState: "s1",
    }),
  });
  await assert.rejects(client.request([["Mailbox/get", {}], ["Email/get", {}]]), (error) => {
    assert.ok(error instanceof JmapError);
    assert.equal(error.type, "invalidArguments");
    assert.equal(error.description, "Unknown property");
    assert.equal(error.callId, "c1");
    return true;
  });
});

test("a 401 refreshes the token and retries once", async () => {
  const { client, fetch, auth } = await connected({ apiStatuses: [401, 200] });
  await client.request([["Mailbox/get", {}]]);
  const posts = fetch.calls.filter((call) => call.method === "POST");
  assert.deepEqual(
    posts.map((call) => call.token),
    ["Bearer token-0", "Bearer token-1"],
  );
  assert.equal(auth.forced, 1);
  assert.equal(auth.signInAgainCalls, 0);
});

test("a second 401 signs in again", async () => {
  const { client, fetch, auth } = await connected({ apiStatuses: [401, 401] });
  await assert.rejects(client.request([["Mailbox/get", {}]]), SignInRequired);
  assert.equal(fetch.calls.filter((call) => call.method === "POST").length, 2);
  assert.equal(auth.signInAgainCalls, 1);
});

test("other failures throw with the status and the problem details", async () => {
  const { client } = await connected({ apiStatuses: [400] });
  await assert.rejects(client.request([["Mailbox/get", {}]]), /HTTP 400 \(about:blank: Refused: No\.\)/);
});

test("the download URL template is filled in with encoded values", () => {
  assert.equal(
    expandDownloadUrl(SESSION.downloadUrl, { accountId: "a1", blobId: "b/2", name: "the report.pdf", type: "application/pdf" }),
    `${SERVER}/jmap/download/a1/b%2F2/the%20report.pdf?accept=application%2Fpdf`,
  );
});

test("download fetches the blob with the bearer token", async () => {
  const { client, fetch } = await connected();
  const blob = await client.download("b2", { type: "text/plain", name: "notes.txt" });
  assert.equal(await blob.text(), "file contents");
  const call = fetch.calls.at(-1);
  assert.equal(call.url, `${SERVER}/jmap/download/a1/b2/notes.txt?accept=text%2Fplain`);
  assert.equal(call.token, "Bearer token-0");
});

test("a download that could run as a page comes back as application/octet-stream", async () => {
  const { client } = await connected();
  for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/plain", undefined]) {
    const blob = await client.download("b2", { type, name: "part" });
    assert.equal(blob.type, "application/octet-stream", String(type));
    assert.equal(await blob.text(), "file contents");
  }
});

test("a download of an inline image type keeps that type, in lower case without parameters", async () => {
  const { client, fetch } = await connected();
  assert.equal((await client.download("b2", { type: "IMAGE/PNG; name=x", name: "x" })).type, "image/png");
  assert.equal(new URL(fetch.calls.at(-1).url).searchParams.get("accept"), "IMAGE/PNG; name=x");
  for (const type of INLINE_IMAGE_TYPES) {
    assert.equal((await client.download("b2", { type, name: "x" })).type, type);
  }
});

test("a download labelled with a common alias of an inline image type comes back as the type it means", async () => {
  const { client, fetch } = await connected();
  for (const [type, meant] of [
    ["image/jpg", "image/jpeg"],
    ["IMAGE/PJPEG; name=x.jpg", "image/jpeg"],
    ["image/x-png", "image/png"],
  ]) {
    assert.equal((await client.download("b2", { type, name: "x" })).type, meant, type);
    assert.equal(new URL(fetch.calls.at(-1).url).searchParams.get("accept"), type);
  }
});

test("a changed sessionState fetches the session again in the background", async () => {
  const { client, fetch } = await connected({ answer: () => ({ methodResponses: [], sessionState: "s2" }) });
  await client.request([["Mailbox/get", {}]]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const sessionFetches = fetch.calls.filter((call) => call.url === `${SERVER}/.well-known/jmap`);
  assert.equal(sessionFetches.length, 2);
});

test("an unchanged sessionState doesn't fetch the session again", async () => {
  const { client, fetch } = await connected();
  await client.request([["Mailbox/get", {}]]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fetch.calls.filter((call) => call.url === `${SERVER}/.well-known/jmap`).length, 1);
});

test("with OAuth every request sends the bearer token and omits cookies", async () => {
  const { client, fetch } = await connected();
  await client.request([["Mailbox/get", {}]]);
  await client.download("b2", { type: "text/plain", name: "notes.txt" });
  assert.equal(fetch.calls.length, 3);
  for (const call of fetch.calls) {
    assert.equal(call.init.credentials, "omit", call.url);
    assert.equal(call.token, "Bearer token-0", call.url);
  }
});

function proxyAuth() {
  const auth = {
    mode: "none",
    refusals: 0,
    refused() {
      auth.refusals += 1;
    },
  };
  return auth;
}

test("with auth none every request sends the site's cookies and no Authorization header", async () => {
  const fetch = fakeServer();
  const client = createJmapClient({ server: SERVER, fetch, auth: proxyAuth(), log: { error() {} } });
  await client.connect();
  await client.request([["Mailbox/get", {}]]);
  await client.download("b2", { type: "text/plain", name: "notes.txt" });
  assert.equal(fetch.calls.length, 3);
  for (const call of fetch.calls) {
    assert.equal(call.init.credentials, "same-origin", call.url);
    assert.equal(call.init.headers?.Authorization, undefined, call.url);
  }
});

test("with auth none a 401 asks for signing in to the site, without retrying", async () => {
  const fetch = fakeServer({ apiStatuses: [401] });
  const auth = proxyAuth();
  const client = createJmapClient({ server: SERVER, fetch, auth, log: { error() {} } });
  await client.connect();
  await assert.rejects(client.request([["Mailbox/get", {}]]), SignInRequired);
  assert.equal(auth.refusals, 1);
  assert.equal(fetch.calls.filter((call) => call.method === "POST").length, 1);
});
