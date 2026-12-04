// Gmail's keyboard shortcuts for the core commands.

export default function gmailKeys(mail) {
  mail.registerShortcut("j", "next");
  mail.registerShortcut("k", "previous");
  mail.registerShortcut("o", "open");
  mail.registerShortcut("u", "close");
  mail.registerShortcut("#", "trash");
  mail.registerShortcut("Shift+u", "mark-unread");
  mail.registerShortcut("g i", "view:inbox");
}
