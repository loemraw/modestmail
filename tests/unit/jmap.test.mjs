import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequester, createUploader, fetchBlob, fetchSession, fillUrlTemplate, MethodError, RequestRefused } from "../../web/core/jmap.js";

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
    uploadUrl: "",
    maxSizeUpload: null,
    maxConcurrentUpload: 4,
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

test("fetchSession keeps the session's uploadUrl exactly as the server sent it", async () => {
  const uploadUrl = "/jmap/upload/{accountId}/";
  const body = JSON.stringify({ ...session, uploadUrl });
  assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).uploadUrl, uploadUrl);
});

test("fetchSession returns an empty uploadUrl when the session has none or one that isn't a string", async () => {
  for (const uploadUrl of [undefined, null, 7, true, {}, ["/jmap/upload/{accountId}/"]]) {
    const body = JSON.stringify({ ...session, uploadUrl });
    assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).uploadUrl, "", JSON.stringify(uploadUrl));
  }
});

test("fetchSession returns the server's maxSizeUpload and maxConcurrentUpload", async () => {
  const core = { maxSizeUpload: 50_000_000, maxConcurrentUpload: 2 };
  const body = JSON.stringify({ ...session, capabilities: { "urn:ietf:params:jmap:core": core } });
  const result = await fetchSession({ fetch: answering(body), sessionUrl });
  assert.equal(result.maxSizeUpload, 50_000_000);
  assert.equal(result.maxConcurrentUpload, 2);
});

test("fetchSession knows no upload size limit when the server sends no maxSizeUpload or an invalid one", async () => {
  for (const value of [undefined, null, 0, -3, "x", 1.5]) {
    const body = JSON.stringify({ ...session, capabilities: { "urn:ietf:params:jmap:core": { maxSizeUpload: value } } });
    assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).maxSizeUpload, null, String(value));
  }
});

test("fetchSession uses 4 when the server sends no maxConcurrentUpload or an invalid one", async () => {
  for (const value of [undefined, null, 0, -3, "x", 1.5]) {
    const body = JSON.stringify({ ...session, capabilities: { "urn:ietf:params:jmap:core": { maxConcurrentUpload: value } } });
    assert.equal((await fetchSession({ fetch: answering(body), sessionUrl })).maxConcurrentUpload, 4, String(value));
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

const uploadUrl = "https://mail.example.test/jmap/upload/a1/";
const uploaded = (blobId, type = "text/plain", size = 5) => JSON.stringify({ accountId: "a1", blobId, type, size });
const settle = () => new Promise((resolve) => setImmediate(resolve));

// A fetch that holds each upload until the test answers it, and rejects it with its signal's
// reason when the signal aborts.
function heldFetch() {
  const held = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const fetch = (url, options) => {
    inFlight += 1;
    mostInFlight = Math.max(mostInFlight, inFlight);
    return new Promise((resolve, reject) => {
      const finish = (settleWith) => (value) => {
        inFlight -= 1;
        settleWith(value);
      };
      held.push({ body: options.body, answer: finish(resolve), fail: finish(reject) });
      options.signal?.addEventListener("abort", () => finish(reject)(options.signal.reason));
    });
  };
  return { fetch, held, mostInFlight: () => mostInFlight };
}

test("the uploader posts the body to the upload URL with its type as the Content-Type, passing the signal on", async () => {
  const { fetch, calls } = recordingFetch(uploaded("b1"), 201);
  const body = new Blob(["Hello"], { type: "text/plain" });
  const controller = new AbortController();
  await createUploader({ fetch, url: uploadUrl, maxConcurrent: 4 })(body, { type: "text/plain", signal: controller.signal });
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, uploadUrl);
  assert.equal(options.method, "POST");
  assert.deepEqual(options.headers, { "Content-Type": "text/plain" });
  assert.equal(options.body, body);
  assert.equal(options.signal, controller.signal);
});

test("the uploader resolves with the answer's blob id, type and size", async () => {
  const { fetch } = recordingFetch(uploaded("b1", "image/png", 2048), 201);
  const result = await createUploader({ fetch, url: uploadUrl, maxConcurrent: 4 })(new Blob(["x"]), { type: "image/png" });
  assert.deepEqual(result, { blobId: "b1", type: "image/png", size: 2048 });
});

test("the uploader throws RequestRefused on 401 and on 403", async () => {
  for (const status of [401, 403]) {
    const upload = createUploader({ fetch: answering("", status), url: uploadUrl, maxConcurrent: 4 });
    await assert.rejects(upload(new Blob(["x"]), { type: "text/plain" }), (error) => error instanceof RequestRefused, String(status));
  }
});

test("the uploader gives a problem's detail as the message of an HTTP error", async () => {
  const problem = JSON.stringify({ type: "urn:ietf:params:jmap:error:limit", status: 413, detail: "The file is too large." });
  const upload = createUploader({ fetch: answering(problem, 413), url: uploadUrl, maxConcurrent: 4 });
  await assert.rejects(upload(new Blob(["x"]), { type: "text/plain" }), (error) => {
    assert.equal(error.message, "The file is too large.");
    assert.ok(!(error instanceof RequestRefused));
    return true;
  });
});

test("the uploader names the URL and the status of an HTTP error without a detail", async () => {
  for (const body of ["<html>", "", JSON.stringify({ detail: 7 }), JSON.stringify({ title: "Busy" })]) {
    const upload = createUploader({ fetch: answering(body, 500), url: uploadUrl, maxConcurrent: 4 });
    await assert.rejects(upload(new Blob(["x"]), { type: "text/plain" }), { message: `${uploadUrl} answered HTTP 500.` }, body);
  }
});

test("the uploader names the URL and the cause when fetch throws", async () => {
  const fetch = async () => {
    throw new TypeError("network down");
  };
  const upload = createUploader({ fetch, url: uploadUrl, maxConcurrent: 4 });
  await assert.rejects(upload(new Blob(["x"]), { type: "text/plain" }), (error) => {
    assert.ok(error.message.startsWith(`Couldn't reach ${uploadUrl} (network down)`));
    assert.match(error.message, /reloading the page/);
    return true;
  });
});

test("the uploader refuses an answer that has no blob id", async () => {
  for (const body of ["<html>", "", "null", "{}", JSON.stringify({ blobId: 7, type: "text/plain", size: 5 })]) {
    const upload = createUploader({ fetch: answering(body, 201), url: uploadUrl, maxConcurrent: 4 });
    await assert.rejects(upload(new Blob(["x"]), { type: "text/plain" }), { message: "The mail server's answer to an upload has no blob id." }, body);
  }
});

test("the uploader has at most maxConcurrent uploads in flight, and starts the others in order as earlier ones finish", async () => {
  const { fetch, held, mostInFlight } = heldFetch();
  const upload = createUploader({ fetch, url: uploadUrl, maxConcurrent: 2 });
  const bodies = ["one", "two", "three", "four", "five"].map((text) => new Blob([text]));
  const started = () => held.map((posted) => bodies.indexOf(posted.body));
  const results = bodies.map((body) =>
    upload(body, { type: "text/plain" }).then(
      (answer) => answer.blobId,
      (error) => error.message,
    ),
  );
  await settle();
  assert.deepEqual(started(), [0, 1]);

  held[1].answer(new Response(uploaded("b2"), { status: 201 }));
  await settle();
  assert.deepEqual(started(), [0, 1, 2]);

  held[0].fail(new TypeError("network down"));
  await settle();
  assert.deepEqual(started(), [0, 1, 2, 3]);

  held[2].answer(new Response(uploaded("b3"), { status: 201 }));
  held[3].answer(new Response(uploaded("b4"), { status: 201 }));
  await settle();
  assert.deepEqual(started(), [0, 1, 2, 3, 4]);
  held[4].answer(new Response(uploaded("b5"), { status: 201 }));

  const [first, ...rest] = await Promise.all(results);
  assert.match(first, /network down/);
  assert.deepEqual(rest, ["b2", "b3", "b4", "b5"]);
  assert.equal(mostInFlight(), 2);
});

test("an upload aborted while it waits never fetches, rejects with the signal's reason and gives up its turn", async () => {
  const { fetch, held } = heldFetch();
  const upload = createUploader({ fetch, url: uploadUrl, maxConcurrent: 1 });
  const bodies = ["one", "two", "three"].map((text) => new Blob([text]));
  const controller = new AbortController();
  const first = upload(bodies[0], { type: "text/plain" });
  const waiting = upload(bodies[1], { type: "text/plain", signal: controller.signal });
  const third = upload(bodies[2], { type: "text/plain" });
  await settle();
  const reason = new Error("Removed");

  controller.abort(reason);

  await assert.rejects(waiting, (error) => error === reason);
  held[0].answer(new Response(uploaded("b1"), { status: 201 }));
  await first;
  await settle();
  assert.deepEqual(held.map((posted) => bodies.indexOf(posted.body)), [0, 2]);
  held[1].answer(new Response(uploaded("b3"), { status: 201 }));
  assert.equal((await third).blobId, "b3");
});

test("an upload whose signal has already aborted never fetches and rejects with the signal's reason", async () => {
  const { fetch, held } = heldFetch();
  const reason = new Error("Removed");
  const upload = createUploader({ fetch, url: uploadUrl, maxConcurrent: 4 });
  await assert.rejects(upload(new Blob(["x"]), { type: "text/plain", signal: AbortSignal.abort(reason) }), (error) => error === reason);
  assert.equal(held.length, 0);
});

test("an upload aborted in flight rejects as fetch does, and lets the next one start", async () => {
  const { fetch, held } = heldFetch();
  const upload = createUploader({ fetch, url: uploadUrl, maxConcurrent: 1 });
  const controller = new AbortController();
  const inFlight = upload(new Blob(["one"]), { type: "text/plain", signal: controller.signal });
  const next = upload(new Blob(["two"]), { type: "text/plain" });
  await settle();
  assert.equal(held.length, 1);
  const reason = new Error("Removed");

  controller.abort(reason);

  await assert.rejects(inFlight, (error) => error === reason);
  await settle();
  assert.equal(held.length, 2);
  held[1].answer(new Response(uploaded("b2"), { status: 201 }));
  assert.equal((await next).blobId, "b2");
});

test("an upload aborted while its answer is read rejects with the signal's reason", async () => {
  const fetch = async (url, { signal }) => ({
    ok: true,
    status: 201,
    json: () =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new TypeError("The body stream was aborted.")));
      }),
  });
  const upload = createUploader({ fetch, url: uploadUrl, maxConcurrent: 4 });
  const controller = new AbortController();
  const reading = upload(new Blob(["one"]), { type: "text/plain", signal: controller.signal });
  await settle();
  const reason = new Error("Removed");

  controller.abort(reason);

  await assert.rejects(reading, (error) => error === reason);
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
