// A view for each mailbox, and a panel in the sidebar that lists them with their unread counts.

const LEFT_OUT = ["inbox", "trash", "junk"];

export default function folders(mail) {
  const { h } = mail;

  function mailboxesToShow() {
    return mail.mailboxes
      .filter((mailbox) => !LEFT_OUT.includes(mailbox.role))
      .sort((first, second) => (first.sortOrder ?? 0) - (second.sortOrder ?? 0) || first.name.localeCompare(second.name));
  }

  // Registering again picks up mailboxes created since the last time.
  function registerViews() {
    for (const mailbox of mailboxesToShow()) {
      mail.registerView(`mailbox:${mailbox.id}`, { title: mailbox.name, filter: { inMailbox: mailbox.id } });
    }
  }

  function placeButton(viewId, title, mailbox) {
    const current = mail.state.view?.id === viewId;
    const unread = mailbox?.unreadThreads ?? 0;
    return h(
      "li",
      {},
      h(
        "button",
        { type: "button", "aria-current": current ? "page" : null, onClick: () => mail.showView(viewId) },
        h("span", {}, title),
        unread > 0 && h("span", { class: "folders-unread" }, String(unread), h("span", { class: "mm-visually-hidden" }, " unread")),
      ),
    );
  }

  function buildPanel() {
    registerViews();
    mail.ui.setPanel(
      "folders",
      h(
        "div",
        {},
        h("h2", {}, "Folders"),
        h(
          "ul",
          {},
          placeButton("inbox", "Inbox", mail.mailbox("inbox")),
          mailboxesToShow().map((mailbox) => placeButton(`mailbox:${mailbox.id}`, mailbox.name, mailbox)),
        ),
      ),
    );
  }

  registerViews();
  mail.on("mailboxes", buildPanel);
  mail.on("view", buildPanel);
  mail.on("ready", buildPanel);
}
