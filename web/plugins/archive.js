// Archiving: moves a thread's emails that are in the Inbox into the Archive mailbox.

export default function archive(mail) {
  mail.registerCommand("archive", {
    title: "Archive",
    when: (ctx) => ctx.thread !== null && mail.mailbox("inbox") !== undefined && mail.mailbox("archive") !== undefined,
    async run(ctx) {
      const inbox = mail.mailbox("inbox");
      const archiveMailbox = mail.mailbox("archive");
      const [[, found]] = await mail.jmap([["Email/get", { ids: ctx.thread.emailIds, properties: ["mailboxIds"] }]]);
      const inInbox = found.list.filter((email) => email.mailboxIds[inbox.id]);
      if (inInbox.length === 0) {
        throw new Error("This thread isn't in the Inbox.");
      }
      const update = {};
      for (const email of inInbox) {
        update[email.id] = { [`mailboxIds/${inbox.id}`]: null, [`mailboxIds/${archiveMailbox.id}`]: true };
      }
      const [[, result]] = await mail.jmap([["Email/set", { update }]]);
      const failure = Object.values(result.notUpdated ?? {})[0];
      if (failure) {
        throw new Error(failure.description ?? failure.type);
      }
      if (ctx.open) {
        mail.closeThread();
      }
      await mail.refresh();
      mail.ui.notify("Archived");
    },
  });

  mail.registerShortcut("e", "archive");
}
