// Search: asks for words, then shows the threads that match them as a view.

export default function search(mail) {
  mail.registerCommand("search", {
    title: "Search",
    async run() {
      const words = await mail.ui.prompt({ title: "Search mail", hint: "Words in the sender, subject or text" });
      if (words === null) {
        return;
      }
      // Registering the view again replaces the previous search.
      mail.registerView("search", { title: `Search: ${words}`, filter: { text: words } });
      await mail.showView("search");
    },
  });

  mail.registerShortcut("/", "search");
}
