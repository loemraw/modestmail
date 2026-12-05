import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bodyParts,
  fetchEmails,
  fetchThread,
  fetchThreadEmailIds,
  planThreadUpdate,
  formatAddress,
  formatAddressList,
  formatEmailDate,
  formatSize,
  threadHash,
  threadIdFromHash,
} from "../../web/core/thread.js";

function fakeRequest(response) {
  const calls = [];
  const request = async (methodCalls) => {
    calls.push(methodCalls);
    return response;
  };
  return { request, calls };
}

const email = (id) => ({ id, threadId: "t1", subject: `Subject ${id}` });

test("fetchThread asks for the thread and all its emails' bodies in one request", async () => {
  const { request, calls } = fakeRequest({ thread: { list: [], notFound: ["t1"] }, emails: { list: [] } });
  await fetchThread(request, "t1");
  assert.deepEqual(calls, [
    [
      ["Thread/get", { ids: ["t1"] }, "thread"],
      [
        "Email/get",
        {
          "#ids": { resultOf: "thread", name: "Thread/get", path: "/list/*/emailIds" },
          properties: ["id", "threadId", "from", "to", "cc", "subject", "receivedAt", "htmlBody", "bodyValues", "attachments"],
          fetchHTMLBodyValues: true,
          maxBodyValueBytes: 1048576,
          bodyProperties: ["partId", "blobId", "type", "charset", "cid", "name", "disposition", "size"],
        },
        "emails",
      ],
    ],
  ]);
});

test("fetchThread asks for each email's attachments, with each part's size", async () => {
  const { request, calls } = fakeRequest({ thread: { list: [], notFound: ["t1"] }, emails: { list: [] } });
  await fetchThread(request, "t1");
  const [, emailGet] = calls[0];
  const [name, { properties, bodyProperties }] = emailGet;
  assert.equal(name, "Email/get");
  assert.ok(properties.includes("attachments"), properties);
  assert.ok(bodyProperties.includes("size"), bodyProperties);
});

test("fetchThread returns null when the server has no such thread", async () => {
  const { request } = fakeRequest({ thread: { list: [], notFound: ["t1"] }, emails: { list: [] } });
  assert.equal(await fetchThread(request, "t1"), null);
});

test("fetchThread keeps the thread's order of emails and skips an id with no email", async () => {
  const { request } = fakeRequest({
    thread: { list: [{ id: "t1", emailIds: ["e1", "gone", "e2", "e3"] }], notFound: [] },
    emails: { list: [email("e3"), email("e1"), email("e2")], notFound: ["gone"] },
  });
  const thread = await fetchThread(request, "t1");
  assert.equal(thread.id, "t1");
  assert.deepEqual(thread.emails, [email("e1"), email("e2"), email("e3")]);
});

test("fetchThreadEmailIds asks only for the thread", async () => {
  const { request, calls } = fakeRequest({ thread: { list: [], notFound: ["t1"] } });
  await fetchThreadEmailIds(request, "t1");
  assert.deepEqual(calls, [[["Thread/get", { ids: ["t1"] }, "thread"]]]);
});

test("fetchThreadEmailIds returns the thread's email ids in its order", async () => {
  const { request } = fakeRequest({ thread: { list: [{ id: "t1", emailIds: ["e1", "e3", "e2"] }], notFound: [] } });
  assert.deepEqual(await fetchThreadEmailIds(request, "t1"), ["e1", "e3", "e2"]);
});

test("fetchThreadEmailIds returns null when the server has no such thread", async () => {
  const { request } = fakeRequest({ thread: { list: [], notFound: ["t1"] } });
  assert.equal(await fetchThreadEmailIds(request, "t1"), null);
});

test("fetchEmails asks for the emails with what fetchThread asks for of each", async () => {
  const { request, calls } = fakeRequest({ emails: { list: [], notFound: ["e1", "e2"] } });
  await fetchEmails(request, ["e1", "e2"]);
  assert.deepEqual(calls, [
    [
      [
        "Email/get",
        {
          ids: ["e1", "e2"],
          properties: ["id", "threadId", "from", "to", "cc", "subject", "receivedAt", "htmlBody", "bodyValues", "attachments"],
          fetchHTMLBodyValues: true,
          maxBodyValueBytes: 1048576,
          bodyProperties: ["partId", "blobId", "type", "charset", "cid", "name", "disposition", "size"],
        },
        "emails",
      ],
    ],
  ]);
});

test("fetchEmails returns the emails in the order asked for and leaves out those the server didn't return", async () => {
  const { request } = fakeRequest({ emails: { list: [email("e3"), email("e1")], notFound: ["gone"] } });
  assert.deepEqual(await fetchEmails(request, ["e1", "gone", "e3"]), [email("e1"), email("e3")]);
});

test("planThreadUpdate adds a new email at the end", () => {
  assert.deepEqual(planThreadUpdate(["e1", "e2"], ["e1", "e2", "e3"]), { remove: [], insert: [{ id: "e3", beforeId: null }] });
});

test("planThreadUpdate puts a new email in the middle before the shown email that follows it", () => {
  assert.deepEqual(planThreadUpdate(["e1", "e3"], ["e1", "e2", "e3"]), { remove: [], insert: [{ id: "e2", beforeId: "e3" }] });
});

test("planThreadUpdate puts a new first email before the shown first email", () => {
  assert.deepEqual(planThreadUpdate(["e2", "e3"], ["e1", "e2", "e3"]), { remove: [], insert: [{ id: "e1", beforeId: "e2" }] });
});

test("planThreadUpdate places several new emails in the thread's order", () => {
  assert.deepEqual(planThreadUpdate(["e2", "e4"], ["e1", "e2", "e3", "e4", "e5"]), {
    remove: [],
    insert: [
      { id: "e1", beforeId: "e2" },
      { id: "e3", beforeId: "e4" },
      { id: "e5", beforeId: null },
    ],
  });
});

test("planThreadUpdate removes an email the thread no longer has", () => {
  assert.deepEqual(planThreadUpdate(["e1", "e2", "e3"], ["e1", "e3"]), { remove: ["e2"], insert: [] });
});

test("planThreadUpdate removes a replaced draft and adds its replacement", () => {
  assert.deepEqual(planThreadUpdate(["e1", "draft1", "e2"], ["e1", "e2", "draft2"]), {
    remove: ["draft1"],
    insert: [{ id: "draft2", beforeId: null }],
  });
});

test("planThreadUpdate places a new email before a shown one that stays, not one that goes", () => {
  assert.deepEqual(planThreadUpdate(["e1", "gone", "e3"], ["e1", "new", "e3"]), {
    remove: ["gone"],
    insert: [{ id: "new", beforeId: "e3" }],
  });
});

test("planThreadUpdate plans nothing when the thread hasn't changed", () => {
  assert.deepEqual(planThreadUpdate(["e1", "e2"], ["e1", "e2"]), { remove: [], insert: [] });
});

test("planThreadUpdate returns null when the emails that stay are in another order", () => {
  assert.equal(planThreadUpdate(["e1", "e2", "e3"], ["e2", "e1", "e3"]), null);
  assert.equal(planThreadUpdate(["e1", "e2", "e3"], ["e3", "new", "e1"]), null);
});

test("bodyParts returns the HTML and text parts in htmlBody order, with whether each was truncated", () => {
  const parts = bodyParts({
    htmlBody: [
      { partId: "1", type: "text/html" },
      { partId: "2", type: "image/png" },
      { partId: "3", type: "text/plain" },
    ],
    bodyValues: {
      1: { value: "<p>Hello</p>", isTruncated: false },
      2: { value: "not text", isTruncated: false },
      3: { value: "Goodbye", isTruncated: true },
    },
  });
  assert.deepEqual(parts, [
    { kind: "html", value: "<p>Hello</p>", truncated: false },
    { kind: "text", value: "Goodbye", truncated: true },
  ]);
});

test("bodyParts counts a part as truncated only when isTruncated is true", () => {
  const parts = bodyParts({
    htmlBody: [{ partId: "1", type: "text/plain" }],
    bodyValues: { 1: { value: "Hi" } },
  });
  assert.deepEqual(parts, [{ kind: "text", value: "Hi", truncated: false }]);
});

test("bodyParts skips a part without a body value", () => {
  const parts = bodyParts({
    htmlBody: [
      { partId: "1", type: "text/html" },
      { partId: "2", type: "text/plain" },
    ],
    bodyValues: { 2: { value: "Only this", isTruncated: false } },
  });
  assert.deepEqual(parts, [{ kind: "text", value: "Only this", truncated: false }]);
});

test("bodyParts returns nothing for an email without htmlBody", () => {
  assert.deepEqual(bodyParts({}), []);
});

test("formatAddress writes the name and the address, or the address alone when there's no name", () => {
  assert.equal(formatAddress({ name: "Jordan Example", email: "jordan@example.test" }), "Jordan Example <jordan@example.test>");
  for (const name of [undefined, null, ""]) {
    assert.equal(formatAddress({ name, email: "jordan@example.test" }), "jordan@example.test", String(name));
  }
});

test("formatAddressList joins addresses with commas", () => {
  const list = [
    { name: "Alice", email: "alice@example.test" },
    { name: null, email: "casey@example.test" },
  ];
  assert.equal(formatAddressList(list), "Alice <alice@example.test>, casey@example.test");
});

test("formatAddressList returns an empty string for a missing or empty list", () => {
  for (const list of [undefined, null, []]) {
    assert.equal(formatAddressList(list), "", String(list));
  }
});

function inTimeZone(zone, body) {
  return () => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      body();
    } finally {
      if (before === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = before;
      }
    }
  };
}

const arrived = "2026-12-02T16:11:00Z";

for (const [zone, expected] of [
  ["UTC", /^Dec 2, 2026, 4:11\sPM$/],
  ["America/Los_Angeles", /^Dec 2, 2026, 8:11\sAM$/],
  ["Asia/Tokyo", /^Dec 3, 2026, 1:11\sAM$/],
]) {
  test(`formatEmailDate shows the date and the time in ${zone}`, inTimeZone(zone, () => {
    assert.match(formatEmailDate(arrived, { locale: "en-US" }), expected);
  }));
}

test("formatSize writes a size below 1000 bytes in bytes, in words", () => {
  assert.equal(formatSize(0, { locale: "en" }), "0 bytes");
  assert.equal(formatSize(1, { locale: "en" }), "1 byte");
  assert.equal(formatSize(999, { locale: "en" }), "999 bytes");
});

test("formatSize writes a larger size in the largest of kB, MB and GB that fits, to at most one decimal place", () => {
  assert.equal(formatSize(1000, { locale: "en" }), "1 kB");
  assert.equal(formatSize(1536, { locale: "en" }), "1.5 kB");
  assert.equal(formatSize(1_250_000, { locale: "en" }), "1.3 MB");
  assert.equal(formatSize(3_000_000_000, { locale: "en" }), "3 GB");
});

test("formatSize keeps a size that rounds up to 1000 of a unit in that unit", () => {
  assert.equal(formatSize(999_999, { locale: "en" }), "1,000 kB");
});

test("threadHash and threadIdFromHash round-trip an id that needs encoding", () => {
  const id = "a b+c/d&thread=e#f%g";
  const hash = threadHash(id);
  assert.ok(hash.startsWith("#thread="), hash);
  assert.equal(threadIdFromHash(hash), id);
});

test("threadHash writes the id after #thread=", () => {
  assert.equal(threadHash("t1"), "#thread=t1");
});

test("threadIdFromHash returns null for an empty hash", () => {
  assert.equal(threadIdFromHash(""), null);
  assert.equal(threadIdFromHash("#"), null);
});

test("threadIdFromHash returns null for a hash without thread", () => {
  assert.equal(threadIdFromHash("#folder=archive"), null);
});
