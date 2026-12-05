import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchSession, RequestRefused } from "../../web/core/jmap.js";

const sessionUrl = "https://mail.example.test/.well-known/jmap";

const session = {
  username: "alice@example.test",
  primaryAccounts: { "urn:ietf:params:jmap:mail": "a1" },
  accounts: { a1: { name: "alice@example.test" } },
};

const answering = (body, status = 200) => async () => new Response(body, { status });

test("fetchSession fetches the session URL with no options and returns the username, account id and raw session", async () => {
  const calls = [];
  const fetch = async (...args) => {
    calls.push(args);
    return new Response(JSON.stringify(session), { status: 200 });
  };
  const result = await fetchSession({ fetch, sessionUrl });
  assert.deepEqual(calls, [[sessionUrl]]);
  assert.deepEqual(result, { username: "alice@example.test", accountId: "a1", raw: session });
});

test("fetchSession throws RequestRefused on 401 and on 403", async () => {
  for (const status of [401, 403]) {
    await assert.rejects(fetchSession({ fetch: answering("", status), sessionUrl }), (error) => error instanceof RequestRefused, String(status));
  }
});

test("fetchSession explains an HTTP error that isn't a refusal", async () => {
  await assert.rejects(fetchSession({ fetch: answering("", 500), sessionUrl }), (error) => {
    assert.match(error.message, /HTTP 500/);
    assert.ok(!(error instanceof RequestRefused));
    return true;
  });
});

test("fetchSession names the URL and the cause when fetch throws", async () => {
  const fetch = async () => {
    throw new TypeError("network down");
  };
  await assert.rejects(fetchSession({ fetch, sessionUrl }), (error) => {
    assert.ok(error.message.includes(sessionUrl));
    assert.match(error.message, /network down/);
    assert.match(error.message, /reloading the page/);
    return true;
  });
});

test("fetchSession refuses a body that isn't JSON and a body that isn't an object", async () => {
  for (const body of ["<html>", "", "null", "[]"]) {
    await assert.rejects(fetchSession({ fetch: answering(body), sessionUrl }), /didn't answer with a JMAP session/, body);
  }
});

test("fetchSession refuses a session without a mail account", async () => {
  const body = JSON.stringify({ username: "alice@example.test", primaryAccounts: {} });
  await assert.rejects(fetchSession({ fetch: answering(body), sessionUrl }), /has no mail account/);
});

test("fetchSession treats an anonymous session as a refusal", async () => {
  const body = JSON.stringify({ username: "", primaryAccounts: {} });
  await assert.rejects(fetchSession({ fetch: answering(body), sessionUrl }), (error) => error instanceof RequestRefused);
});

test("fetchSession returns an empty username when the session has none", async () => {
  const { username } = await fetchSession({ fetch: answering(JSON.stringify({ ...session, username: undefined })), sessionUrl });
  assert.equal(username, "");
});
