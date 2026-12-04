// Remote images: an email's images from the web load only for senders you have allowed.

export default function remoteImages(mail) {
  const senders = new Set(mail.storage.get("senders") ?? []);

  function senderOf(email) {
    return email?.from?.[0]?.email?.toLowerCase() ?? null;
  }

  function save() {
    mail.storage.set("senders", [...senders].sort());
  }

  mail.on("render", (event) => {
    if (senders.has(senderOf(event.email))) {
      event.allowRemoteImages = true;
    }
  });

  mail.registerCommand("load-images", {
    title: "Load remote images from this sender",
    when: (ctx) => ctx.open && senderOf(ctx.thread.newest) !== null,
    async run(ctx) {
      senders.add(senderOf(ctx.thread.newest));
      save();
      await mail.openThread(ctx.thread.id);
    },
  });

  mail.registerCommand("block-images", {
    title: "Stop loading remote images from this sender",
    when: (ctx) => ctx.open && senderOf(ctx.thread.newest) !== null,
    async run(ctx) {
      senders.delete(senderOf(ctx.thread.newest));
      save();
      await mail.openThread(ctx.thread.id);
    },
  });
}
