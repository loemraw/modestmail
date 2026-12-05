import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchThreadPage, findInbox, formatRowDate, PAGE_SIZE, sameRow } from "../../web/core/threads.js";

function fakeRequest(response) {
  const calls = [];
  const request = async (methodCalls) => {
    calls.push(methodCalls);
    return typeof response === "function" ? response(methodCalls) : response;
  };
  return { request, calls };
}

const email = (id, fields = {}) => ({
  id,
  threadId: `t-${id}`,
  from: [{ name: "Casey Test", email: "casey@example.test" }],
  subject: `Subject ${id}`,
  receivedAt: "2026-12-04T10:00:00Z",
  preview: `Preview ${id}`,
  keywords: { $seen: true },
  ...fields,
});

const page = ({ ids, emails, threads = [], total }) => ({
  query: { ids, ...(total === undefined ? {} : { total }) },
  emails: { list: emails },
  threads: { list: threads },
});

test("findInbox asks for the mailbox with the inbox role and returns its id", async () => {
  const { request, calls } = fakeRequest({ inbox: { ids: ["m1", "m2"] } });
  assert.equal(await findInbox(request), "m1");
  assert.deepEqual(calls, [[["Mailbox/query", { filter: { role: "inbox" } }, "inbox"]]]);
});

test("findInbox throws when the account has no Inbox", async () => {
  const { request } = fakeRequest({ inbox: { ids: [] } });
  await assert.rejects(findInbox(request), { message: "The account has no Inbox." });
});

test("fetchThreadPage sends the query, the emails and the threads in one request", async () => {
  const { request, calls } = fakeRequest(page({ ids: [], emails: [] }));
  await fetchThreadPage(request, { mailboxId: "m1", position: 100, limit: 25 });
  assert.deepEqual(calls, [
    [
      [
        "Email/query",
        {
          filter: { inMailbox: "m1" },
          sort: [{ property: "receivedAt", isAscending: false }],
          collapseThreads: true,
          position: 100,
          limit: 25,
          calculateTotal: true,
        },
        "query",
      ],
      [
        "Email/get",
        {
          "#ids": { resultOf: "query", name: "Email/query", path: "/ids" },
          properties: ["id", "threadId", "from", "subject", "receivedAt", "preview", "keywords"],
        },
        "emails",
      ],
      ["Thread/get", { "#ids": { resultOf: "emails", name: "Email/get", path: "/list/*/threadId" } }, "threads"],
    ],
  ]);
});

test("fetchThreadPage starts at the first thread and asks for a page of PAGE_SIZE", async () => {
  const { request, calls } = fakeRequest(page({ ids: [], emails: [] }));
  await fetchThreadPage(request, { mailboxId: "m1" });
  const [, args] = calls[0][0];
  assert.equal(args.position, 0);
  assert.equal(args.limit, PAGE_SIZE);
  assert.equal(PAGE_SIZE, 50);
});

test("fetchThreadPage makes a row of each email with its thread's size", async () => {
  const { request } = fakeRequest(
    page({ ids: ["e1"], emails: [email("e1")], threads: [{ id: "t-e1", emailIds: ["e0", "e1", "e2"] }], total: 1 }),
  );
  const { rows } = await fetchThreadPage(request, { mailboxId: "m1" });
  assert.deepEqual(rows, [
    {
      threadId: "t-e1",
      emailId: "e1",
      from: "Casey Test",
      subject: "Subject e1",
      preview: "Preview e1",
      receivedAt: "2026-12-04T10:00:00Z",
      unread: false,
      count: 3,
    },
  ]);
});

test("fetchThreadPage names the sender by name, else address, else Unknown sender", async () => {
  const { request } = fakeRequest(
    page({
      ids: ["e1", "e2", "e3", "e4"],
      emails: [
        email("e1"),
        email("e2", { from: [{ name: "", email: "bo@example.test" }] }),
        email("e3", { from: [{ email: "dee@example.test" }] }),
        email("e4", { from: null }),
      ],
    }),
  );
  const { rows } = await fetchThreadPage(request, { mailboxId: "m1" });
  assert.deepEqual(rows.map((row) => row.from), ["Casey Test", "bo@example.test", "dee@example.test", "Unknown sender"]);
});

test("fetchThreadPage fills in a missing subject and preview", async () => {
  const { request } = fakeRequest(page({ ids: ["e1"], emails: [email("e1", { subject: "", preview: undefined })] }));
  const { rows } = await fetchThreadPage(request, { mailboxId: "m1" });
  assert.equal(rows[0].subject, "(no subject)");
  assert.equal(rows[0].preview, "");
});

test("fetchThreadPage marks an email unread unless it has the $seen keyword", async () => {
  const { request } = fakeRequest(
    page({
      ids: ["e1", "e2", "e3"],
      emails: [email("e1", { keywords: {} }), email("e2", { keywords: { $flagged: true } }), email("e3", { keywords: { $seen: true } })],
    }),
  );
  const { rows } = await fetchThreadPage(request, { mailboxId: "m1" });
  assert.deepEqual(rows.map((row) => row.unread), [true, true, false]);
});

test("fetchThreadPage counts one email for a thread the response lacks", async () => {
  const { request } = fakeRequest(page({ ids: ["e1"], emails: [email("e1")], threads: [] }));
  const { rows } = await fetchThreadPage(request, { mailboxId: "m1" });
  assert.equal(rows[0].count, 1);
});

test("fetchThreadPage keeps the query's order and skips an id with no email", async () => {
  const { request } = fakeRequest(page({ ids: ["e3", "gone", "e1"], emails: [email("e1"), email("e3")] }));
  const { rows } = await fetchThreadPage(request, { mailboxId: "m1" });
  assert.deepEqual(rows.map((row) => row.emailId), ["e3", "e1"]);
});

test("fetchThreadPage reports the server's total", async () => {
  const { request } = fakeRequest(page({ ids: ["e1"], emails: [email("e1")], total: 120 }));
  assert.equal((await fetchThreadPage(request, { mailboxId: "m1" })).total, 120);
});

test("fetchThreadPage works out a total when the server sends none", async () => {
  const { request } = fakeRequest(page({ ids: ["e1", "e2"], emails: [email("e1"), email("e2")] }));
  assert.equal((await fetchThreadPage(request, { mailboxId: "m1", position: 50 })).total, 52);
});

const locale = "en-US";

function inTimeZone(zone, body) {
  return () => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      body(new Date(2026, 11, 4, 9, 5));
    } finally {
      if (before === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = before;
      }
    }
  };
}

for (const zone of ["America/Los_Angeles", "UTC", "Asia/Tokyo"]) {
  test(`formatRowDate shows only the time for today in ${zone}`, inTimeZone(zone, (now) => {
    const earlierToday = new Date(2026, 11, 4, 0, 30);
    const expected = new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(earlierToday);
    assert.equal(formatRowDate(earlierToday.toISOString(), { now, locale }), expected);
  }));

  test(`formatRowDate shows the day and month for earlier this year in ${zone}`, inTimeZone(zone, (now) => {
    const earlier = new Date(2026, 0, 1, 0, 30);
    const expected = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(earlier);
    const result = formatRowDate(earlier.toISOString(), { now, locale });
    assert.equal(result, expected);
    assert.ok(!result.includes("2026"));
  }));

  test(`formatRowDate adds the year for another year in ${zone}`, inTimeZone(zone, (now) => {
    const earlier = new Date(2025, 11, 31, 23, 30);
    const expected = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(earlier);
    const result = formatRowDate(earlier.toISOString(), { now, locale });
    assert.equal(result, expected);
    assert.ok(result.includes("2025"));
  }));

  test(`formatRowDate shows the day, not the time, for yesterday in ${zone}`, inTimeZone(zone, (now) => {
    const yesterday = new Date(2026, 11, 3, 23, 59);
    const expected = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(yesterday);
    assert.equal(formatRowDate(yesterday.toISOString(), { now, locale }), expected);
  }));
}

test("fetchThreadPage returns the query's ids, including those with no email", async () => {
  const { request } = fakeRequest(page({ ids: ["e1", "gone"], emails: [email("e1")] }));
  const result = await fetchThreadPage(request, { mailboxId: "m1" });
  assert.deepEqual(result.ids, ["e1", "gone"]);
  assert.equal(result.rows.length, 1);
});

const row = {
  threadId: "t1",
  emailId: "e1",
  from: "Casey Test",
  subject: "Ferry times",
  preview: "Shall we take the 9:40?",
  receivedAt: "2026-12-04T09:00:00Z",
  unread: true,
  count: 2,
};

test("sameRow is true for rows that show the same, whichever email they were made from", () => {
  assert.equal(sameRow(row, { ...row }), true);
  assert.equal(sameRow(row, { ...row, emailId: "e2" }), true);
});

test("sameRow is false when any field a row shows differs", () => {
  const changes = {
    threadId: "t2",
    from: "Jordan Example",
    count: 3,
    receivedAt: "2026-12-04T10:00:00Z",
    subject: "Re: Ferry times",
    preview: "Yes, see you there.",
    unread: false,
  };
  for (const [field, value] of Object.entries(changes)) {
    assert.equal(sameRow(row, { ...row, [field]: value }), false, field);
  }
});
