# Writing plugins

modestmail's core shows a list of threads and the thread you open. Everything else, from
folders to search to keyboard shortcuts in the style you like, is a plugin: an ordinary
JavaScript module that the page loads and runs with full access to the app and to your mail.

**Plugins have full access to your mail. Install only plugins you trust.**

## What a plugin is

A plugin is an ES module whose default export is a function. The page calls it with a `mail`
object, the plugin's own view of the app, and the options the deployment gave it. The
function may be `async`; the next plugin loads only once it has finished.

```js
// plugins/hello.js
export default function hello(mail, options) {
  mail.registerCommand("hello", {
    title: "Say hello",
    run: () => mail.ui.notify(`Hello from ${mail.name}, ${options.greeting ?? "friend"}`),
  });
  mail.registerShortcut("h", "hello");
}
```

There is no build step: write plain JavaScript that a browser loads as it is. A plugin may
import other modules by relative URL.

### Listing a plugin in config.json

A deployment lists its plugins under `plugins` in `config.json`, in the order they load. An
entry is either a path, or an object with the path in `src` and the plugin's `options`:

```json
{
  "plugins": [
    "plugins/folders.js",
    { "src": "plugins/hello.js", "options": { "greeting": "neighbour" } }
  ]
}
```

Paths are relative to `config.json`. A plugin's name is its file's name without the extension
(`hello` above). If two plugins share a name, the later one becomes `hello-2`, then `hello-3`.
The name keys the plugin's storage and appears in error reports.

A plugin may also read its own top-level keys from `config.json` through `mail.config`.

### Loading order and failures

The core's own commands, shortcuts, view and renderers are registered first, by a built-in
plugin named `core` that uses this same API. Then each plugin loads in `config.json` order. A
plugin whose import or function throws is reported in the status line (naming the plugin and
the error) and in the console; the other plugins still load.

## The `mail` object

Each plugin gets its own `mail` object over the one app, so that its storage and its error
reports carry its name.

### Properties

| Property | What it is |
|---|---|
| `mail.name` | The plugin's name. |
| `mail.config` | The normalised `config.json`, frozen. Unknown keys are kept. |
| `mail.session` | The JMAP session object. |
| `mail.accountId` | The mail account's id: the session's primary account for `urn:ietf:params:jmap:mail`. |
| `mail.mailboxes` | Every mailbox: `{id, name, role, parentId, sortOrder, totalEmails, unreadEmails, totalThreads, unreadThreads}`. Loaded at boot, and reloaded by every `refresh()` and `reload()` and after a thread is opened and marked read; each reload emits `mailboxes`. |
| `mail.state` | A fresh `{view, selectedThreadId, openThreadId}` on each read. `view` is the current view, `{id, title, filter, sort}`; the ids are null when nothing is selected or open. |
| `mail.storage` | The plugin's own storage, below. |
| `mail.h` | The element helper, below. |
| `mail.ui` | The status line, the command bar and the sidebar, below. |

### Storage

`mail.storage.get(key)`, `mail.storage.set(key, value)` and `mail.storage.remove(key)` keep
JSON values in `localStorage` under `modestmail:plugin:<name>:<key>`. `get` returns
`undefined` for a key that was never set.

```js
const senders = new Set(mail.storage.get("senders") ?? []);
mail.storage.set("senders", [...senders]);
```

### JMAP

`mail.jmap(methodCalls, {using} = {})` sends JMAP method calls and resolves to the method
responses.

- Each call is `[name, args, callId]`. A call without an id gets `c<index>`.
- Every method except `Core/echo` gets `accountId` filled in when its args leave it out.
- `using` adds capabilities to `urn:ietf:params:jmap:core` and `urn:ietf:params:jmap:mail`.
- If any response is an error, it throws a `JmapError` with `type`, `description` and `callId`.
  Errors about single objects, such as `notUpdated` in an `Email/set` answer, are in the
  response itself; check them.

```js
const [[, result]] = await mail.jmap([
  ["Email/set", { update: { [emailId]: { "keywords/$flagged": true } } }],
]);
if (Object.keys(result.notUpdated ?? {}).length > 0) {
  throw new Error("Couldn't flag the email");
}
await mail.refresh();
```

`mail.download(blobId, {type, name})` fetches a blob through the session's download URL,
asking the server for `type`, and resolves to a `Blob`. The `Blob` is typed `type` only when
that is an inline image type (`image/png`, `image/jpeg`, `image/gif`, `image/webp`,
`image/avif` or `image/bmp`, compared in lower case without parameters). The common
mislabels `image/jpg` and `image/pjpeg` are typed `image/jpeg`, and `image/x-png` is typed
`image/png`. Anything else is typed `application/octet-stream`. A `blob:` URL belongs to this page's origin, so an HTML or
SVG blob opened in a tab could run scripts with the page's sign-in; typed as
`application/octet-stream`, it can only be saved.

`mail.mailbox(role)` returns the first mailbox with that role (`"inbox"`, `"archive"`,
`"trash"`, …), or `undefined`.

### Events

`mail.on(event, handler)` adds a handler and returns a function that removes it. Handlers run
in the order they were added (the core's first, then plugins in `config.json` order), one at a
time: a handler that returns a promise is awaited before the next runs. A handler that throws
is reported like a failing plugin, and the rest still run.

```js
const off = mail.on("view", ({ view }) => console.log("Now showing", view.title));
// later
off();
```

The core's events:

| Event | Payload | When |
|---|---|---|
| `ready` | `{}` | All plugins have loaded and the start view is shown; again after each reload. |
| `view` | `{view}` | A view has been shown. `view` is `{id, title, filter, sort}`. |
| `mailboxes` | `{mailboxes}` | `mail.mailboxes` has been reloaded: by `refresh()`, by `reload()`, or after a thread is opened and marked read. `mailboxes` is the new list. |
| `open` | `{thread: {id, emailIds}, emails}` | A thread has been opened and its emails shown. `emails` are the full Email objects, oldest first. |
| `render` | `{email, document, allowRemoteImages}` | Per email, before it is shown. See [Showing an email](#showing-an-email). |
| `unload` | `{}` | Before a reload or signing out. Stop timers and close connections here. |

`mail.emit(event, payload)` runs the handlers for one of your plugin's own events, the same
way. The name must contain `:`, by convention `<plugin>:<event>`; any other name throws.

```js
mail.emit("folders:changed", { count: 3 });
```

### Commands

`mail.registerCommand(id, {title, run(ctx), when(ctx)})` adds a command to the command bar.

- `title` is what the command bar shows.
- `run(ctx)` does the work; it may be `async`. An error it throws is reported in the status
  line.
- `when(ctx)`, optional, says whether the command applies now. A command whose `when` returns
  false is left out of the command bar and its shortcuts do nothing.
- Registering an id again replaces the earlier command (the console notes it). This is how a
  plugin overrides a core command.

```js
mail.registerCommand("flag", {
  title: "Flag",
  when: (ctx) => ctx.thread !== null,
  async run(ctx) {
    await mail.jmap([["Email/set", { update: { [ctx.thread.newest.id]: { "keywords/$flagged": true } } }]]);
    await mail.refresh();
  },
});
```

The command context `ctx`, given to `run` and `when`:

| Key | What it is |
|---|---|
| `view` | The current view, `{id, title, filter, sort}`. |
| `thread` | `null`, or `{id, emailIds, newest}`: the open thread if there is one, else the selected row's thread. `newest` is the Email the view's list shows for the thread: its newest email that matches the view's filter, with the list's properties. Only for an open thread the list doesn't have (one opened with `mail.openThread(id)`) is it the thread's newest email. |
| `open` | Whether a thread is open. |

The core's commands:

| Id | Title | Applies when | Does |
|---|---|---|---|
| `palette` | Show all commands | always | Opens the command bar. |
| `refresh` | Refresh | always | `mail.refresh()`. |
| `next` | Next thread | the list has threads | Moves the selection down; if a thread is open, opens the newly selected one. |
| `previous` | Previous thread | the list has threads | The same, upwards. |
| `open` | Open thread | a thread is selected and none is open | Opens it. |
| `close` | Close thread | a thread is open | Closes it. |
| `mark-unread` | Mark as unread | there is a thread | Removes `$seen` from the thread's `newest` email, closes the thread and refreshes. |
| `trash` | Move to Trash | there is a thread and a mailbox with the trash role | Moves every email of the thread to Trash, closes the thread if it was open, and refreshes. |
| `load-more` | Show more threads | the view has more threads | Loads the next 50. |
| `reload` | Reload plugins and themes | always | `mail.reload()`. |
| `sign-out` | Sign out | always; only registered when `config.json`'s `auth` is `"oauth"` | Signs out. |

Each view also has a command `view:<id>` titled `Go to <title>`.

### Shortcuts

`mail.registerShortcut(keys, commandId)` runs a command when its keys are pressed. Registering
the same keys again replaces the earlier shortcut.

A shortcut is one or more chords separated by single spaces. A sequence such as `g i` runs
when each chord follows the last within a second. A chord is optional modifiers joined by `+`,
then a key:

- Modifiers: `Mod`, `Ctrl`, `Alt`, `Shift`, `Meta`. `Mod` is Meta (⌘) on Apple platforms and
  Ctrl elsewhere. Modifier names ignore case and order.
- A letter ignores case, but Shift counts: `u` is the u key alone, `Shift+u` is U.
- Any other single character, such as `/`, `#` or `?`, matches whether or not Shift was needed
  to type it.
- Named keys: `Enter`, `Escape`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Delete`,
  `Backspace`, `Tab`, `Space`.
- On Apple platforms, a chord with Alt (Option) and without Ctrl names a letter or digit
  key's position on a US layout, since Option makes the key type another character: `Alt+k`
  is Option with the key where K is on a US keyboard. Elsewhere, an Alt chord names the
  character the key types, and Ctrl+Alt, which is AltGr, keeps the character AltGr types.

Shortcuts without Ctrl, Alt, Meta or Mod do nothing while the focus is in a text field, a
select or editable content, or while the command bar is open. `Enter` and `Space` alone do
nothing while the focus is on a button, a link or a summary, which act on those keys
themselves. Shortcuts also work while the focus is inside an email, under the same rules,
except that the keys that scroll it (`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`,
`PageUp`, `PageDown`, `Home`, `End` and `Space`, without modifiers) are left to the email. A
shortcut whose command doesn't apply does nothing and leaves the key to the browser.

The core's shortcuts are `Mod+k` (palette), `ArrowDown` (next), `ArrowUp` (previous), `Enter`
(open) and `Escape` (close). Letter keys are left to plugins.

```js
mail.registerShortcut("g a", "view:mailbox:archive-id");
mail.registerShortcut("Mod+Shift+f", "flag");
```

### Views

`mail.registerView(id, {title, filter, sort})` adds a view: a list of threads.

- `filter` is a JMAP `Email/query` FilterCondition or FilterOperator.
- `sort` defaults to `[{"property": "receivedAt", "isAscending": false}]`.
- Registering an id again replaces the view.
- Every view gets the command `view:<id>`, `Go to <title>`.

The core registers `inbox`, "Inbox", filtered to the mailbox with the inbox role.

```js
mail.registerView("flagged", { title: "Flagged", filter: { hasKeyword: "$flagged" } });
```

### Renderers

`mail.setRenderer(name, render)` replaces how a part of the page is drawn. `render(data, ctx,
previous)` returns an HTMLElement; `previous` is the renderer it replaces, so a plugin can wrap
it. A renderer that throws is reported, and the one it replaced draws instead. An unknown name
throws.

| Name | `data` | `ctx` |
|---|---|---|
| `listRow` | The thread's list email: `id, threadId, mailboxIds, keywords, from, to, subject, receivedAt, preview, hasAttachment`. | `{thread, selected}`: the Thread (`{id, emailIds}`) and whether its row is selected. |
| `emailHeader` | An Email in the open thread. | `{thread}` |
| `attachments` | An Email in the open thread. | `{thread, parts}`: the attachments to list, without the images shown in the email. |

```js
mail.setRenderer("listRow", (email, ctx, previous) => {
  const row = previous(email, ctx);
  if (email.keywords?.$flagged) {
    row.prepend(mail.h("span", { class: "flag" }, "Flagged "));
  }
  return row;
});
```

### Moving around

- `mail.showView(id)` closes the open thread, shows the view and selects its first thread
  without opening it. An unknown id throws.
- `mail.openThread(threadId)` opens a thread and selects its row if the list has it. It
  resolves once the emails are shown, the `open` event has run, and the unread emails are
  marked read.
- `mail.closeThread()` closes the open thread.
- `mail.refresh()` reloads the mailboxes, the current view's list (keeping as many rows as are
  loaded) and the open thread. The selection stays on its thread, or on the row at the same
  place if the thread is gone; an open thread that no longer exists is closed.
- `mail.reload()` emits `unload`, clears every registration (commands, shortcuts, views,
  renderers, panels, handlers, status items), re-adds the theme stylesheets, imports the
  plugins afresh, runs the core and the plugins again, reloads the mailboxes, shows the
  current view (or the start view if it is gone), reopens the open thread, and emits `ready`.

### Building elements: `mail.h`

`mail.h(tag, props, ...children)` creates an element.

- `props` are attributes. `true` sets an empty attribute; `null`, `undefined` and `false`
  leave the attribute out. `class` is the class attribute.
- A function under an `on<Event>` key becomes a listener: `onClick` listens for `click`.
- Children are strings, Nodes, arrays of children, or `null`, `false` and `undefined`, which
  are skipped.

```js
mail.h("button", { type: "button", onClick: () => mail.showView("inbox") }, "Inbox", unread > 0 && ` (${unread})`);
```

### The UI: `mail.ui`

- `mail.ui.notify(text, {kind = "info"})` shows a message in the status line. An `info`
  message clears after 6 seconds; an `"error"` stays until the next message.
- `mail.ui.setStatus(key, text)` shows a lasting item in the status line; `null` removes it.
  Keys are the plugin's own.
- `mail.ui.prompt({title, hint, value})` asks for text in the command bar. It resolves to the
  trimmed text when Enter is pressed (`null` if empty), or `null` on Escape.
- `mail.ui.choose({title, items})` offers `items` (`[{id, title, hint}]`, shown in the order
  given and filtered as the person types) in the command bar. It resolves to the chosen id, or
  `null`.
- `mail.ui.setPanel(id, element)` puts an element in the sidebar, wrapped in
  `<section class="mm-panel" data-panel="<id>">`. Panels stack in the order they were first
  set; setting an id again replaces its element in place, and `null` removes it. The sidebar
  exists only while it has panels.

Opening a prompt or a choice while another is open resolves the earlier one with `null`.

```js
const id = await mail.ui.choose({
  title: "Move to",
  items: mail.mailboxes.map((mailbox) => ({ id: mailbox.id, title: mailbox.name })),
});
```

## Showing an email

Every email goes through the same steps, and the steps that keep you safe can't be removed by
a plugin:

1. **Sanitise.** The email's `htmlBody` parts become one new Document. HTML parts go through
   DOMPurify; plain-text parts become escaped text in `<div class="mm-text">` with their web
   addresses made into links; image parts of an inline image type (see `mail.download`)
   become `<img data-mm-cid>`. On the way:
   - every link (HTML `a` and `area`, SVG `a`) gets `target="_blank"` and
     `rel="noopener noreferrer"`, whatever its address. A link to a fragment (`href="#part"`)
     still moves within the email: a click with the primary button and no modifiers scrolls
     to the element whose id is the fragment, or else the `a` with that `name`, and does
     nothing if there is none;
   - `src="cid:…"` becomes `data-mm-cid`, holding the Content-ID (or, for an image part
     without one, its part id);
   - every other `src`, `background`, `poster` and `srcset` that isn't a `data:` URL moves to
     `data-mm-remote-src` (and so on), as does the `href` or `xlink:href` of an SVG `image`
     or `feImage`, to `data-mm-remote-href`, so nothing loads yet.
2. **The `render` event.** Handlers get `{email, document, allowRemoteImages: false}`. They may
   change `document` in place, and set `allowRemoteImages = true`.
3. **Finish.** If `allowRemoteImages` is true, the `data-mm-remote-*` attributes holding
   absolute `http:` or `https:` addresses are put back; relative ones never load. Each
   `data-mm-cid` element whose part is of an inline image type gets that part as a blob URL,
   and those parts are left out of the attachments list. A `data-mm-cid` pointing at any
   other part gets no image, and the part stays in the attachments list.
4. **Show.** The document is written into an `<iframe class="mm-email-body">` that is
   sandboxed without scripts and whose Content-Security-Policy allows images only from
   `data:` and `blob:` URLs (and from the web when `allowRemoteImages` is true), inline styles,
   and nothing else.

So a plugin can rewrite what an email shows and decide which remote images load, but it
always works on sanitised content, and nothing it adds can run scripts or load anything the
policy doesn't allow.

## Conventions

- Name your own events `<plugin>:<event>`.
- Call `mail.refresh()` after changing mail, so the list, the mailboxes and the open thread
  catch up.
- Stop timers and close connections in an `unload` handler; `mail.reload()` runs your plugin
  again from the start.
- Prefix the classes your plugin adds with its name, such as `folders-unread`, so themes can
  tell them apart.

## The example plugins

The plugins in `web/plugins/` each show one way to extend the app.

### folders.js

Registers a view for each mailbox except the inbox (the core has it), Trash and Junk, and puts
a panel in the sidebar listing Inbox and those views, with their unread counts, as buttons
that call `showView`. The current one carries `aria-current="page"`. It rebuilds the panel on
`mailboxes`, `view` and `ready`. Shows: views, panels, reading `mail.mailboxes` and
`mail.state`.

### archive.js

The command `archive` ("Archive", shortcut `e`) fetches the mailboxes of the thread's emails,
moves the ones in the Inbox to the mailbox with the archive role, closes the thread if it was
open, refreshes and says "Archived". Emails elsewhere, such as your own replies in Sent, stay
where they are, and a thread with no email in the Inbox fails with "This thread isn't in the
Inbox." It doesn't apply when the account has no archive mailbox. Shows: a command with
`when`, JMAP requests and a patch, refreshing after a change, `notify`.

### search.js

The command `search` ("Search", shortcut `/`) asks for words, then registers the view
`search` titled `Search: <words>` with the filter `{text: <words>}` and shows it. Shows:
`prompt`, and replacing a view by registering it again.

### remote-images.js

Remembers, in its storage, the senders whose remote images may load, and sets
`allowRemoteImages` in its `render` handler for their emails. The commands `load-images`
("Load remote images from this sender") and `block-images` ("Stop loading remote images from
this sender") add or remove the sender of the open thread's `newest` email and reopen the
thread. Shows: the `render` event, storage, reopening a thread.

### gmail-keys.js

Binds Gmail's single-key shortcuts to the core commands: `j` next, `k` previous, `o` open, `u`
close, `#` trash, `Shift+u` mark as unread, and the sequence `g i` to the inbox. Shows:
shortcuts, sequences, and binding keys to other plugins' or the core's commands.
