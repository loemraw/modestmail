import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addressesToText,
  buildEmailCall,
  buildKeywordCall,
  buildSubmissionCall,
  composeInitial,
  createdId,
  fetchSendingSetup,
  forwardSubject,
  NotCreated,
  parseAddresses,
  quote,
  replyRecipients,
  replySubject,
} from "../../web/core/compose.js";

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

test("addressesToText writes a name before its address in angle brackets, and an address with no name alone", () => {
  const list = [
    { name: "Casey Test", email: "casey@example.test" },
    { name: null, email: "dana@example.test" },
    { name: "", email: "riley@example.test" },
  ];
  assert.equal(addressesToText(list), "Casey Test <casey@example.test>, dana@example.test, riley@example.test");
});

test("addressesToText writes nothing for no addresses", () => {
  assert.equal(addressesToText([]), "");
});

test("addressesToText quotes a name holding a comma, semicolon, angle bracket or double quote, leaving out its double quotes", () => {
  const cases = [
    ["Test, Casey", '"Test, Casey" <casey@example.test>'],
    ["Test; Casey", '"Test; Casey" <casey@example.test>'],
    ["a<b", '"a<b" <casey@example.test>'],
    ["a>b", '"a>b" <casey@example.test>'],
    ['Casey "CT" Test', '"Casey CT Test" <casey@example.test>'],
  ];
  for (const [name, text] of cases) {
    assert.equal(addressesToText([{ name, email: "casey@example.test" }]), text, name);
  }
});

test("addressesToText writes what parseAddresses reads back, a name's double quotes left out", () => {
  const list = [
    { name: "Casey Test", email: "casey@example.test" },
    { name: null, email: "dana@example.test" },
    { name: "Test, Casey Jr.", email: "casey.jr@example.test" },
    { name: 'Riley "R" Placeholder', email: "riley@example.test" },
    { name: "a<b>; c", email: "c@example.test" },
  ];
  assert.deepEqual(parseAddresses(addressesToText(list)), {
    addresses: [
      { name: "Casey Test", email: "casey@example.test" },
      { name: null, email: "dana@example.test" },
      { name: "Test, Casey Jr.", email: "casey.jr@example.test" },
      { name: "Riley R Placeholder", email: "riley@example.test" },
      { name: "a<b>; c", email: "c@example.test" },
    ],
    invalid: [],
  });
});

test("replySubject puts Re: before a subject that doesn't start with it", () => {
  const cases = [
    ["Lunch", "Re: Lunch"],
    ["Fwd: Lunch", "Re: Fwd: Lunch"],
    ["Rest day", "Re: Rest day"],
    ["Are you free?", "Re: Are you free?"],
  ];
  for (const [subject, reply] of cases) {
    assert.equal(replySubject(subject), reply, subject);
  }
});

test("replySubject keeps a subject that already starts with Re:, whatever its case and spacing", () => {
  for (const subject of ["Re: Lunch", "RE: Lunch", "re:Lunch", "  Re : Lunch"]) {
    assert.equal(replySubject(subject), subject);
  }
});

test("replySubject counts a missing subject as empty", () => {
  for (const subject of [undefined, null, ""]) {
    assert.equal(replySubject(subject), "Re: ", String(subject));
  }
});

test("forwardSubject puts Fwd: before a subject that doesn't start with it", () => {
  const cases = [
    ["Lunch", "Fwd: Lunch"],
    ["Re: Lunch", "Fwd: Re: Lunch"],
    ["Fwded notes", "Fwd: Fwded notes"],
    ["F: Lunch", "Fwd: F: Lunch"],
  ];
  for (const [subject, forward] of cases) {
    assert.equal(forwardSubject(subject), forward, subject);
  }
});

test("forwardSubject keeps a subject that already starts with Fwd: or Fw:, whatever its case and spacing", () => {
  for (const subject of ["Fwd: Lunch", "FWD: Lunch", "Fw: Lunch", "FW:Lunch", "  fwd : Lunch"]) {
    assert.equal(forwardSubject(subject), subject);
  }
});

test("forwardSubject counts a missing subject as empty", () => {
  for (const subject of [undefined, null, ""]) {
    assert.equal(forwardSubject(subject), "Fwd: ", String(subject));
  }
});

const casey = { name: "Casey Test", email: "casey@example.test" };
const dana = { name: null, email: "dana@example.test" };
const riley = { name: "Riley Placeholder", email: "riley@example.test" };
const ownAddress = "alice@example.test";
const aliceAddress = { name: "Alice", email: ownAddress };
const caseyReplies = { name: "Casey Replies", email: "replies@example.test" };

test("replyRecipients replies to the original's Reply-To when it has one", () => {
  const email = { from: [casey], to: [aliceAddress, dana], cc: [riley], replyTo: [caseyReplies] };
  assert.deepEqual(replyRecipients(email, ownAddress), { to: [caseyReplies], cc: [] });
});

test("replyRecipients replies to the sender when the original's Reply-To is missing, null or empty", () => {
  for (const replyTo of [undefined, null, []]) {
    const email = { from: [casey], to: [aliceAddress], cc: [riley], replyTo };
    assert.deepEqual(replyRecipients(email, ownAddress), { to: [casey], cc: [] }, JSON.stringify(replyTo));
  }
});

test("replyRecipients replies to the original's To when the own address sent it, ignoring case", () => {
  const email = { from: [{ name: "Alice", email: "Alice@Example.TEST" }], to: [casey, dana], cc: [riley], replyTo: [caseyReplies] };
  assert.deepEqual(replyRecipients(email, ownAddress), { to: [casey, dana], cc: [] });
});

test("replyRecipients for Reply all puts the reply's recipients and then the original's To in To, and its Cc in Cc", () => {
  const email = { from: [casey], to: [dana, aliceAddress], cc: [riley], replyTo: null };
  assert.deepEqual(replyRecipients(email, ownAddress, { all: true }), { to: [casey, dana], cc: [riley] });
  const withReplyTo = { ...email, replyTo: [caseyReplies] };
  assert.deepEqual(replyRecipients(withReplyTo, ownAddress, { all: true }), { to: [caseyReplies, dana], cc: [riley] });
});

test("replyRecipients for Reply all to the own message gives the original's To once", () => {
  const email = { from: [aliceAddress], to: [casey, dana], cc: [riley], replyTo: null };
  assert.deepEqual(replyRecipients(email, ownAddress, { all: true }), { to: [casey, dana], cc: [riley] });
});

test("replyRecipients leaves out the own address, ignoring case, wherever it is", () => {
  const email = {
    from: [casey],
    to: [{ name: "Alice", email: "ALICE@example.test" }, dana],
    cc: [{ name: null, email: "alice@EXAMPLE.test" }, riley],
    replyTo: [aliceAddress, caseyReplies],
  };
  assert.deepEqual(replyRecipients(email, "Alice@Example.Test"), { to: [caseyReplies], cc: [] });
  assert.deepEqual(replyRecipients(email, "Alice@Example.Test", { all: true }), { to: [caseyReplies, dana], cc: [riley] });
});

test("replyRecipients keeps only each address's first appearance, ignoring case, across To and Cc", () => {
  const email = {
    from: [casey],
    to: [{ name: "Casey Again", email: "CASEY@example.test" }, dana, dana],
    cc: [{ name: "Dana", email: "Dana@example.test" }, riley, { name: null, email: "riley@example.test" }],
    replyTo: null,
  };
  assert.deepEqual(replyRecipients(email, ownAddress, { all: true }), { to: [casey, dana], cc: [riley] });
});

test("replyRecipients gives no one when the original has no sender", () => {
  assert.deepEqual(replyRecipients({ from: null, to: [dana] }, ownAddress), { to: [], cc: [] });
});

test("quote puts > and a space before each line, and > alone on each empty line", () => {
  assert.equal(quote("Hi Alice,\n\nNoon?\n  Casey"), "> Hi Alice,\n>\n> Noon?\n>   Casey");
});

test("quote reads CRLF and CR line ends as LF", () => {
  assert.equal(quote("one\r\ntwo\rthree\r\n\r\nfour\r\n"), "> one\n> two\n> three\n>\n> four\n>");
});

test("quote quotes empty text as one empty line", () => {
  assert.equal(quote(""), ">");
});

const original = {
  id: "e1",
  messageId: ["lunch-2@example.test"],
  references: ["lunch-1@example.test"],
  from: [casey],
  to: [aliceAddress, dana],
  cc: [riley],
  replyTo: null,
  subject: "Lunch",
  htmlBody: [{ partId: "1", blobId: "b1", type: "text/plain", name: null, charset: "utf-8", size: 12, disposition: null }],
  attachments: [
    { partId: "3", blobId: "b3", type: "text/plain", name: "notes.txt", charset: "iso-8859-1", size: 120, disposition: "attachment" },
    { partId: "4", blobId: "b4", type: "image/png", name: null, charset: null, size: 70, disposition: "inline" },
  ],
};
const shown = { ownAddress, text: "Noon?\r\n\r\nCasey", dateText: "Dec 4, 2026, 7:30 PM" };
const quoted = "\n\nOn Dec 4, 2026, 7:30 PM, Casey Test <casey@example.test> wrote:\n> Noon?\n>\n> Casey";

test("composeInitial for a reply quotes the original under who wrote it and when, and names it in In-Reply-To and References", () => {
  assert.deepEqual(composeInitial("reply", original, shown), {
    title: "Reply",
    to: "Casey Test <casey@example.test>",
    cc: "",
    subject: "Re: Lunch",
    body: quoted,
    inReplyTo: ["lunch-2@example.test"],
    references: ["lunch-1@example.test", "lunch-2@example.test"],
    attachments: [],
    answers: { emailId: "e1", keyword: "$answered" },
  });
});

test("composeInitial for Reply all addresses the sender and the original's recipients, without the own address", () => {
  assert.deepEqual(composeInitial("replyAll", original, shown), {
    title: "Reply all",
    to: "Casey Test <casey@example.test>, dana@example.test",
    cc: "Riley Placeholder <riley@example.test>",
    subject: "Re: Lunch",
    body: quoted,
    inReplyTo: ["lunch-2@example.test"],
    references: ["lunch-1@example.test", "lunch-2@example.test"],
    attachments: [],
    answers: { emailId: "e1", keyword: "$answered" },
  });
});

test("composeInitial for a reply to an original with no References gives its Message-ID as References", () => {
  for (const kind of ["reply", "replyAll"]) {
    for (const references of [undefined, null]) {
      const initial = composeInitial(kind, { ...original, references }, shown);
      assert.deepEqual(initial.inReplyTo, ["lunch-2@example.test"], `${kind} ${references}`);
      assert.deepEqual(initial.references, ["lunch-2@example.test"], `${kind} ${references}`);
    }
  }
});

test("composeInitial for a reply sets neither In-Reply-To nor References when the original has no Message-ID", () => {
  for (const kind of ["reply", "replyAll"]) {
    for (const messageId of [undefined, null, []]) {
      const initial = composeInitial(kind, { ...original, messageId }, shown);
      assert.ok(!("inReplyTo" in initial), `${kind} ${JSON.stringify(messageId)}`);
      assert.ok(!("references" in initial), `${kind} ${JSON.stringify(messageId)}`);
      assert.equal(initial.body, quoted);
    }
  }
});

test("composeInitial for a reply to an original with no sender says Unknown sender wrote it", () => {
  const initial = composeInitial("reply", { ...original, from: null }, shown);
  assert.equal(initial.body, "\n\nOn Dec 4, 2026, 7:30 PM, Unknown sender wrote:\n> Noon?\n>\n> Casey");
  assert.equal(initial.to, "");
});

test("composeInitial for a forward leaves To and Cc empty and puts the original's header before its text", () => {
  const withoutCc = { ...original, cc: null, attachments: [] };
  assert.deepEqual(composeInitial("forward", withoutCc, shown), {
    title: "Forward",
    to: "",
    cc: "",
    subject: "Fwd: Lunch",
    body:
      "\n\n---------- Forwarded message ----------\n" +
      "From: Casey Test <casey@example.test>\n" +
      "Date: Dec 4, 2026, 7:30 PM\n" +
      "Subject: Lunch\n" +
      "To: Alice <alice@example.test>, dana@example.test\n" +
      "\nNoon?\r\n\r\nCasey",
    attachments: [],
    answers: { emailId: "e1", keyword: "$forwarded" },
  });
});

test("composeInitial for a forward adds a Cc line when the original has a Cc, and none when its Cc is empty", () => {
  assert.equal(
    composeInitial("forward", original, shown).body,
    "\n\n---------- Forwarded message ----------\n" +
      "From: Casey Test <casey@example.test>\n" +
      "Date: Dec 4, 2026, 7:30 PM\n" +
      "Subject: Lunch\n" +
      "To: Alice <alice@example.test>, dana@example.test\n" +
      "Cc: Riley Placeholder <riley@example.test>\n" +
      "\nNoon?\r\n\r\nCasey",
  );
  assert.ok(!composeInitial("forward", { ...original, cc: [] }, shown).body.includes("Cc:"));
});

test("composeInitial for a forward of an original with no sender or subject says so", () => {
  const initial = composeInitial("forward", { ...original, from: null, subject: null, to: null, cc: null }, shown);
  assert.equal(initial.subject, "Fwd: ");
  assert.equal(
    initial.body,
    "\n\n---------- Forwarded message ----------\nFrom: Unknown sender\nDate: Dec 4, 2026, 7:30 PM\nSubject: \nTo: \n\nNoon?\r\n\r\nCasey",
  );
});

test("composeInitial for a forward carries the original's attachments as their blobId, type, name and charset", () => {
  assert.deepEqual(composeInitial("forward", original, shown).attachments, [
    { blobId: "b3", type: "text/plain", name: "notes.txt", charset: "iso-8859-1" },
    { blobId: "b4", type: "image/png", name: null },
  ]);
  assert.deepEqual(composeInitial("forward", { ...original, attachments: undefined }, shown).attachments, []);
});

test("composeInitial for a forward leaves out the charset of a part that has none", () => {
  for (const charset of [undefined, null, ""]) {
    const attachments = [{ partId: "3", blobId: "b3", type: "application/pdf", name: "plan.pdf", charset }];
    assert.deepEqual(
      composeInitial("forward", { ...original, attachments }, shown).attachments,
      [{ blobId: "b3", type: "application/pdf", name: "plan.pdf" }],
      String(charset),
    );
  }
});

test("composeInitial for a forward carries the media in the original's body, in body order, before its attachments", () => {
  const htmlBody = [
    { partId: "1", blobId: "b1", type: "text/html", name: null, charset: "utf-8" },
    { partId: "5", blobId: "b5", type: "image/png", name: "photo.png", charset: null },
    { partId: "6", blobId: "b6", type: "Text/Plain", name: null, charset: "utf-8" },
    { partId: "7", blobId: "b7", type: "image/jpeg", name: null, charset: null },
    { partId: "8", blobId: "b8", type: "audio/ogg", name: "memo.ogg", charset: null },
  ];
  assert.deepEqual(composeInitial("forward", { ...original, htmlBody }, shown).attachments, [
    { blobId: "b5", type: "image/png", name: "photo.png" },
    { blobId: "b7", type: "image/jpeg", name: null },
    { blobId: "b8", type: "audio/ogg", name: "memo.ogg" },
    { blobId: "b3", type: "text/plain", name: "notes.txt", charset: "iso-8859-1" },
    { blobId: "b4", type: "image/png", name: null },
  ]);
});

test("composeInitial for a forward carries an image in both the body and the attachments once, in body order", () => {
  // As Apple Mail writes HTML with an image in it: alternative [text, mixed [html, image, html]].
  const photo = { partId: "4", blobId: "b4", type: "image/png", name: "photo.png", charset: null, disposition: null };
  const email = {
    ...original,
    htmlBody: [
      { partId: "3", blobId: "b3", type: "text/html", name: null, charset: "utf-8", disposition: null },
      photo,
      { partId: "5", blobId: "b5", type: "text/html", name: null, charset: "utf-8", disposition: null },
    ],
    attachments: [
      { ...photo },
      { partId: "6", blobId: "b6", type: "text/plain", name: "notes.txt", charset: "utf-8", disposition: "attachment" },
    ],
  };
  assert.deepEqual(composeInitial("forward", email, shown).attachments, [
    { blobId: "b4", type: "image/png", name: "photo.png" },
    { blobId: "b6", type: "text/plain", name: "notes.txt", charset: "utf-8" },
  ]);
});

test("composeInitial for a reply carries nothing from the original's body or attachments", () => {
  const htmlBody = [{ partId: "5", blobId: "b5", type: "image/png", name: "photo.png" }];
  for (const kind of ["reply", "replyAll"]) {
    assert.deepEqual(composeInitial(kind, { ...original, htmlBody }, shown).attachments, [], kind);
  }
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

test("buildEmailCall adds In-Reply-To and References when they hold Message-IDs", () => {
  const inReplyTo = ["lunch-2@example.test"];
  const references = ["lunch-1@example.test", "lunch-2@example.test"];
  const [, { create }] = buildEmailCall({ ...message, draftsId: "d1", inReplyTo, references });
  assert.deepEqual(create.draft.inReplyTo, inReplyTo);
  assert.deepEqual(create.draft.references, references);
  assert.deepEqual(create.draft.textBody, [{ partId: "body", type: "text/plain" }]);
});

test("buildEmailCall leaves out In-Reply-To and References when they're missing, null or empty", () => {
  for (const value of [undefined, null, []]) {
    const [, { create }] = buildEmailCall({ ...message, draftsId: "d1", inReplyTo: value, references: value });
    assert.ok(!("inReplyTo" in create.draft), JSON.stringify(value));
    assert.ok(!("references" in create.draft), JSON.stringify(value));
  }
});

test("buildEmailCall with attachments puts the text and then each attachment in a multipart/mixed, with its charset if it has one", () => {
  const attachments = [
    { blobId: "b3", type: "text/plain", name: "notes.txt", charset: "iso-8859-1" },
    { blobId: "b4", type: "image/png", name: null },
    { blobId: "b5", type: "application/pdf", name: "plan.pdf", charset: null },
  ];
  assert.deepEqual(buildEmailCall({ ...message, draftsId: "d1", attachments }), [
    "Email/set",
    {
      create: {
        draft: {
          mailboxIds: { d1: true },
          keywords: { $draft: true, $seen: true },
          from: [{ name: null, email: "alice@example.test" }],
          to: [{ name: "Casey Test", email: "casey@example.test" }],
          subject: "Lunch",
          bodyValues: { body: { value: "Noon?" } },
          bodyStructure: {
            type: "multipart/mixed",
            subParts: [
              { partId: "body", type: "text/plain" },
              { blobId: "b3", type: "text/plain", name: "notes.txt", charset: "iso-8859-1", disposition: "attachment" },
              { blobId: "b4", type: "image/png", name: null, disposition: "attachment" },
              { blobId: "b5", type: "application/pdf", name: "plan.pdf", disposition: "attachment" },
            ],
          },
        },
      },
    },
    "draft",
  ]);
});

test("buildEmailCall with no attachments, In-Reply-To or References makes the same email as without them", () => {
  const plain = buildEmailCall({ ...message, draftsId: "d1" });
  for (const value of [undefined, null, []]) {
    const options = { inReplyTo: value, references: value, attachments: value };
    assert.deepEqual(buildEmailCall({ ...message, draftsId: "d1", ...options }), plain, JSON.stringify(value));
  }
  assert.ok(!("bodyStructure" in plain[1].create.draft));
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

test("buildKeywordCall adds the keyword to the email", () => {
  assert.deepEqual(buildKeywordCall("e1", "$answered"), ["Email/set", { update: { e1: { "keywords/$answered": true } } }, "keyword"]);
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
