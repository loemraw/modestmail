import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequester, fetchBlob, fetchSession, fillUrlTemplate, MethodError, RequestRefused } from "../../web/core/jmap.js";

const sessionUrl = "https://mail.example.test/.well-known/jmap";

const session = {
  username: "alice@example.test",
  primaryAccounts: { "urn:ietf:params:jmap:mail": "a1" },
  accounts: { a1: { name: "alice@example.test" } },
  apiUrl: "https://mail.example.test/jmap/",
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
  assert.deepEqual(result, {
    username: "alice@example.test",
    accountId: "a1",
    apiUrl: "https://mail.example.test/jmap/",
    maxObjectsInGet: 500,
    canSend: false,
    downloadUrl: "",
    eventSourceUrl: "",
    raw: session,
  });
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

test("fetchSession resolves a relative API URL against the session URL", async () => {
  const body = JSON.stringify({ ...session, apiUrl: "/jmap/api" });
  const result = await fetchSession({ fetch: answering(body), sessionUrl });
  assert.equal(result.apiUrl, "https://mail.example.test/jmap/api");
});

test("fetchSession refuses a session without an API URL", async () => {
  for (const apiUrl of [undefined, "", 7, "http://["]) {
    const body = JSON.stringify({ ...session, apiUrl });
    await assert.rejects(fetchSession({ fetch: answering(body), sessionUrl }), /has no API URL/, String(apiUrl));
  }
});

test("fetchSession returns the server's maxObjectsInGet", async () => {
  const body = JSON.stringify({ ...session, capabilities: { "urn:ietf:params:jmap:core": { maxObjectsInGet: 20 } } });
  assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).maxObjectsInGet, 20);
});

test("fetchSession uses 500 when the server sends no maxObjectsInGet or an invalid one", async () => {
  for (const value of [undefined, 0, -3, "x", 1.5]) {
    const body = JSON.stringify({ ...session, capabilities: { "urn:ietf:params:jmap:core": { maxObjectsInGet: value } } });
    assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).maxObjectsInGet, 500, String(value));
  }
});

test("fetchSession says the server can send when its capabilities include submission", async () => {
  const body = JSON.stringify({ ...session, capabilities: { "urn:ietf:params:jmap:core": {}, "urn:ietf:params:jmap:submission": {} } });
  assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).canSend, true);
});

test("fetchSession says the server can't send when its capabilities leave out submission", async () => {
  for (const capabilities of [undefined, {}, { "urn:ietf:params:jmap:core": {}, "urn:ietf:params:jmap:mail": {} }]) {
    const body = JSON.stringify({ ...session, capabilities });
    assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).canSend, false, JSON.stringify(capabilities));
  }
});

test("fetchSession keeps the session's downloadUrl exactly as the server sent it", async () => {
  const downloadUrl = "/jmap/download/{accountId}/{blobId}/{name}?accept={type}";
  const body = JSON.stringify({ ...session, downloadUrl });
  assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).downloadUrl, downloadUrl);
});

test("fetchSession returns an empty downloadUrl when the session has none", async () => {
  const body = JSON.stringify({ ...session, downloadUrl: undefined });
  assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).downloadUrl, "");
});

test("fetchSession returns an empty downloadUrl when the session's isn't a string", async () => {
  for (const downloadUrl of [null, 7, true, {}, ["/jmap/download/{blobId}"]]) {
    const body = JSON.stringify({ ...session, downloadUrl });
    assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).downloadUrl, "", JSON.stringify(downloadUrl));
  }
});

test("fetchSession keeps the event source URL template as the server sent it", async () => {
  const eventSourceUrl = "/jmap/eventsource/?types={types}&closeafter={closeafter}&ping={ping}";
  const body = JSON.stringify({ ...session, eventSourceUrl });
  assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).eventSourceUrl, eventSourceUrl);
});

test("fetchSession gives an empty event source URL when the session has none or one that isn't a string", async () => {
  for (const eventSourceUrl of [undefined, null, 7, ["/jmap/eventsource/"]]) {
    const body = JSON.stringify({ ...session, eventSourceUrl });
    assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).eventSourceUrl, "", String(eventSourceUrl));
  }
});

const downloadValues = { accountId: "a1", blobId: "b2", name: "notes.txt", type: "application/octet-stream" };

test("fillUrlTemplate puts each named value in its placeholder", () => {
  const template = "https://mail.example.test/jmap/download/{accountId}/{blobId}/{name}?accept={type}";
  assert.equal(
    fillUrlTemplate(template, downloadValues, sessionUrl),
    "https://mail.example.test/jmap/download/a1/b2/notes.txt?accept=application%2Foctet-stream",
  );
});

test("fillUrlTemplate percent-encodes slashes, spaces, question marks, hashes and non-ASCII characters in values", () => {
  const template = "https://mail.example.test/jmap/download/{accountId}/{blobId}/{name}";
  assert.equal(
    fillUrlTemplate(template, { ...downloadValues, name: "a/b c?d#e é.txt" }, sessionUrl),
    "https://mail.example.test/jmap/download/a1/b2/a%2Fb%20c%3Fd%23e%20%C3%A9.txt",
  );
});

test("fillUrlTemplate leaves a placeholder that values lacks as it is", () => {
  const template = "https://mail.example.test/jmap/download/{accountId}?accept={type}&inherited={toString}";
  assert.equal(
    fillUrlTemplate(template, { accountId: "a1" }, sessionUrl),
    "https://mail.example.test/jmap/download/a1?accept={type}&inherited={toString}",
  );
});

test("fillUrlTemplate resolves a relative template against the base URL", () => {
  const template = "/jmap/download/{accountId}/{blobId}/{name}?accept={type}";
  assert.equal(
    fillUrlTemplate(template, downloadValues, sessionUrl),
    "https://mail.example.test/jmap/download/a1/b2/notes.txt?accept=application%2Foctet-stream",
  );
});

const blobUrl = "https://mail.example.test/jmap/download/a1/b2/logo.png?accept=application%2Foctet-stream";

test("fetchBlob fetches the URL with no options and returns its bytes", async () => {
  const calls = [];
  const fetch = async (...args) => {
    calls.push(args);
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]), { status: 200 });
  };
  const bytes = await fetchBlob({ fetch, url: blobUrl });
  assert.deepEqual(calls, [[blobUrl]]);
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
});

test("fetchBlob throws RequestRefused on 401 and on 403", async () => {
  for (const status of [401, 403]) {
    await assert.rejects(fetchBlob({ fetch: answering("", status), url: blobUrl }), (error) => error instanceof RequestRefused, String(status));
  }
});

test("fetchBlob names the URL and the status of an HTTP error that isn't a refusal", async () => {
  for (const status of [404, 500]) {
    await assert.rejects(fetchBlob({ fetch: answering("<html>", status), url: blobUrl }), (error) => {
      assert.equal(error.message, `${blobUrl} answered HTTP ${status}.`);
      assert.ok(!(error instanceof RequestRefused));
      return true;
    });
  }
});

test("fetchBlob names the URL and the cause when fetch throws", async () => {
  const fetch = async () => {
    throw new TypeError("network down");
  };
  await assert.rejects(fetchBlob({ fetch, url: blobUrl }), (error) => {
    assert.ok(error.message.startsWith(`Couldn't reach ${blobUrl} (network down)`));
    return true;
  });
});

const apiUrl = "https://mail.example.test/jmap/";

function recordingFetch(body, status = 200) {
  const calls = [];
  const fetch = async (...args) => {
    calls.push(args);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { fetch, calls };
}

const methodResponses = (...responses) => ({ methodResponses: responses, sessionState: "s" });

test("the requester posts the calls to the API URL with the capabilities and the account id added", async () => {
  const { fetch, calls } = recordingFetch(methodResponses(["Mailbox/get", { list: [] }, "m"]));
  await createRequester({ fetch, apiUrl, accountId: "a1" })([["Mailbox/get", { ids: null }, "m"]]);
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, apiUrl);
  assert.equal(options.method, "POST");
  assert.deepEqual(options.headers, { "Content-Type": "application/json", Accept: "application/json" });
  assert.deepEqual(JSON.parse(options.body), {
    using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
    methodCalls: [["Mailbox/get", { ids: null, accountId: "a1" }, "m"]],
  });
});

test("the requester adds the capabilities a request asks for to the core and mail ones, each once", async () => {
  const { fetch, calls } = recordingFetch(methodResponses(["Identity/get", { list: [] }, "i"]));
  const using = ["urn:ietf:params:jmap:submission", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"];
  await createRequester({ fetch, apiUrl, accountId: "a1" })([["Identity/get", { ids: null }, "i"]], { using });
  assert.deepEqual(JSON.parse(calls[0][1].body).using, [
    "urn:ietf:params:jmap:core",
    "urn:ietf:params:jmap:mail",
    "urn:ietf:params:jmap:submission",
  ]);
});

test("the requester keeps an account id the call names", async () => {
  const { fetch, calls } = recordingFetch(methodResponses(["Mailbox/get", {}, "m"]));
  await createRequester({ fetch, apiUrl, accountId: "a1" })([["Mailbox/get", { accountId: "a2" }, "m"]]);
  assert.equal(JSON.parse(calls[0][1].body).methodCalls[0][1].accountId, "a2");
});

test("the requester doesn't change the calls it is given", async () => {
  const { fetch } = recordingFetch(methodResponses(["Mailbox/get", {}, "m"]));
  const calls = [["Mailbox/get", { ids: null }, "m"]];
  await createRequester({ fetch, apiUrl, accountId: "a1" })(calls);
  assert.deepEqual(calls, [["Mailbox/get", { ids: null }, "m"]]);
});

test("the requester returns each response's arguments by call id", async () => {
  const { fetch } = recordingFetch(methodResponses(["Mailbox/query", { ids: ["i1"] }, "inbox"], ["Mailbox/get", { list: [] }, "boxes"]));
  const result = await createRequester({ fetch, apiUrl, accountId: "a1" })([]);
  assert.deepEqual(result, { inbox: { ids: ["i1"] }, boxes: { list: [] } });
});

test("the requester keeps the first response for a call id, such as a submission's before its implicit Email/set", async () => {
  const { fetch } = recordingFetch(
    methodResponses(
      ["EmailSubmission/set", { created: { send: { id: "es1" } } }, "send"],
      ["Email/set", { updated: { e1: null } }, "send"],
    ),
  );
  const result = await createRequester({ fetch, apiUrl, accountId: "a1" })([]);
  assert.deepEqual(result, { send: { created: { send: { id: "es1" } } } });
});

test("the requester leaves out an error that repeats an earlier response's call id, without throwing", async () => {
  const { fetch } = recordingFetch(
    methodResponses(
      ["EmailSubmission/set", { created: { send: { id: "es1" } } }, "send"],
      ["error", { type: "serverFail", description: "Couldn't move the email." }, "send"],
    ),
  );
  const result = await createRequester({ fetch, apiUrl, accountId: "a1" })([]);
  assert.deepEqual(result, { send: { created: { send: { id: "es1" } } } });
});

test("the requester throws a MethodError with the error's type and description", async () => {
  const { fetch } = recordingFetch(methodResponses(["error", { type: "invalidArguments", description: "bad filter" }, "q"]));
  await assert.rejects(createRequester({ fetch, apiUrl, accountId: "a1" })([]), (error) => {
    assert.ok(error instanceof MethodError);
    assert.equal(error.type, "invalidArguments");
    assert.equal(error.message, "q: bad filter");
    return true;
  });
});

test("a MethodError without a description says its type", async () => {
  const { fetch } = recordingFetch(methodResponses(["error", { type: "serverFail" }, "q"]));
  await assert.rejects(createRequester({ fetch, apiUrl, accountId: "a1" })([]), { message: "q: serverFail" });
});

test("the requester throws RequestRefused on 401 and on 403", async () => {
  for (const status of [401, 403]) {
    const { fetch } = recordingFetch("", status);
    await assert.rejects(createRequester({ fetch, apiUrl, accountId: "a1" })([]), (error) => error instanceof RequestRefused, String(status));
  }
});

test("the requester adds a problem's detail to an HTTP error's message", async () => {
  const { fetch } = recordingFetch({ type: "urn:ietf:params:jmap:error:limit", detail: "Too many calls." }, 500);
  await assert.rejects(createRequester({ fetch, apiUrl, accountId: "a1" })([]), { message: `${apiUrl} answered HTTP 500: Too many calls.` });
});

test("the requester explains an HTTP error that has no detail", async () => {
  const { fetch } = recordingFetch("<html>", 502);
  await assert.rejects(createRequester({ fetch, apiUrl, accountId: "a1" })([]), { message: `${apiUrl} answered HTTP 502.` });
});

test("the requester refuses an answer that isn't JMAP method responses", async () => {
  for (const body of ["<html>", "{}", "null", '{"methodResponses": 1}']) {
    const { fetch } = recordingFetch(body);
    await assert.rejects(createRequester({ fetch, apiUrl, accountId: "a1" })([]), /didn't answer with JMAP method responses/, body);
  }
});

test("the requester names the URL and the cause when fetch throws", async () => {
  const fetch = async () => {
    throw new TypeError("network down");
  };
  await assert.rejects(createRequester({ fetch, apiUrl, accountId: "a1" })([]), (error) => {
    assert.ok(error.message.startsWith(`Couldn't reach ${apiUrl} (network down)`));
    assert.match(error.message, /reloading the page/);
    return true;
  });
});
