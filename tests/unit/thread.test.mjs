import { test } from "node:test";
import assert from "node:assert/strict";
import { MethodError, RequestRefused } from "../../web/core/jmap.js";
import {
  bodyParts,
  buildSeenCall,
  emailToMarkUnread,
  fetchEmails,
  fetchThread,
  fetchThreadEmailIds,
  planThreadUpdate,
  formatAddress,
  formatAddressList,
  formatEmailDate,
  formatSize,
  setSeen,
  threadHash,
  threadIdFromHash,
  unreadEmailIds,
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
          properties: [
            "id",
            "threadId",
            "mailboxIds",
            "keywords",
            "messageId",
            "references",
            "from",
            "to",
            "cc",
            "replyTo",
            "subject",
            "receivedAt",
            "htmlBody",
            "bodyValues",
            "attachments",
          ],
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
          properties: [
            "id",
            "threadId",
            "mailboxIds",
            "keywords",
            "messageId",
            "references",
            "from",
            "to",
            "cc",
            "replyTo",
            "subject",
            "receivedAt",
            "htmlBody",
            "bodyValues",
            "attachments",
          ],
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

test("bodyParts puts each image imagePartIds names in its place among the text parts, with its part id and name", () => {
  const parts = bodyParts(
    {
      htmlBody: [
        { partId: "1", type: "text/plain" },
        { partId: "2", type: "image/png", name: "photo.png" },
        { partId: "3", type: "text/plain" },
        { partId: "4", type: "image/jpeg", name: null },
        { partId: "5", type: "image/gif", name: "left-out.gif" },
      ],
      bodyValues: {
        1: { value: "Before", isTruncated: false },
        3: { value: "After", isTruncated: false },
      },
    },
    { imagePartIds: new Set(["2", "4"]) },
  );
  assert.deepEqual(parts, [
    { kind: "text", value: "Before", truncated: false },
    { kind: "image", partId: "2", name: "photo.png" },
    { kind: "text", value: "After", truncated: false },
    { kind: "image", partId: "4", name: "" },
  ]);
});

test("bodyParts leaves images out without imagePartIds", () => {
  const email = {
    htmlBody: [
      { partId: "1", type: "text/plain" },
      { partId: "2", type: "image/png", name: "photo.png" },
    ],
    bodyValues: { 1: { value: "Hi", isTruncated: false } },
  };
  assert.deepEqual(bodyParts(email), [{ kind: "text", value: "Hi", truncated: false }]);
  assert.deepEqual(bodyParts(email, {}), [{ kind: "text", value: "Hi", truncated: false }]);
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

test("unreadEmailIds returns the ids of the emails without $seen, in thread order", () => {
  const thread = {
    id: "t1",
    emails: [
      { id: "e1", keywords: { $seen: true } },
      { id: "e2", keywords: { $flagged: true } },
      { id: "e3", keywords: { $seen: true, $flagged: true } },
      { id: "e4", keywords: {} },
    ],
  };
  assert.deepEqual(unreadEmailIds(thread), ["e2", "e4"]);
});

test("unreadEmailIds returns nothing for a thread whose emails are all read", () => {
  const thread = { id: "t1", emails: [{ id: "e1", keywords: { $seen: true } }, { id: "e2", keywords: { $seen: true } }] };
  assert.deepEqual(unreadEmailIds(thread), []);
});

test("unreadEmailIds counts an email without keywords as unread", () => {
  assert.deepEqual(unreadEmailIds({ id: "t1", emails: [{ id: "e1" }] }), ["e1"]);
});

test("emailToMarkUnread picks the newest email in the Inbox when the newest of all is elsewhere", () => {
  const thread = {
    id: "t1",
    emails: [
      { id: "e1", mailboxIds: { inbox: true } },
      { id: "e2", mailboxIds: { inbox: true, receipts: true } },
      { id: "e3", mailboxIds: { sent: true } },
    ],
  };
  assert.equal(emailToMarkUnread(thread, "inbox"), "e2");
});

test("emailToMarkUnread picks the newest email when none is in the Inbox", () => {
  const thread = {
    id: "t1",
    emails: [
      { id: "e1", mailboxIds: { archive: true } },
      { id: "e2", mailboxIds: { sent: true } },
    ],
  };
  assert.equal(emailToMarkUnread(thread, "inbox"), "e2");
});

test("emailToMarkUnread returns null for a thread with no emails", () => {
  assert.equal(emailToMarkUnread({ id: "t1", emails: [] }, "inbox"), null);
});

test("buildSeenCall sets $seen on each email to mark them read", () => {
  assert.deepEqual(buildSeenCall(["e1", "e2"], true), [
    "Email/set",
    { update: { e1: { "keywords/$seen": true }, e2: { "keywords/$seen": true } } },
    "seen",
  ]);
});

test("buildSeenCall removes $seen from each email to mark them unread", () => {
  assert.deepEqual(buildSeenCall(["e1", "e2"], false), [
    "Email/set",
    { update: { e1: { "keywords/$seen": null }, e2: { "keywords/$seen": null } } },
    "seen",
  ]);
});

test("setSeen sends the one Email/set call", async () => {
  for (const seen of [true, false]) {
    const { request, calls } = fakeRequest({ seen: { updated: { e1: null } } });
    await setSeen(request, ["e1"], seen);
    assert.deepEqual(calls, [[["Email/set", { update: { e1: { "keywords/$seen": seen ? true : null } } }, "seen"]]], String(seen));
  }
});

test("setSeen resolves when the server updated every email", async () => {
  const { request } = fakeRequest({ seen: { updated: { e1: null, e2: { size: 100 } }, notUpdated: null } });
  assert.equal(await setSeen(request, ["e1", "e2"], true), undefined);
});

test("setSeen throws the description of an email the server didn't update", async () => {
  const { request } = fakeRequest({
    seen: { updated: { e1: null }, notUpdated: { e2: { type: "forbidden", description: "The second can't be changed." } } },
  });
  await assert.rejects(setSeen(request, ["e1", "e2"], true), { name: "Error", message: "The second can't be changed." });
});

test("setSeen throws the description of the first email, in the order given, that the server didn't update", async () => {
  const { request } = fakeRequest({
    seen: {
      notUpdated: {
        e2: { type: "forbidden", description: "The second can't be changed." },
        e1: { type: "forbidden", description: "The first can't be changed." },
      },
    },
  });
  await assert.rejects(setSeen(request, ["e1", "e2"], true), { name: "Error", message: "The first can't be changed." });
});

test("setSeen throws the type of a failure that has no description", async () => {
  const { request } = fakeRequest({ seen: { notUpdated: { e1: { type: "notFound" } } } });
  await assert.rejects(setSeen(request, ["e1"], false), { name: "Error", message: "notFound" });
});

test("setSeen throws when the server neither updated an email nor said why not", async () => {
  for (const answer of [{ seen: { updated: { e1: null } } }, { seen: { updated: null, notUpdated: null } }, {}]) {
    const { request } = fakeRequest(answer);
    await assert.rejects(
      setSeen(request, ["e1", "e2"], true),
      { name: "Error", message: "The mail server didn't say whether it was changed." },
      JSON.stringify(answer),
    );
  }
});

test("setSeen passes on the requester's refusals and method errors", async () => {
  for (const error of [new RequestRefused("The mail server refused the request."), new MethodError("seen: Bad", "invalidArguments")]) {
    const request = async () => {
      throw error;
    };
    await assert.rejects(setSeen(request, ["e1"], true), (thrown) => thrown === error);
  }
});
