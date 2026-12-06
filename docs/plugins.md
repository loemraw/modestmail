# Plugins

A plugin is a JavaScript module that `config.json` lists under `plugins`. Its default export is
a function that sets the plugin up.

## Listing plugins

```json
{
  "plugins": [
    "plugins/hello.js",
    { "module": "plugins/greeting.js", "options": { "greeting": "Good morning" } }
  ]
}
```

An entry is either the module's path, or an object with the path under `module` and the
plugin's options under `options`. Paths are relative to `config.json`, as for themes. A plugin
listed without options gets `{}`. Anyone who can load the page can read `config.json`, so
options never hold secrets.

## Writing a plugin

A plugin is an ES module whose default export is a function. The page calls it with two
arguments, and it may be async:

```js
export default function setUp(modestmail, options) {}
```

- `modestmail` is what the page offers the plugin. Each plugin gets an object of its own.
- `options` is the plugin's options from `config.json`.

### What `modestmail` offers

| Property | What it is |
|---|---|
| `account.username` | The name of the account the page is connected to, such as `alice@example.test`, or `""` if the server doesn't give one. |
| `addCommand(command)` | Adds a command to the command bar and returns the function that removes it. See [Commands](#commands). |
| `runCommand(id)` | Runs the command with this id and returns `true`, if it is there and available; otherwise runs nothing and returns `false`. |
| `commands()` | The commands available now, in the bar's order, as `[{ id, title }]`. |

### Commands

The command bar lists every action the page offers, and runs the one picked. It opens with
Ctrl+K or ⌘K, or the Commands button in the header. The core adds its own commands, such as New
message, with the same `addCommand`:

| `id` | Title | Available |
|---|---|---|
| `new-message` | New message | When the mail server offers sending. |
| `go-to-inbox` | Go to Inbox | While a thread is open. |
| `reply` | Reply | While the open thread has an email that can be answered. It replies to the newest such email. |
| `reply-all` | Reply all | While the open thread has an email that can be answered. It replies to the sender and all the recipients of the newest such email. |
| `forward` | Forward | While the open thread has an email that can be answered. It forwards the newest such email. |
| `mark-unread` | Mark unread | While a thread is shown, except while it is being marked unread. |
| `load-remote-content` | Load remote content | While an email of the open thread has remote content that isn't loaded. It loads it for every email of the open thread that has some. |
| `show-more` | Show more | While the list offers Show more, except while it is loading more. |

A command is an object with:

- `id`: a string that isn't empty and that no other command has, which `runCommand` takes. The
  core's are in the table above. Start a plugin's ids with the plugin's name, such as
  `hello.say-hello`.
- `title`: what the bar shows, a string that isn't empty. Typing in the bar keeps the commands
  whose title holds every word typed, whatever their case.
- `run`: a function that does the command, and may be async. The bar closes, then calls it. If
  it throws or its promise rejects, the page shows a notice saying why, whether the bar or
  `runCommand` ran it:

  > The command "Say hello" failed: No greeting configured.

- `isAvailable`, optional: a function called each time the bar opens, and by `runCommand` and
  `commands()`. The command is available only when it returns `true`; one that throws counts as
  `false`. Without it, the command is always available.

The bar lists commands in the order they were added: the core's first, then the plugins', each
plugin's in the order it added them. A plugin can add commands while it starts or at any time
after; the bar shows those there when it opens.

`addCommand` returns a function that removes the command; calling it again does nothing. A
command without an id, a title or a `run` function, with an `isAvailable` that isn't a function,
or with an id another command has, makes `addCommand` throw a `TypeError` saying what is wrong,
so a plugin that adds one while it starts doesn't start.

```js
// plugins/welcome.js
export default function setUp(modestmail) {
  const removeWelcome = modestmail.addCommand({
    id: "welcome.show",
    title: "Show the welcome",
    run: () => {
      alert(`Welcome, ${modestmail.account.username}.`);
      removeWelcome();
    },
  });
}
```

This command shows its welcome once, then takes itself out of the bar.

## When plugins start

Once the page has connected to the mail server and shows the app, it starts loading every
plugin's module at once. It then calls the plugins' functions one at a time, in the order
`config.json` lists them, each after the one before has finished. The Inbox shows once every
plugin has started or been given up on, so keep setup quick.

A module gets 10 seconds to load, counted from when the page starts loading the plugins. A
function gets 10 seconds to finish, counted from when the page calls it. When either runs
out, the page goes on without that plugin. A function that is still running isn't stopped,
but the page no longer waits for it.

## A plugin that doesn't start

A plugin doesn't start if its module can't be loaded in time, if the module doesn't export a
function as its default, or if its function throws, rejects or doesn't finish in time. The
page shows a notice naming the plugin and saying why the moment it knows:

- A module that can't be loaded, has no default function or runs out of time is named straight
  away, even while an earlier plugin's function is still running. The page skips that plugin
  when its turn comes.
- A function that fails or runs out of time is named when that happens.

Either way, the page goes on with the other plugins and the Inbox:

> The plugin plugins/hello.js didn't start: it took longer than 10 seconds to start

The notice stays until it's dismissed.

## Trust

Plugins aren't sandboxed: a plugin runs in the page, with everything the page can do. Install
only plugins you trust.

What a plugin can rely on from one version of modestmail to the next is the API above, and the
page's structure and classes in [themes.md](themes.md). Anything else in the page may change.

The core's key handlers, such as Ctrl+K and the composer's Ctrl+Enter and Escape, leave alone a
`keydown` that a plugin has already called `preventDefault()` on. A plugin that listens in the
capture phase and prevents a key owns it. Keys pressed inside an email's frame, except while typing
in a field the email contains, arrive in the page as a copy: a `keydown` on the frame element with
the same `key`, `code`, modifier keys and `repeat`. Preventing the copy prevents the original.
Match on `key`, because the copy has no `keyCode`. This plugin makes Ctrl+G go to the Inbox while a
thread is open, and leaves the key alone otherwise:

```js
// plugins/inbox-key.js
export default function setUp(modestmail) {
  document.addEventListener("keydown", (event) => {
    if (event.key === "g" && event.ctrlKey && modestmail.runCommand("go-to-inbox")) {
      event.preventDefault();
    }
  }, { capture: true });
}
```

## Example

```js
// plugins/greeting.js
export default function greet(modestmail, options) {
  const greeting = options.greeting ?? "Hello";
  console.log(`${greeting}, ${modestmail.account.username}.`);
}
```

Listed as in the example above, it logs "Good morning, alice@example.test." when the page
starts.
