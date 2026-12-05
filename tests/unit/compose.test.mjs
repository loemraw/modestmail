import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEmailCall, buildSubmissionCall, createdId, fetchSendingSetup, NotCreated, parseAddresses } from "../../web/core/compose.js";

test("parseAddresses reads a bare address with no name", () => {
  assert.deepEqual(parseAddresses("casey@example.test"), {
    addresses: [{ name: null, email: "casey@example.test" }],
    invalid: [],
  });
});

test("parseAddresses reads a name before an address in angle brackets", () => {
  assert.deepEqual(parseAddresses("Casey Test <casey@example.test>"), {
    addresses: [{ name: "Casey Test", email: "casey@example.test" }],
    invalid: [],
  });
});

test("parseAddresses takes the quotes off a quoted name and keeps the comma inside them", () => {
  assert.deepEqual(parseAddresses('"Test, Casey Jr." <casey@example.test>, dana@example.test'), {
    addresses: [
      { name: "Test, Casey Jr.", email: "casey@example.test" },
      { name: null, email: "dana@example.test" },
    ],
    invalid: [],
  });
});

test("parseAddresses keeps an angle bracket inside a quoted name", () => {
  assert.deepEqual(parseAddresses('"a<b" <c@example.test>'), {
    addresses: [{ name: "a<b", email: "c@example.test" }],
    invalid: [],
  });
});

test("parseAddresses gives an address in angle brackets with no name a null name", () => {
  assert.deepEqual(parseAddresses("<casey@example.test>").addresses, [{ name: null, email: "casey@example.test" }]);
});

test("parseAddresses reads several entries, trimming them and skipping empty ones", () => {
  assert.deepEqual(parseAddresses("  casey@example.test ,, Dana <dana@example.test>,  ,"), {
    addresses: [
      { name: null, email: "casey@example.test" },
      { name: "Dana", email: "dana@example.test" },
    ],
    invalid: [],
  });
});

test("parseAddresses separates entries with semicolons as with commas", () => {
  assert.deepEqual(parseAddresses("Ann <ann@example.test>; Bob <bob@example.test>"), {
    addresses: [
      { name: "Ann", email: "ann@example.test" },
      { name: "Bob", email: "bob@example.test" },
    ],
    invalid: [],
  });
});

test("parseAddresses names two addresses missing the comma between them as one invalid entry", () => {
  assert.deepEqual(parseAddresses("Ann <ann@example.test> Bob <bob@example.test>"), {
    addresses: [],
    invalid: ["Ann <ann@example.test> Bob <bob@example.test>"],
  });
});

test("parseAddresses returns nothing for empty input", () => {
  for (const text of ["", "   ", " , , ", " ; ;"]) {
    assert.deepEqual(parseAddresses(text), { addresses: [], invalid: [] }, JSON.stringify(text));
  }
});

test("parseAddresses lists each invalid entry as typed, trimmed, and keeps the valid ones", () => {
  const text = "casey@example.test, bob@ , @example.test, dana, a@b@example.test, e f@example.test, Eve <eve@>, Fay <fay@example.test> later";
  assert.deepEqual(parseAddresses(text), {
    addresses: [{ name: null, email: "casey@example.test" }],
    invalid: ["bob@", "@example.test", "dana", "a@b@example.test", "e f@example.test", "Eve <eve@>", "Fay <fay@example.test> later"],
  });
});

function fakeRequest(response) {
  const calls = [];
  const request = async (...args) => {
    calls.push(args);
    return response;
  };
  return { request, calls };
}

const alice = { id: "i1", name: "Alice", email: "alice@example.test" };
const shared = { id: "i2", name: "Team", email: "team@example.test" };

const setupResponse = ({ drafts = ["d1"], sent = ["s1"], identities = [shared, alice] } = {}) => ({
  drafts: { ids: drafts },
  sent: { ids: sent },
  identities: { list: identities },
});

test("fetchSendingSetup asks for Drafts, Sent and the identities in one request that uses submission", async () => {
  const { request, calls } = fakeRequest(setupResponse());
  await fetchSendingSetup(request, "alice@example.test");
  assert.deepEqual(calls, [
    [
      [
        ["Mailbox/query", { filter: { role: "drafts" } }, "drafts"],
        ["Mailbox/query", { filter: { role: "sent" } }, "sent"],
        ["Identity/get", { ids: null }, "identities"],
      ],
      { using: ["urn:ietf:params:jmap:submission"] },
    ],
  ]);
});

test("fetchSendingSetup chooses the identity whose address is the username, ignoring case", async () => {
  const { request } = fakeRequest(setupResponse());
  assert.deepEqual(await fetchSendingSetup(request, "Alice@Example.TEST"), { identity: alice, draftsId: "d1", sentId: "s1" });
});

test("fetchSendingSetup matches an upper-case identity address to a lower-case username", async () => {
  const upper = { id: "i3", name: "Alice", email: "ALICE@EXAMPLE.TEST" };
  const { request } = fakeRequest(setupResponse({ identities: [shared, upper] }));
  assert.equal((await fetchSendingSetup(request, "alice@example.test")).identity, upper);
});

test("fetchSendingSetup matches a lower-case identity address to an upper-case username", async () => {
  const { request } = fakeRequest(setupResponse());
  assert.equal((await fetchSendingSetup(request, "ALICE@EXAMPLE.TEST")).identity, alice);
});

test("fetchSendingSetup chooses the first identity when none has the username's address", async () => {
  const { request } = fakeRequest(setupResponse());
  assert.equal((await fetchSendingSetup(request, "someone@example.com")).identity, shared);
});

test("fetchSendingSetup returns a null draftsId when the account has no Drafts mailbox", async () => {
  const { request } = fakeRequest(setupResponse({ drafts: [] }));
  assert.equal((await fetchSendingSetup(request, "alice@example.test")).draftsId, null);
});

test("fetchSendingSetup throws when the account has no identity", async () => {
  const { request } = fakeRequest(setupResponse({ identities: [] }));
  await assert.rejects(fetchSendingSetup(request, "alice@example.test"), { message: "This account has no identity to send from." });
});

test("fetchSendingSetup throws when the account has no Sent mailbox", async () => {
  const { request } = fakeRequest(setupResponse({ sent: [] }));
  await assert.rejects(fetchSendingSetup(request, "alice@example.test"), { message: "The account has no Sent mailbox." });
});

const message = {
  identity: { id: "i1", name: "", email: "alice@example.test", replyTo: null, bcc: null },
  sentId: "s1",
  to: [{ name: "Casey Test", email: "casey@example.test" }],
  cc: [],
  subject: "Lunch",
  body: "Noon?",
};

test("buildEmailCall creates a draft in Drafts, with Cc when there is one", () => {
  const cc = [{ name: null, email: "dana@example.test" }];
  assert.deepEqual(buildEmailCall({ ...message, draftsId: "d1", cc }), [
    "Email/set",
    {
      create: {
        draft: {
          mailboxIds: { d1: true },
          keywords: { $draft: true, $seen: true },
          from: [{ name: null, email: "alice@example.test" }],
          to: [{ name: "Casey Test", email: "casey@example.test" }],
          cc: [{ name: null, email: "dana@example.test" }],
          subject: "Lunch",
          bodyValues: { body: { value: "Noon?" } },
          textBody: [{ partId: "body", type: "text/plain" }],
        },
      },
    },
    "draft",
  ]);
});

test("buildEmailCall creates the email in Sent, with no Cc, when there is no Drafts mailbox", () => {
  const identity = { id: "i1", name: "Alice", email: "alice@example.test" };
  assert.deepEqual(buildEmailCall({ ...message, identity, draftsId: null }), [
    "Email/set",
    {
      create: {
        draft: {
          mailboxIds: { s1: true },
          keywords: { $seen: true },
          from: [{ name: "Alice", email: "alice@example.test" }],
          to: [{ name: "Casey Test", email: "casey@example.test" }],
          subject: "Lunch",
          bodyValues: { body: { value: "Noon?" } },
          textBody: [{ partId: "body", type: "text/plain" }],
        },
      },
    },
    "draft",
  ]);
});

test("buildEmailCall leaves out To when there is no one to put in it", () => {
  const cc = [{ name: null, email: "dana@example.test" }];
  const [, { create }] = buildEmailCall({ ...message, draftsId: "d1", to: [], cc });
  assert.ok(!("to" in create.draft));
  assert.deepEqual(create.draft.cc, cc);
});

test("buildEmailCall adds the identity's Reply-To and Bcc when it has them", () => {
  const replyTo = [{ name: "Alice Replies", email: "replies@example.test" }];
  const bcc = [{ name: null, email: "archive@example.test" }];
  const identity = { ...message.identity, replyTo, bcc };
  const [, { create }] = buildEmailCall({ ...message, identity, draftsId: "d1" });
  assert.deepEqual(create.draft.replyTo, replyTo);
  assert.deepEqual(create.draft.bcc, bcc);
});

test("buildEmailCall leaves out Reply-To and Bcc when the identity's are missing, null or empty", () => {
  for (const value of [undefined, null, []]) {
    const identity = { ...message.identity, replyTo: value, bcc: value };
    const [, { create }] = buildEmailCall({ ...message, identity, draftsId: "d1" });
    assert.ok(!("replyTo" in create.draft), JSON.stringify(value));
    assert.ok(!("bcc" in create.draft), JSON.stringify(value));
  }
});

test("buildSubmissionCall sends the email and moves it from Drafts to Sent once it is sent", () => {
  assert.deepEqual(buildSubmissionCall({ identity: message.identity, emailId: "e1", draftsId: "d1", sentId: "s1" }), [
    "EmailSubmission/set",
    {
      create: { send: { identityId: "i1", emailId: "e1" } },
      onSuccessUpdateEmail: { "#send": { "mailboxIds/d1": null, "mailboxIds/s1": true, "keywords/$draft": null } },
    },
    "send",
  ]);
});

test("buildSubmissionCall leaves the email where it is when there is no Drafts mailbox", () => {
  assert.deepEqual(buildSubmissionCall({ identity: message.identity, emailId: "e1", draftsId: null, sentId: "s1" }), [
    "EmailSubmission/set",
    { create: { send: { identityId: "i1", emailId: "e1" } } },
    "send",
  ]);
});

test("createdId returns the id of the object created under the creation id", () => {
  assert.equal(createdId({ created: { draft: { id: "e1", blobId: "b1" } } }, "draft"), "e1");
});

test("createdId throws a NotCreated with the server's description of why the object wasn't created", () => {
  const response = { notCreated: { send: { type: "forbiddenFrom", description: "Not your address." } } };
  assert.throws(() => createdId(response, "send"), (error) => {
    assert.ok(error instanceof NotCreated);
    assert.equal(error.message, "Not your address.");
    return true;
  });
});

test("createdId throws a NotCreated with the error's type when it has no description", () => {
  assert.throws(() => createdId({ notCreated: { send: { type: "noRecipients" } } }, "send"), (error) => {
    assert.ok(error instanceof NotCreated);
    assert.equal(error.message, "noRecipients");
    return true;
  });
});

test("createdId throws a plain Error, not a NotCreated, when the response says nothing about the creation id", () => {
  for (const response of [{}, { created: {} }, { created: { draft: {} } }, { created: { other: { id: "x" } } }, undefined]) {
    assert.throws(
      () => createdId(response, "draft"),
      (error) => {
        assert.ok(!(error instanceof NotCreated));
        assert.equal(error.message, "The mail server didn't say whether it was created.");
        return true;
      },
      JSON.stringify(response),
    );
  }
});
